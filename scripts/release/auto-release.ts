// Decides what to release, and does it. .github/workflows/auto-release.yml runs it, after a push to
// master or by hand with a version.
//
//   node scripts/release/auto-release.ts plan     says what the push, or the version, asks for
//   node scripts/release/auto-release.ts bump     opens the version bump PR
//   node scripts/release/auto-release.ts tag      tags a merged bump
//
// The bump commit and the tag are made through GitHub's API. GitHub signs a commit an app makes
// that way, and master takes only signed commits.
import { execFileSync } from 'node:child_process'
import { appendFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { BUMPED_FILES, bump, checkSemver, mismatches } from '../version.ts'
import { ROOT, appVersion, channelOf, runAsScript } from './product.ts'

const BASE = 'master'
const LABELS = ['release:beta', 'release:stable'] as const
type Label = typeof LABELS[number]

/** One GitHub REST call. */
export type Api = <T>(method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown) => T

export type Plan =
  | { mode: 'skip'; reason: string }
  | { mode: 'bump'; label: Label; pr: number }
  | { mode: 'bump'; version: string }
  | { mode: 'tag'; version: string }

const bumpSubject = (version: string): string => `chore: bump to v${version}`
const BUMP_BRANCHES = 'auto-release/v'
const bumpBranch = (version: string): string => `${BUMP_BRANCHES}${version}`

/** What a subject that looks like a bump's calls its version, unchecked. GitHub adds the " (#12)". */
const titledVersion = (subject: string): string | undefined => /^chore: bump to v(\d.*?)(?: \(#\d+\))?$/.exec(subject)?.[1]

/** The version a bump commit set, or undefined for any other commit. */
export function bumpedVersion (subject: string): string | undefined {
  const version = titledVersion(subject)
  if (version !== undefined) channelOf(checkSemver(version))
  return version
}

export function releaseLabel (labels: string[]): Label | undefined {
  const found = LABELS.filter(label => labels.includes(label))
  if (found.length > 1) throw new Error(`the PR has both ${found.join(' and ')}. Remove one, then run this job again`)
  return found[0]
}

/** A beta counts up from the last one. A stable release drops the beta suffix. */
export function nextVersion (current: string, label: Label): string {
  const channel = channelOf(current)
  const [core = '', beta = '0'] = current.split('-beta.')
  if (channel === 'beta') return label === 'release:beta' ? `${core}-beta.${Number(beta) + 1}` : core
  const [major, minor, patch] = core.split('.')
  const next = `${major}.${minor}.${Number(patch) + 1}`
  return label === 'release:beta' ? `${next}-beta.1` : next
}

/** SemVer 2.0.0 precedence: negative when `a` is older than `b`, 0 when they are equal. */
export function compareVersions (a: string, b: string): number {
  const split = (version: string): { core: string[]; pre: string[] } => {
    const [, core = '', pre = ''] = /^([^-]+)-?(.*)$/.exec(checkSemver(version)) ?? []
    return { core: core.split('.'), pre: pre === '' ? [] : pre.split('.') }
  }
  const one = (x: string, y: string): number => {
    const [xNumber, yNumber] = [x, y].map(part => /^\d+$/.test(part))
    if (xNumber && yNumber) return Number(x) - Number(y)
    if (xNumber !== yNumber) return xNumber ? -1 : 1
    return x === y ? 0 : x < y ? -1 : 1
  }
  /** The first difference decides. Without one, the longer list is newer. */
  const all = (x: string[], y: string[]): number =>
    x.map((part, i) => y[i] === undefined ? 1 : one(part, y[i])).find(order => order !== 0) ?? x.length - y.length
  const [x, y] = [split(a), split(b)]
  const core = all(x.core, y.core)
  if (core !== 0) return core
  // A finished version is newer than its own pre-releases.
  if (x.pre.length === 0 || y.pre.length === 0) return y.pre.length - x.pre.length
  return all(x.pre, y.pre)
}

/** Checks a version that was typed in. An older or equal one would never reach an installed app. */
export function requestedVersion (current: string, version: string): string {
  channelOf(checkSemver(version))
  if (compareVersions(version, current) <= 0) throw new Error(`${version} is not newer than ${current}, the current version`)
  return version
}

/** The plan for a run started by hand. The bump is made on master, so it must start there. */
export function planRequest (ref: string, current: string, version: string): Plan {
  if (ref !== `refs/heads/${BASE}`) throw new Error(`Run this workflow on ${BASE}, not on ${ref}`)
  return { mode: 'bump', version: requestedVersion(current, version) }
}

interface Pull {
  number: number
  merged_at: string | null
  merge_commit_sha: string | null
  labels: Array<{ name: string }>
  /** `repo` is null when a fork was deleted. */
  head: { ref: string; repo: { full_name: string } | null }
  base: { ref: string }
}

/** GitHub can list a merged PR a moment after its merge, so `plan` looks this many times. */
const LISTED_TRIES = 30
const WAIT_SECONDS = 10
const pause = (): void => { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, WAIT_SECONDS * 1000) }

/**
 * A commit is a bump when it is the merge of the PR that createBump opens. The subject alone proves
 * nothing: any PR can have that title, and a tag can never be taken back.
 */
export function plan (api: Api, repo: string, sha: string, wait: () => void = pause): Plan {
  const { commit } = api<{ commit: { message: string } }>('GET', `repos/${repo}/commits/${sha}`)
  const [subject = ''] = commit.message.split('\n')
  const titled = titledVersion(subject)
  const find = (): Pull | undefined => api<Pull[]>('GET', `repos/${repo}/commits/${sha}/pulls`)
    .find(pull => pull.merged_at !== null && pull.merge_commit_sha === sha)
  let merged = find()
  for (let tries = 1; merged === undefined && tries < LISTED_TRIES; tries++) {
    console.log(`GitHub lists no merged PR for ${sha} yet`)
    wait()
    merged = find()
  }
  if (merged === undefined) {
    if (titled !== undefined) throw new Error(`"${subject}" looks like a version bump, but GitHub lists no merged PR for it. Run this job again`)
    // A commit pushed straight to master has none.
    return { mode: 'skip', reason: `GitHub listed no merged PR for this commit within ${(LISTED_TRIES - 1) * WAIT_SECONDS} seconds` }
  }
  if (titled !== undefined) {
    const { number, head, base } = merged
    if (head.ref === bumpBranch(titled) && head.repo?.full_name === repo && base.ref === BASE) {
      return { mode: 'tag', version: bumpedVersion(subject) ?? titled }
    }
    console.log(`PR #${number} is titled like a version bump but is not one: it merged ${head.repo?.full_name ?? 'a deleted fork'}:${head.ref} into ${base.ref}`)
  }
  const label = releaseLabel(merged.labels.map(({ name }) => name))
  if (label === undefined) return { mode: 'skip', reason: `PR #${merged.number} has no release label` }
  return { mode: 'bump', label, pr: merged.number }
}

export interface BumpOptions {
  repo: string
  root: string
  version: string
  /** Who or what asked for the release, for the PR's text. */
  reason: string
  /** The commit checked out at `root`, and its tree. */
  parent: string
  baseTree: string
}

/** Opens the bump PR and returns its number. Running it again moves the same PR to a fresh commit. */
export function createBump (api: Api, { repo, root, version, reason, parent, baseTree }: BumpOptions): number {
  const at = (path: string): string => `repos/${repo}/${path}`
  bump(root, version)

  const tree = BUMPED_FILES.map(path => {
    const content = readFileSync(join(root, path), 'utf8')
    const { sha } = api<{ sha: string }>('POST', at('git/blobs'), { content, encoding: 'utf-8' })
    return { path, mode: '100644', type: 'blob', sha }
  })
  const { sha: treeSha } = api<{ sha: string }>('POST', at('git/trees'), { base_tree: baseTree, tree })
  const commit = api<{ sha: string; verification: { verified: boolean; reason: string } }>(
    'POST', at('git/commits'), { message: bumpSubject(version), tree: treeSha, parents: [parent] })
  if (!commit.verification.verified) throw new Error(`GitHub did not sign the bump commit (${commit.verification.reason}), so master would refuse it`)

  const branch = bumpBranch(version)
  const ref = `refs/heads/${branch}`
  const refs = api<Array<{ ref: string }>>('GET', at(`git/matching-refs/heads/${branch}`))
  if (refs.some(existing => existing.ref === ref)) api('PATCH', at(`git/${ref}`), { sha: commit.sha, force: true })
  else api('POST', at('git/refs'), { ref, sha: commit.sha })

  const [owner = ''] = repo.split('/')
  const [open] = api<Array<{ number: number }>>('GET', at(`pulls?state=open&head=${owner}:${branch}`))
  if (open !== undefined) return open.number
  const body = `## Summary\n\n- Sets the version to ${version} and dates its changelog notes. ${reason}\n\n` +
    '## Test plan\n\n- [ ] CI is green. The merge then tags the release.\n'
  const created = api<{ number: number }>('POST', at('pulls'), { title: bumpSubject(version), head: branch, base: BASE, body })
  return created.number
}

export interface OpenBump {
  number: number
  version: string
}

/** The bump PRs that have not merged yet. */
export function openBumps (api: Api, repo: string): OpenBump[] {
  const [owner = ''] = repo.split('/')
  const refs = api<Array<{ ref: string }>>('GET', `repos/${repo}/git/matching-refs/heads/${BUMP_BRANCHES}`)
  return refs.flatMap(({ ref }) => {
    const branch = ref.slice('refs/heads/'.length)
    const pulls = api<Array<{ number: number }>>('GET', `repos/${repo}/pulls?state=open&head=${owner}:${branch}`)
    return pulls.map(({ number }) => ({ number, version: branch.slice(BUMP_BRANCHES.length) }))
  })
}

export interface BumpRequest extends BumpOptions {
  /** Whether a person asked for exactly this version. */
  byHand: boolean
}

/**
 * Answers one request for a release. Bump PRs all change the same lines, so only one of them can
 * merge. The newest version wins, whichever was asked for first. Its PR is made again from the
 * newest master, which holds what the others would have released, so no request is lost.
 */
export function requestBump (api: Api, gh: (...args: string[]) => void, { byHand, ...options }: BumpRequest): string {
  const { repo, version: asked, parent } = options
  const open = openBumps(api, repo)
  const newest = open.reduce<OpenBump | undefined>((best, bump) => compareVersions(bump.version, best?.version ?? asked) > 0 ? bump : best, undefined)
  if (newest !== undefined && byHand) {
    throw new Error(`v${asked} is not released, because PR #${newest.number} already bumps to the newer v${newest.version}. To release v${asked}, close that PR and run this again`)
  }
  const version = newest?.version ?? asked
  for (const older of open.filter(bump => compareVersions(bump.version, version) < 0)) {
    gh('pr', 'close', String(older.number), '--repo', repo, '--delete-branch',
      '--comment', `v${version} overtook this release. It holds everything this one would have held.`)
    console.log(`Closed PR #${older.number}: v${version} overtook v${older.version}`)
  }

  const pr = createBump(api, { ...options, version })
  const { object } = api<{ object: { sha: string } }>('GET', `repos/${repo}/git/ref/heads/${BASE}`)
  if (object.sha !== parent) throw new Error(`${BASE} moved while PR #${pr} was made, so that PR may not merge. Run this job again`)
  gh('pr', 'merge', String(pr), '--repo', repo, '--auto', '--squash')
  const merges = `PR #${pr} bumps to v${version} and merges when CI is green`
  return newest === undefined ? merges : `v${asked} is not released on its own: the newer v${version} overtook it and holds the same changes. ${merges}`
}

export interface TagOptions {
  repo: string
  root: string
  version: string
  sha: string
}

/** Tags a bump commit. The tag starts release.yml, and the repo's rules let nobody delete or move it. */
export function createTag (api: Api, { repo, root, version, sha }: TagOptions): void {
  const { problems } = mismatches(root, version)
  if (problems.length > 0) throw new Error(`v${version} not tagged, because the files disagree:\n  ${problems.join('\n  ')}`)

  const tag = `v${version}`
  const ref = `refs/tags/${tag}`
  const at = (path: string): string => `repos/${repo}/${path}`
  const refs = api<Array<{ ref: string; object: { type: string; sha: string } }>>('GET', at(`git/matching-refs/tags/${tag}`))
  const existing = refs.find(found => found.ref === ref)?.object
  if (existing !== undefined) {
    const target = existing.type === 'tag' ? api<{ object: { sha: string } }>('GET', at(`git/tags/${existing.sha}`)).object.sha : existing.sha
    if (target !== sha) throw new Error(`${tag} already exists, on ${target}`)
    console.log(`${tag} is already on this commit`)
    return
  }
  const { sha: object } = api<{ sha: string }>('POST', at('git/tags'), { tag, message: tag, object: sha, type: 'commit' })
  api('POST', at('git/refs'), { ref, sha: object })
}

const ghApi: Api = <T>(method: string, path: string, body?: unknown): T => {
  const input = body === undefined ? [] : ['--input', '-']
  // The body goes through stdin: the changelog is longer than a command line may be.
  const text = execFileSync('gh', ['api', '--method', method, path, ...input], {
    encoding: 'utf8',
    input: body === undefined ? '' : JSON.stringify(body),
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'inherit']
  })
  return JSON.parse(text) as T
}

function env (name: string): string {
  const value = process.env[name]
  if (value === undefined || value === '') throw new Error(`${name} is not set`)
  return value
}

function setOutputs (values: Record<string, string | number>): void {
  const file = process.env['GITHUB_OUTPUT']
  if (file === undefined) return
  appendFileSync(file, Object.entries(values).map(([name, value]) => `${name}=${value}\n`).join(''))
}

await runAsScript(import.meta.url, 'auto-release', () => {
  const [command] = process.argv.slice(2)
  const repo = env('GITHUB_REPOSITORY')
  const git = (...args: string[]): string => execFileSync('git', ['-C', ROOT, ...args], { encoding: 'utf8' }).trim()
  if (command === 'plan') {
    const { mode, ...details } = env('GITHUB_EVENT_NAME') === 'workflow_dispatch'
      ? planRequest(env('GITHUB_REF'), appVersion(), env('RELEASE_VERSION'))
      : plan(ghApi, repo, env('GITHUB_SHA'))
    console.log(`${mode}: ${JSON.stringify(details)}`)
    setOutputs({ mode, ...details })
  } else if (command === 'bump') {
    const byHand = process.env['RELEASE_VERSION']
    const label = releaseLabel([process.env['RELEASE_LABEL'] ?? ''])
    let version: string
    let reason: string
    if (byHand !== undefined && byHand !== '') {
      version = requestedVersion(appVersion(), byHand)
      reason = 'It was asked for by hand.'
    } else if (label !== undefined) {
      version = nextVersion(appVersion(), label)
      reason = `PR #${env('RELEASE_PR')} asked for it with \`${label}\`.`
    } else {
      throw new Error('neither RELEASE_VERSION nor a release label in RELEASE_LABEL')
    }
    const gh = (...args: string[]): void => { execFileSync('gh', args, { stdio: 'inherit' }) }
    console.log(requestBump(ghApi, gh, {
      repo,
      root: ROOT,
      version,
      reason,
      byHand: byHand !== undefined && byHand !== '',
      parent: git('rev-parse', 'HEAD'),
      baseTree: git('rev-parse', 'HEAD^{tree}')
    }))
  } else if (command === 'tag') {
    const version = env('RELEASE_VERSION')
    createTag(ghApi, { repo, root: ROOT, version, sha: git('rev-parse', 'HEAD') })
    console.log(`Tagged v${version}. release.yml builds it`)
  } else {
    throw new Error('usage: auto-release.ts plan | bump | tag')
  }
})
