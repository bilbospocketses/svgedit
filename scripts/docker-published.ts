// Decides which image a release's Docker tags get. A version that a registry already has keeps its
// image, so publishing it again only fills in what is missing.
//
//   node scripts/docker-published.ts <tag> <repository> <file>
//
// It looks up the version's own tag in every registry, prints what each one answers, and adds one
// line to <file>, meant to be $GITHUB_OUTPUT: `source=new-build`, or `source=<image>@<digest>` with
// the published image. It adds nothing and fails when the answers do not settle it.
//
// "Denied" settles it for the first release only, by the release tags of <repository>, a git remote
// or URL: a registry may deny a repository that does not exist yet.
//
// Node runs this file as it is, with no packages installed.
import { spawnSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { earlierRelease, releaseTags, versionTags } from './docker-tags.ts'
import { runAsScript } from './release/product.ts'

export const NEW_BUILD = 'new-build'

/** What `docker buildx imagetools inspect` did for one tag. */
export interface Lookup {
  ref: string
  status: number | null
  stdout: string
  stderr: string
}

export interface Choice {
  /** What "denied" means for this release, for the log. */
  rule: string
  /** One line per registry, for the log. */
  answers: string[]
  /** `new-build`, or the published image by digest. Missing when nothing may be published. */
  source?: string
  /** Why nothing may be published. */
  stop?: string
}

interface Registry {
  /**
   * How it denies a repository that does not exist, word for word as buildx prints it. No other
   * registry's words count: from its token server, Docker Hub's 403 means something else.
   */
  denies: readonly RegExp[]
  /** How to make the repository by hand. */
  create: (image: string) => string
}

const REGISTRIES: Readonly<Record<string, Registry>> = {
  'ghcr.io': {
    denies: [
      // No token for the repository
      /^failed to authorize: failed to fetch (?:anonymous|oauth) token: unexpected status from (?:GET|POST) request to https:\/\/ghcr\.io\/token(?:\?\S*)?: 403 Forbidden$/,
      // A token, but "denied" for the tag. Without that word it could be anything.
      /^unexpected status from HEAD request to https:\/\/ghcr\.io\/v2\/\S+: 403 Forbidden\ndenied(?:: .*)?$/
    ],
    create: image => `On GHCR, push any image to ${image} under a tag that is no version, then give this repository the Write role under "Manage Actions access" in the package's settings`
  },
  'docker.io': {
    denies: [
      // A token that does not cover the repository
      /^pull access denied, repository does not exist or may require authorization: server message: insufficient_scope: authorization failed$/
    ],
    create: image => `On Docker Hub, make the public repository ${image.replace('docker.io/', '')} with My Hub > Repositories > Create repository`
  }
}

const imageOf = (ref: string): string => ref.slice(0, ref.lastIndexOf(':'))
const registryOf = (ref: string): Registry | undefined => REGISTRIES[ref.slice(0, ref.indexOf('/'))]

const RATE_LIMIT = 'This is a limit on how often the registry may be asked, so running this again later is enough'
const OTHER_ANSWER = 'After an outage, running this again later is enough. If the same answer comes back, scripts/docker-published.ts must learn it, and that takes a new version: a re-run uses the files of its own tag'

/** The first release alone may still make the repository, so its run is the way out. */
const deniedAdvice = (refs: string[], earlier: string): string => [
  'A denial can pass, so run this again later first',
  `If ${earlier} was never published, re-run its "Docker image" run, then this one`,
  'If that is not possible, create the repository by hand and re-run this one',
  ...refs.flatMap(ref => registryOf(ref)?.create(imageOf(ref)) ?? []),
  'docs/RELEASING.md has the steps, under "When a release fails"'
].join('. ')

type Answer = { kind: 'published'; digest: string } | { kind: 'missing' } | { kind: 'denied' | 'unclear'; text: string }

function read ({ ref, status, stdout, stderr }: Lookup): Answer {
  const output = stdout.trim()
  if (status === 0 && /^sha256:[0-9a-f]{64}$/.test(output)) return { kind: 'published', digest: output }
  const error = status === 1 ? /^ERROR: ([^]*)/m.exec(stderr)?.[1]?.trim() : undefined
  // The whole error, with the tag's name: a published image with a missing part also ends in "not found".
  if (error === `${ref}: not found`) return { kind: 'missing' }
  const text = [stderr.trim(), output].filter(part => part !== '').join('\n').replace(/\s*\n\s*/g, ' | ')
  if (error !== undefined && registryOf(ref)?.denies.some(pattern => pattern.test(error)) === true) return { kind: 'denied', text }
  return { kind: 'unclear', text: text === '' ? `no output, exit status ${status}` : text }
}

/**
 * Chooses from one lookup per registry. Only a clear answer from every registry gives a source.
 *
 * `earlier` is the first release, when that is not this one. Then "denied" is no clear answer: buildx
 * pushes to both registries at once, so the other one would get a second image of a version that the
 * one that denies may hold. In a re-run of the first release that can still happen, because nothing
 * tells a missing repository from one that denies.
 */
export function chooseImage (lookups: Lookup[], earlier: string | undefined): Choice {
  const rule = earlier === undefined
    ? '"Denied" counts as "not there" here: git has no release before this one'
    : `"Denied" stops this run: git has ${earlier} from before this one`
  const results = lookups.map(lookup => ({ ref: lookup.ref, answer: read(lookup) }))
  const answers = results.map(({ ref, answer }) => {
    switch (answer.kind) {
      case 'published': return `${ref} is published: ${answer.digest}`
      case 'missing': return `${ref} is not there`
      case 'denied': return earlier === undefined
        ? `::notice title=Access denied::${ref} counts as not there. This is the first release, and a registry may deny a repository that does not exist yet. Its answer: ${answer.text}`
        : `${ref} denied the lookup: ${answer.text}`
      case 'unclear': return `${ref} gave no clear answer: ${answer.text}`
    }
  })

  const unclear = results.flatMap(({ ref, answer }) => answer.kind === 'unclear' ? [{ ref, text: answer.text }] : [])
  const denied = earlier === undefined ? [] : results.filter(({ answer }) => answer.kind === 'denied').map(({ ref }) => ref)
  if (unclear.length + denied.length > 0) {
    const advice = [
      ...(unclear.length === 0 ? [] : [unclear.every(({ text }) => text.includes(': 429 Too Many Requests')) ? RATE_LIMIT : OTHER_ANSWER]),
      ...(earlier === undefined || denied.length === 0 ? [] : [deniedAdvice(denied, earlier)])
    ]
    const refs = [...unclear.map(({ ref }) => ref), ...denied].join(' and ')
    return { rule, answers, stop: `no clear answer for ${refs}, so nothing is published. The registry's own words are above. ${advice.join('. ')}` }
  }

  const published = results.flatMap(({ ref, answer }) => answer.kind === 'published' ? [{ ref, digest: answer.digest }] : [])
  const [first] = published
  if (first === undefined) return { rule, answers, source: NEW_BUILD }
  if (published.some(({ digest }) => digest !== first.digest)) {
    return { rule, answers, stop: `the registries hold different images of this version, so nothing is published: ${published.map(({ ref, digest }) => `${ref} is ${digest}`).join(', ')}. Release a new version instead` }
  }
  return { rule, answers, source: `${imageOf(first.ref)}@${first.digest}` }
}

function lookUp (ref: string): Lookup {
  const { status, stdout, stderr, error } = spawnSync('docker', ['buildx', 'imagetools', 'inspect', '--format', '{{.Manifest.Digest}}', ref], { encoding: 'utf8' })
  if (error !== undefined) throw error
  return { ref, status, stdout, stderr }
}

await runAsScript(import.meta.url, 'docker-published', () => {
  const [tag, repository, file] = process.argv.slice(2)
  if (tag === undefined || repository === undefined || file === undefined) throw new Error('usage: docker-published.ts <tag> <repository> <file>')
  const refs = versionTags(tag)
  const gitTags = releaseTags(repository)
  // The tag being published is always in the list. A dry run has none to publish, and pushes nothing.
  if (gitTags.length === 0 && process.env['GITHUB_EVENT_NAME'] === 'push') {
    throw new Error(`git lists no release tag in ${repository}, not even ${tag}. That is a wrong answer, not a first release, so nothing is published. Run this again later`)
  }
  const earlier = earlierRelease(tag, gitTags)
  const { rule, answers, source, stop } = chooseImage(refs.map(lookUp), earlier)
  for (const line of [rule, ...answers]) console.log(line)
  if (source === undefined) throw new Error(stop)
  console.log(source === NEW_BUILD
    ? 'This version is not published yet, so its tags get the new build.'
    : `This version keeps its published image, ${source}. The new build is not used.`)
  appendFileSync(file, `source=${source}\n`)
})
