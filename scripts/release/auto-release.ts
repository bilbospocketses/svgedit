// Decides what a push to master releases, and does it. .github/workflows/auto-release.yml runs it.
//
//   node scripts/release/auto-release.ts plan     says what the push asks for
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
  | { mode: 'tag'; version: string }

const bumpSubject = (version: string): string => `chore: bump to v${version}`

/** The version a bump commit set, or undefined for any other commit. GitHub adds the " (#12)". */
export function bumpedVersion (subject: string): string | undefined {
  const version = /^chore: bump to v(\d.*?)(?: \(#\d+\))?$/.exec(subject)?.[1]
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

interface Pull {
  number: number
  merged_at: string | null
  merge_commit_sha: string | null
  labels: Array<{ name: string }>
}

export function plan (api: Api, repo: string, sha: string): Plan {
  const { commit } = api<{ commit: { message: string } }>('GET', `repos/${repo}/commits/${sha}`)
  const version = bumpedVersion(commit.message.split('\n')[0] ?? '')
  if (version !== undefined) return { mode: 'tag', version }
  const pulls = api<Pull[]>('GET', `repos/${repo}/commits/${sha}/pulls`)
  const merged = pulls.find(pull => pull.merged_at !== null && pull.merge_commit_sha === sha)
  if (merged === undefined) return { mode: 'skip', reason: 'no merged PR made this commit' }
  const label = releaseLabel(merged.labels.map(({ name }) => name))
  if (label === undefined) return { mode: 'skip', reason: `PR #${merged.number} has no release label` }
  return { mode: 'bump', label, pr: merged.number }
}

export interface BumpOptions {
  repo: string
  root: string
  label: Label
  /** The PR that asked for the release. */
  pr: number
  /** The commit checked out at `root`, and its tree. */
  parent: string
  baseTree: string
}

/** Opens the bump PR. Running it again moves the same PR to a fresh commit. */
export function createBump (api: Api, { repo, root, label, pr, parent, baseTree }: BumpOptions): { version: string; pr: number } {
  const version = nextVersion(appVersion(root), label)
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

  const branch = `auto-release/v${version}`
  const ref = `refs/heads/${branch}`
  const refs = api<Array<{ ref: string }>>('GET', at(`git/matching-refs/heads/${branch}`))
  if (refs.some(existing => existing.ref === ref)) api('PATCH', at(`git/${ref}`), { sha: commit.sha, force: true })
  else api('POST', at('git/refs'), { ref, sha: commit.sha })

  const [owner = ''] = repo.split('/')
  const [open] = api<Array<{ number: number }>>('GET', at(`pulls?state=open&head=${owner}:${branch}`))
  if (open !== undefined) return { version, pr: open.number }
  const body = `## Summary\n\n- Sets the version to ${version} and dates its changelog notes. PR #${pr} asked for it with \`${label}\`.\n\n` +
    '## Test plan\n\n- [ ] CI is green. The merge then tags the release.\n'
  const created = api<{ number: number }>('POST', at('pulls'), { title: bumpSubject(version), head: branch, base: BASE, body })
  return { version, pr: created.number }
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
    const { mode, ...details } = plan(ghApi, repo, env('GITHUB_SHA'))
    console.log(`${mode}: ${JSON.stringify(details)}`)
    setOutputs({ mode, ...details })
  } else if (command === 'bump') {
    const label = releaseLabel([env('RELEASE_LABEL')])
    if (label === undefined) throw new Error('RELEASE_LABEL is not a release label')
    const { version, pr } = createBump(ghApi, {
      repo,
      root: ROOT,
      label,
      pr: Number(env('RELEASE_PR')),
      parent: git('rev-parse', 'HEAD'),
      baseTree: git('rev-parse', 'HEAD^{tree}')
    })
    execFileSync('gh', ['pr', 'merge', String(pr), '--repo', repo, '--auto', '--squash'], { stdio: 'inherit' })
    console.log(`PR #${pr} bumps to v${version} and merges when CI is green`)
  } else if (command === 'tag') {
    const version = env('RELEASE_VERSION')
    createTag(ghApi, { repo, root: ROOT, version, sha: git('rev-parse', 'HEAD') })
    console.log(`Tagged v${version}. release.yml builds it`)
  } else {
    throw new Error('usage: auto-release.ts plan | bump | tag')
  }
})
