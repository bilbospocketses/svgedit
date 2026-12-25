// Decides which image a release's Docker tags get. A version that a registry already has keeps its
// image, so publishing it again only fills in what is missing.
//
//   node scripts/docker-published.ts <tag> <file>
//
// It looks up the version's own tag in every registry, prints what each one answers, and adds one
// line to <file>, meant to be $GITHUB_OUTPUT: `source=new-build`, or `source=<image>@<digest>` with
// the published image. It adds nothing and fails when the answers do not settle it.
//
// Node runs this file as it is, with no packages installed.
import { spawnSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'
import { versionTags } from './docker-tags.ts'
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
  /** One line per registry, for the log. */
  answers: string[]
  /** `new-build`, or the published image by digest. Missing when nothing may be published. */
  source?: string
  /** Why nothing may be published. */
  stop?: string
}

/**
 * The errors that mean the registry refused, word for word as buildx prints them. Each one is also
 * what a registry may answer for a repository that does not exist yet.
 *
 * Accepted gap: a registry that alone has the version and denies only this lookup gets the new build.
 */
const DENIED: readonly RegExp[] = [
  // The token does not cover the repository: Docker Hub
  /^pull access denied, repository does not exist or may require authorization: server message: insufficient_scope: authorization failed$/,
  // No token for the repository: GHCR
  /^failed to authorize: failed to fetch (?:anonymous|oauth) token: unexpected status from (?:GET|POST) request to \S+: 403 Forbidden$/,
  // A token, but the registry's own "denied" for the tag. Without that word it could be anything.
  /^unexpected status from HEAD request to \S+: 403 Forbidden\ndenied(?:: .*)?$/
]

const RATE_LIMIT = 'This is a limit on how often the registry may be asked, so running this again later is enough'
const OTHER_ANSWER = 'After an outage, running this again later is enough. If the same answer comes back, scripts/docker-published.ts must learn it, and that takes a new version: a re-run uses the files of its own tag'

type Answer = { kind: 'published'; digest: string } | { kind: 'missing' } | { kind: 'denied' | 'unclear'; text: string }

function read ({ ref, status, stdout, stderr }: Lookup): Answer {
  const output = stdout.trim()
  if (status === 0 && /^sha256:[0-9a-f]{64}$/.test(output)) return { kind: 'published', digest: output }
  const error = status === 1 ? /^ERROR: ([^]*)/m.exec(stderr)?.[1]?.trim() : undefined
  // The whole error, with the tag's name: a published image with a missing part also ends in "not found".
  if (error === `${ref}: not found`) return { kind: 'missing' }
  const text = [stderr.trim(), output].filter(part => part !== '').join('\n').replace(/\s*\n\s*/g, ' | ')
  if (error !== undefined && DENIED.some(pattern => pattern.test(error))) return { kind: 'denied', text }
  return { kind: 'unclear', text: text === '' ? `no output, exit status ${status}` : text }
}

/** Chooses from one lookup per registry. Only a clear answer from every registry gives a source. */
export function chooseImage (lookups: Lookup[]): Choice {
  const results = lookups.map(lookup => ({ ref: lookup.ref, answer: read(lookup) }))
  const answers = results.map(({ ref, answer }) => {
    switch (answer.kind) {
      case 'published': return `${ref} is published: ${answer.digest}`
      case 'missing': return `${ref} is not there`
      case 'denied': return `::notice title=Access denied::${ref} counts as not there. A registry may also deny access when the repository does not exist yet, and if it does exist, it refuses the publishing too. Its answer: ${answer.text}`
      case 'unclear': return `${ref} gave no clear answer: ${answer.text}`
    }
  })

  const unclear = results.flatMap(({ ref, answer }) => answer.kind === 'unclear' ? [{ ref, text: answer.text }] : [])
  if (unclear.length > 0) {
    const advice = unclear.every(({ text }) => text.includes(': 429 Too Many Requests')) ? RATE_LIMIT : OTHER_ANSWER
    return { answers, stop: `no clear answer for ${unclear.map(({ ref }) => ref).join(' and ')}, so nothing is published. The registry's own words are above. ${advice}` }
  }

  const published = results.flatMap(({ ref, answer }) => answer.kind === 'published' ? [{ ref, digest: answer.digest }] : [])
  const [first] = published
  if (first === undefined) return { answers, source: NEW_BUILD }
  if (published.some(({ digest }) => digest !== first.digest)) {
    return { answers, stop: `the registries hold different images of this version, so nothing is published: ${published.map(({ ref, digest }) => `${ref} is ${digest}`).join(', ')}. Release a new version instead` }
  }
  return { answers, source: `${first.ref.slice(0, first.ref.lastIndexOf(':'))}@${first.digest}` }
}

function lookUp (ref: string): Lookup {
  const { status, stdout, stderr, error } = spawnSync('docker', ['buildx', 'imagetools', 'inspect', '--format', '{{.Manifest.Digest}}', ref], { encoding: 'utf8' })
  if (error !== undefined) throw error
  return { ref, status, stdout, stderr }
}

await runAsScript(import.meta.url, 'docker-published', () => {
  const [tag, file] = process.argv.slice(2)
  if (tag === undefined || file === undefined) throw new Error('usage: docker-published.ts <tag> <file>')
  const { answers, source, stop } = chooseImage(versionTags(tag).map(lookUp))
  for (const answer of answers) console.log(answer)
  if (source === undefined) throw new Error(stop)
  console.log(source === NEW_BUILD
    ? 'This version is not published yet, so its tags get the new build.'
    : `This version keeps its published image, ${source}. The new build is not used.`)
  appendFileSync(file, `source=${source}\n`)
})
