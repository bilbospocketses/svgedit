// @vitest-environment node
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { bumpedVersion, compareVersions, createBump, createTag, nextVersion, openBumps, plan, planRequest, releaseLabel, requestBump, requestedVersion, type Api } from '../../../../scripts/release/auto-release.js'
import { BUMPED_FILES, bump, mismatches } from '../../../../scripts/version.js'

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url))
const REPO = 'owner/app'
const SHA = 'c0ffee'

interface Call { method: string; path: string; body: unknown }
/** Answers from a table of "METHOD path" and records every call. */
const fakeApi = (answers: Record<string, unknown>): { api: Api; calls: Call[] } => {
  const calls: Call[] = []
  const api: Api = <T>(method: string, path: string, body?: unknown): T => {
    calls.push({ method, path, body })
    const key = `${method} ${path.replace(`repos/${REPO}/`, '')}`
    if (!(key in answers)) throw new Error(`unexpected call: ${key}`)
    const answer = answers[key]
    return (typeof answer === 'function' ? (answer as (sent: unknown) => unknown)(body) : answer) as T
  }
  return { api, calls }
}

describe('bump commits', () => {
  it.each([
    ['chore: bump to v7.5.0', '7.5.0'],
    ['chore: bump to v7.5.0 (#12)', '7.5.0'],
    ['chore: bump to v7.5.0-beta.3 (#12)', '7.5.0-beta.3'],
    ['chore: bump to vite 8', undefined],
    ['fix: chore: bump to v7.5.0', undefined],
    ['feat: something (#12)', undefined]
  ])('%j gives %j', (subject, version) => { expect(bumpedVersion(subject)).toBe(version) })

  it.each(['chore: bump to v7.5', 'chore: bump to v7.5.0-rc.1', 'chore: bump to v7.5.0 and more'])('refuses %j', subject => {
    expect(() => bumpedVersion(subject)).toThrow()
  })
})

describe('next version', () => {
  it.each([
    ['7.4.1', 'release:beta', '7.4.2-beta.1'],
    ['7.4.2-beta.1', 'release:beta', '7.4.2-beta.2'],
    ['7.4.2-beta.9', 'release:beta', '7.4.2-beta.10'],
    ['7.4.2-beta.10', 'release:stable', '7.4.2'],
    ['7.4.9', 'release:stable', '7.4.10']
  ] as const)('%s with %s is %s', (current, label, next) => { expect(nextVersion(current, label)).toBe(next) })

  it('carries on from a version that was asked for by hand', () => {
    expect(nextVersion('8.0.0-beta.1', 'release:beta')).toBe('8.0.0-beta.2')
    expect(nextVersion('8.0.0-beta.2', 'release:stable')).toBe('8.0.0')
  })

  it('refuses a version it does not know how to follow', () => {
    expect(() => nextVersion('7.4.2-rc.1', 'release:beta')).toThrow('neither X.Y.Z nor X.Y.Z-beta.N')
  })
})

describe('version order', () => {
  // Lowest first: the example from semver.org's rule 11, then the versions this repo uses.
  const ordered = [
    '1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0',
    '7.4.1', '7.4.2-beta.1', '7.4.10', '7.10.0', '8.0.0-beta.1', '8.0.0-beta.2', '8.0.0-beta.10', '8.0.0', '10.0.0'
  ]
  it('follows semver precedence', () => {
    ordered.forEach((a, i) => {
      ordered.forEach((b, j) => {
        expect(Math.sign(compareVersions(a, b)), `${a} against ${b}`).toBe(Math.sign(i - j))
      })
    })
  })
  it('refuses what is not a version', () => {
    expect(() => compareVersions('8.0', '7.4.1')).toThrow('not a version')
    expect(() => compareVersions('8.0.0', '7.4.01')).toThrow('not a version')
  })
})

describe('a version asked for by hand', () => {
  it.each([['7.4.1', '8.0.0-beta.1'], ['8.0.0-beta.2', '8.0.0-beta.10'], ['8.0.0-beta.10', '8.0.0']])('from %s takes %s', (current, version) => {
    expect(requestedVersion(current, version)).toBe(version)
  })
  it.each([['7.4.1', '7.4.1'], ['7.4.1', '7.4.1-beta.1'], ['8.0.0-beta.10', '8.0.0-beta.2'], ['8.0.0', '8.0.0-beta.11'], ['7.10.0', '7.9.0']])('from %s refuses %s', (current, version) => {
    expect(() => requestedVersion(current, version)).toThrow(`${version} is not newer than ${current}`)
  })
  it.each(['v8.0.0', '8.0', '', '8.0.0-beta.01', '08.0.0', '8.0.0+1', '8.0.0 ', '8.0.0\nmode=tag'])('refuses %j, which is not a version', version => {
    expect(() => requestedVersion('7.4.1', version)).toThrow('not a version')
  })
  it('refuses a version with no channel', () => {
    expect(() => requestedVersion('7.4.1', '8.0.0-rc.1')).toThrow('neither X.Y.Z nor X.Y.Z-beta.N')
  })
  it('is planned only on master', () => {
    expect(planRequest('refs/heads/master', '7.4.1', '8.0.0-beta.1')).toEqual({ mode: 'bump', version: '8.0.0-beta.1' })
    expect(() => planRequest('refs/heads/feature', '7.4.1', '8.0.0-beta.1')).toThrow('Run this workflow on master, not on refs/heads/feature')
  })
})

describe('release labels', () => {
  it('finds the one release label', () => {
    expect(releaseLabel(['bug', 'release:beta'])).toBe('release:beta')
    expect(releaseLabel(['release:stable'])).toBe('release:stable')
    expect(releaseLabel(['bug', 'release'])).toBeUndefined()
  })
  it('refuses both at once', () => {
    expect(() => releaseLabel(['release:beta', 'release:stable'])).toThrow('both release:beta and release:stable')
  })
})

describe('plan', () => {
  const push = (message: string, pulls: unknown[] = []): Api => fakeApi({
    [`GET commits/${SHA}`]: { commit: { message } },
    [`GET commits/${SHA}/pulls`]: pulls
  }).api
  const from = (ref: string, repo: string | null = REPO, base = 'master'): object =>
    ({ head: { ref, repo: repo === null ? null : { full_name: repo } }, base: { ref: base } })
  const pull = (labels: string[], extra: object = {}): object =>
    ({ number: 12, merged_at: '2030-01-01T00:00:00Z', merge_commit_sha: SHA, labels: labels.map(name => ({ name })), ...from('feat/x'), ...extra })
  const bumpPull = pull([], from('auto-release/v7.5.0'))

  it('tags after a bump commit, whatever the body says', () => {
    expect(plan(push('chore: bump to v7.5.0 (#12)\n\nmore', [bumpPull]), REPO, SHA)).toEqual({ mode: 'tag', version: '7.5.0' })
  })

  it.each<[string, object]>([
    ['another branch', from('fix/x')],
    ['the bump branch of another version', from('auto-release/v7.5.1')],
    ['a fork', from('auto-release/v7.5.0', 'someone/app')],
    ['a fork that is gone', from('auto-release/v7.5.0', null)],
    ['a bump branch merged somewhere else', from('auto-release/v7.5.0', REPO, 'next')]
  ])('does not tag a PR with a bump\'s title from %s, and treats it like any other', (_name, extra) => {
    const subject = 'chore: bump to v7.5.0 (#12)'
    expect(plan(push(subject, [pull([], extra)]), REPO, SHA)).toEqual({ mode: 'skip', reason: 'PR #12 has no release label' })
    expect(plan(push(subject, [pull(['release:beta'], extra)]), REPO, SHA)).toEqual({ mode: 'bump', label: 'release:beta', pr: 12 })
  })

  it('takes a title that only starts like a bump\'s for what it is', () => {
    expect(plan(push('chore: bump to v24 of Node (#12)', [pull(['release:beta'])]), REPO, SHA).mode).toBe('bump')
  })

  it('waits for GitHub to list the merged bump PR', () => {
    const lists = [[], [pull([], { merged_at: null })], [bumpPull]]
    const { api } = fakeApi({
      [`GET commits/${SHA}`]: { commit: { message: 'chore: bump to v7.5.0 (#12)' } },
      [`GET commits/${SHA}/pulls`]: () => lists.shift()
    })
    let waits = 0
    expect(plan(api, REPO, SHA, () => { waits++ })).toEqual({ mode: 'tag', version: '7.5.0' })
    expect(waits).toBe(2)
  })

  it('fails when GitHub never lists it, so no bump goes untagged unnoticed', () => {
    let waits = 0
    expect(() => plan(push('chore: bump to v7.5.0 (#12)'), REPO, SHA, () => { waits++ })).toThrow('looks like a version bump, but GitHub lists no merged PR')
    expect(waits).toBeGreaterThan(5)
  })
  it('bumps after a labeled PR', () => {
    expect(plan(push('feat: x (#12)', [pull(['release:beta'])]), REPO, SHA)).toEqual({ mode: 'bump', label: 'release:beta', pr: 12 })
  })
  it('does nothing without a label or a PR', () => {
    expect(plan(push('feat: x (#12)', [pull(['bug'])]), REPO, SHA).mode).toBe('skip')
    expect(plan(push('feat: x'), REPO, SHA, () => {}).mode).toBe('skip')
  })
  it('ignores PRs that only contain the commit', () => {
    const others = [pull(['release:beta'], { merge_commit_sha: 'other' }), pull(['release:beta'], { merged_at: null })]
    expect(plan(push('feat: x', others), REPO, SHA, () => {}).mode).toBe('skip')
  })

  it('waits for GitHub to list a labeled PR too', () => {
    const lists = [[], [], [pull(['release:beta'])]]
    const { api } = fakeApi({
      [`GET commits/${SHA}`]: { commit: { message: 'feat: x (#12)' } },
      [`GET commits/${SHA}/pulls`]: () => lists.shift()
    })
    let waits = 0
    expect(plan(api, REPO, SHA, () => { waits++ })).toEqual({ mode: 'bump', label: 'release:beta', pr: 12 })
    expect(waits).toBe(2)
  })

  it('skips a commit that GitHub never lists a PR for, and says how long it looked', () => {
    let waits = 0
    expect(plan(push('feat: x'), REPO, SHA, () => { waits++ }))
      .toEqual({ mode: 'skip', reason: 'GitHub listed no merged PR for this commit within 290 seconds' })
    expect(waits).toBe(29)
  })
})

describe('with a copy of the repo\'s version files', () => {
  let root: string
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'svgedit-auto-release-'))
    for (const file of BUMPED_FILES) {
      mkdirSync(dirname(join(root, file)), { recursive: true })
      cpSync(join(REPO_ROOT, file), join(root, file))
    }
    // Not the repo's: a bump refuses a version that already has notes, so these tests would fail
    // in the real bump PR of the versions they use.
    writeFileSync(join(root, 'CHANGELOG.md'), '# Changelog\n\n## [Unreleased]\n\n- One.\n')
    bump(root, '9.0.0', '2030-01-01')
  })
  afterEach(() => { rmSync(root, { recursive: true, force: true }) })

  describe('createBump', () => {
    const BRANCH = 'auto-release/v9.0.1-beta.1'
    const answers = (): Record<string, unknown> => {
      let blobs = 0
      return {
        'POST git/blobs': () => ({ sha: `blob${blobs++}` }),
        'POST git/trees': { sha: 'tree' },
        'POST git/commits': { sha: 'commit', verification: { verified: true, reason: 'valid' } },
        [`GET git/matching-refs/heads/${BRANCH}`]: [],
        'POST git/refs': {},
        [`GET pulls?state=open&head=owner:${BRANCH}`]: [],
        'POST pulls': { number: 34 }
      }
    }
    const options = { repo: REPO, version: '9.0.1-beta.1', reason: 'PR #12 asked for it.', parent: SHA, baseTree: 'base' }
    const sent = <T>(calls: Call[], method: string, path: string): T[] =>
      calls.filter(call => call.method === method && call.path === `repos/${REPO}/${path}`).map(call => call.body as T)

    it('commits exactly the files a bump writes, as the bump wrote them', () => {
      const { api, calls } = fakeApi(answers())
      expect(createBump(api, { ...options, root })).toBe(34)
      expect(mismatches(root, '9.0.1-beta.1').problems).toEqual([])
      expect(sent(calls, 'POST', 'git/blobs')).toEqual(BUMPED_FILES.map(file => ({ content: readFileSync(join(root, file), 'utf8'), encoding: 'utf-8' })))
      expect(sent(calls, 'POST', 'git/trees')).toEqual([{
        base_tree: 'base',
        tree: BUMPED_FILES.map((path, i) => ({ path, mode: '100644', type: 'blob', sha: `blob${i}` }))
      }])
      expect(sent(calls, 'POST', 'git/commits')).toEqual([{ message: 'chore: bump to v9.0.1-beta.1', tree: 'tree', parents: [SHA] }])
      expect(sent(calls, 'POST', 'git/refs')).toEqual([{ ref: `refs/heads/${BRANCH}`, sha: 'commit' }])
      expect(sent<{ title: string; head: string; base: string }>(calls, 'POST', 'pulls'))
        .toMatchObject([{ title: 'chore: bump to v9.0.1-beta.1', head: BRANCH, base: 'master', body: expect.stringContaining('PR #12 asked for it.') as string }])
    })

    it('makes a commit the tag step will recognize', () => {
      const { api, calls } = fakeApi(answers())
      createBump(api, { ...options, root })
      const [commit] = sent<{ message: string }>(calls, 'POST', 'git/commits')
      expect(bumpedVersion(commit?.message ?? '')).toBe(options.version)
    })

    it('updates the open bump PR when it runs again', () => {
      const { api, calls } = fakeApi({
        ...answers(),
        [`GET git/matching-refs/heads/${BRANCH}`]: [{ ref: `refs/heads/${BRANCH}0` }, { ref: `refs/heads/${BRANCH}` }],
        [`PATCH git/refs/heads/${BRANCH}`]: {},
        [`GET pulls?state=open&head=owner:${BRANCH}`]: [{ number: 30 }]
      })
      expect(createBump(api, { ...options, root })).toBe(30)
      expect(sent(calls, 'PATCH', `git/refs/heads/${BRANCH}`)).toEqual([{ sha: 'commit', force: true }])
      expect(sent(calls, 'POST', 'git/refs')).toEqual([])
      expect(sent(calls, 'POST', 'pulls')).toEqual([])
    })

    it('makes no branch from a commit GitHub did not sign', () => {
      const { api, calls } = fakeApi({ ...answers(), 'POST git/commits': { sha: 'commit', verification: { verified: false, reason: 'unsigned' } } })
      expect(() => createBump(api, { ...options, root })).toThrow('GitHub did not sign the bump commit (unsigned)')
      expect(sent(calls, 'POST', 'git/refs')).toEqual([])
    })
  })

  describe('requestBump', () => {
    const asked = { repo: REPO, version: '9.0.1-beta.1', reason: 'PR #12 asked for it.', parent: SHA, baseTree: 'base', byHand: false }
    /** GitHub with these bump PRs open: a version and its PR number each. */
    const github = (open: Record<string, number>, master = SHA) => {
      const answers: Record<string, unknown> = {
        'GET git/matching-refs/heads/auto-release/v': Object.keys(open).map(version => ({ ref: `refs/heads/auto-release/v${version}` })),
        'POST git/blobs': { sha: 'blob' },
        'POST git/trees': { sha: 'tree' },
        'POST git/commits': { sha: 'commit', verification: { verified: true, reason: 'valid' } },
        'POST git/refs': {},
        'POST pulls': { number: 34 },
        'GET git/ref/heads/master': { object: { sha: master } }
      }
      for (const version of new Set([...Object.keys(open), asked.version, '9.0.1'])) {
        const branch = `auto-release/v${version}`
        const number = open[version]
        answers[`GET git/matching-refs/heads/${branch}`] = number === undefined ? [] : [{ ref: `refs/heads/${branch}` }]
        answers[`GET pulls?state=open&head=owner:${branch}`] = number === undefined ? [] : [{ number }]
        answers[`PATCH git/refs/heads/${branch}`] = {}
      }
      const ran: string[] = []
      const { api, calls } = fakeApi(answers)
      const commits = (): unknown[] => calls.filter(({ path }) => path.endsWith('/git/commits')).map(({ body }) => (body as { message: string }).message)
      return { api, calls, commits, ran, gh: (...args: string[]): void => { ran.push(args.join(' ')) } }
    }
    const merge = (pr: number): string => `pr merge ${pr} --repo ${REPO} --auto --squash`
    const close = (pr: number, by: string): string =>
      `pr close ${pr} --repo ${REPO} --delete-branch --comment v${by} overtook this release. It holds everything this one would have held.`

    it('lists the open bump PRs with their versions', () => {
      expect(openBumps(github({ '9.0.1-beta.1': 30, '9.0.1': 31 }).api, REPO)).toEqual([{ number: 30, version: '9.0.1-beta.1' }, { number: 31, version: '9.0.1' }])
      expect(openBumps(github({}).api, REPO)).toEqual([])
    })

    it('opens a bump PR that merges by itself', () => {
      const { api, gh, ran, commits } = github({})
      expect(requestBump(api, gh, { ...asked, root })).toBe('PR #34 bumps to v9.0.1-beta.1 and merges when CI is green')
      expect(commits()).toEqual(['chore: bump to v9.0.1-beta.1'])
      expect(ran).toEqual([merge(34)])
    })

    it('makes the PR again when the same version is asked for twice', () => {
      const { api, gh, ran } = github({ '9.0.1-beta.1': 30 })
      expect(requestBump(api, gh, { ...asked, root })).toContain('PR #30 bumps to v9.0.1-beta.1')
      expect(ran).toEqual([merge(30)])
    })

    it('closes an older bump, which could no longer merge', () => {
      const { api, gh, ran, commits } = github({ '9.0.1-beta.1': 30 })
      expect(requestBump(api, gh, { ...asked, root, version: '9.0.1' })).toBe('PR #34 bumps to v9.0.1 and merges when CI is green')
      expect(commits()).toEqual(['chore: bump to v9.0.1'])
      expect(ran).toEqual([close(30, '9.0.1'), merge(34)])
    })

    it('never replaces a newer bump: it makes that one again, from the newest master', () => {
      const { api, gh, ran, commits } = github({ '9.0.1': 31 })
      const said = requestBump(api, gh, { ...asked, root })
      expect(said).toContain('v9.0.1-beta.1 is not released on its own: the newer v9.0.1 overtook it')
      expect(said).toContain('PR #31 bumps to v9.0.1')
      expect(commits()).toEqual(['chore: bump to v9.0.1'])
      expect(ran).toEqual([merge(31)])
    })

    it('refuses a version asked for by hand when a newer bump is open, and changes nothing', () => {
      const { api, gh, ran, calls } = github({ '9.0.1': 31 })
      expect(() => requestBump(api, gh, { ...asked, root, byHand: true })).toThrow('v9.0.1-beta.1 is not released, because PR #31 already bumps to the newer v9.0.1')
      expect(ran).toEqual([])
      expect(calls.every(({ method }) => method === 'GET')).toBe(true)
    })

    it('fails when master moved meanwhile, because the PR may then not merge', () => {
      const { api, gh, ran } = github({}, 'newer')
      expect(() => requestBump(api, gh, { ...asked, root })).toThrow('master moved while PR #34 was made')
      expect(ran).toEqual([])
    })
  })

  describe('createTag', () => {
    const existing = (ref: object): Record<string, unknown> => ({ 'GET git/matching-refs/tags/v9.0.0': [ref] })
    const options = { repo: REPO, version: '9.0.0', sha: SHA }

    it('makes an annotated tag on the bump commit', () => {
      const { api, calls } = fakeApi({ 'GET git/matching-refs/tags/v9.0.0': [], 'POST git/tags': { sha: 'tagged' }, 'POST git/refs': {} })
      createTag(api, { ...options, root })
      expect(calls.slice(1).map(call => call.body)).toEqual([
        { tag: 'v9.0.0', message: 'v9.0.0', object: SHA, type: 'commit' },
        { ref: 'refs/tags/v9.0.0', sha: 'tagged' }
      ])
    })

    it('makes no tag when a file holds another version, because a tag cannot be taken back', () => {
      const { api, calls } = fakeApi({})
      expect(() => { createTag(api, { ...options, root, version: '9.0.1' }) }).toThrow('package.json')
      expect(calls).toEqual([])
    })

    it('accepts its own tag from an earlier run', () => {
      const { api, calls } = fakeApi({
        ...existing({ ref: 'refs/tags/v9.0.0', object: { type: 'tag', sha: 'tagged' } }),
        'GET git/tags/tagged': { object: { sha: SHA } }
      })
      createTag(api, { ...options, root })
      expect(calls.every(call => call.method === 'GET')).toBe(true)
    })

    it('fails when the tag is on another commit', () => {
      const { api } = fakeApi(existing({ ref: 'refs/tags/v9.0.0', object: { type: 'commit', sha: 'other' } }))
      expect(() => { createTag(api, { ...options, root }) }).toThrow('v9.0.0 already exists, on other')
    })
  })
})
