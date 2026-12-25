// @vitest-environment node
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { chooseImage, type Lookup } from '../../../scripts/docker-published.js'
import { versionTags } from '../../../scripts/docker-tags.js'

const [GHCR = '', HUB = ''] = versionTags('v8.0.1')
const [A, B] = ['a', 'b'].map(digit => `sha256:${digit.repeat(64)}`) as [string, string]
const REPO = 'bilbospocketses/svgedit'

const published = (digest: string) => (ref: string): Lookup => ({ ref, status: 0, stdout: digest, stderr: '' })
/** A failed lookup, with what buildx 0.39.1 prints on stderr. */
const failed = (stderr: string | ((ref: string) => string), status: number | null = 1) => (ref: string): Lookup =>
  ({ ref, status, stdout: '', stderr: typeof stderr === 'string' ? stderr : stderr(ref) })
const missing = failed(ref => `ERROR: ${ref}: not found\n`)

/** What each registry says for a repository that does not exist, and in no other registry's words. */
const HUB_DENIES = 'ERROR: pull access denied, repository does not exist or may require authorization: server message: insufficient_scope: authorization failed\n'
const GHCR_DENIES: Array<[string, string]> = [
  ['without a login', `ERROR: failed to authorize: failed to fetch anonymous token: unexpected status from GET request to https://ghcr.io/token?scope=${encodeURIComponent(`repository:${REPO}:pull`)}&service=ghcr.io: 403 Forbidden\n`],
  ['with a login', `ERROR: failed to authorize: failed to fetch oauth token: unexpected status from GET request to https://ghcr.io/token?scope=${encodeURIComponent(`repository:${REPO}:pull`)}&service=ghcr.io: 403 Forbidden\n`],
  ['for the tag', `ERROR: unexpected status from HEAD request to https://ghcr.io/v2/${REPO}/manifests/8.0.1: 403 Forbidden\ndenied\n`],
  ['for the tag, with a reason', `ERROR: unexpected status from HEAD request to https://ghcr.io/v2/${REPO}/manifests/8.0.1: 403 Forbidden\ndenied: permission_denied: read_package\n`]
]

const unclear: Array<[string, (ref: string) => Lookup]> = [
  ['a rate limit', failed(`ERROR: unexpected status from HEAD request to https://registry-1.docker.io/v2/${REPO}/manifests/8.0.1: 429 Too Many Requests\ntoomanyrequests: You have reached your unauthenticated pull rate limit.\n`)],
  ['a rate limit on the token', failed('ERROR: failed to authorize: failed to fetch oauth token: unexpected status from POST request to https://auth.docker.io/token: 429 Too Many Requests\n')],
  ['a server error', failed(`ERROR: unexpected status from HEAD request to https://ghcr.io/v2/${REPO}/manifests/8.0.1: 503 Service Unavailable\n`)],
  ['a server error on the token', failed('ERROR: failed to authorize: failed to fetch oauth token: unexpected status from GET request to https://ghcr.io/token: 500 Internal Server Error\n')],
  ['a timeout', failed(`ERROR: failed to do request: Head "https://ghcr.io/v2/${REPO}/manifests/8.0.1": dial tcp 140.82.112.33:443: i/o timeout\n`)],
  ['a name that does not resolve', failed(`ERROR: failed to do request: Head "https://ghcr.io/v2/${REPO}/manifests/8.0.1": dial tcp: lookup ghcr.io: no such host\n`)],
  ['a wrong password', failed('ERROR: failed to authorize: failed to fetch oauth token: unexpected status from GET request to https://auth.docker.io/token: 401 Unauthorized\n')],
  ['a token that is not accepted', failed('ERROR: pull access denied, repository does not exist or may require authorization: server message: invalid_token: authorization failed\n')],
  ['a refusal without the registry\'s "denied"', failed(`ERROR: unexpected status from HEAD request to https://ghcr.io/v2/${REPO}/manifests/8.0.1: 403 Forbidden\n`)],
  ['a refusal by Docker Hub\'s token server', failed('ERROR: failed to authorize: failed to fetch oauth token: unexpected status from GET request to https://auth.docker.io/token?scope=x&service=registry.docker.io: 403 Forbidden\n')],
  ['a refusal by a server with a similar name', failed('ERROR: failed to authorize: failed to fetch oauth token: unexpected status from GET request to https://ghcr.io.example.com/token: 403 Forbidden\n')],
  ['a refusal by Docker Hub for the tag', failed(`ERROR: unexpected status from HEAD request to https://registry-1.docker.io/v2/${REPO}/manifests/8.0.1: 403 Forbidden\ndenied\n`)],
  // The tag is there, and part of its image is not.
  ['a published image with a missing part', failed(`ERROR: content at https://ghcr.io/v2/${REPO}/manifests/${A} not found: not found\n`)],
  ['another tag that is not found', failed(ref => `ERROR: ${ref}-beta.1: not found\n`)],
  ['"not found" after a different exit', failed(ref => `ERROR: ${ref}: not found\n`, 130)],
  ['a lookup that was killed', failed('', null)],
  ['no output', published('')],
  ['output that is no digest', published('sha256:abc')],
  ['a digest from a lookup that failed', ref => ({ ref, status: 1, stdout: A, stderr: '' })]
]

/** `earlier` is the first release in git, when that is not the one being published. */
const choose = (ghcr: (ref: string) => Lookup, hub: (ref: string) => Lookup, earlier?: string) => chooseImage([ghcr(GHCR), hub(HUB)], earlier)
const FIRST_RULE = '"Denied" counts as "not there" here: git has no release before this one'

describe('the image a version\'s tags get', () => {
  it('is the new build when neither registry has the version', () => {
    expect(choose(missing, missing)).toEqual({ rule: FIRST_RULE, answers: [`${GHCR} is not there`, `${HUB} is not there`], source: 'new-build' })
  })

  it('is the published one when both have the same', () => {
    expect(choose(published(A), published(`${A}\n`))).toEqual({
      rule: FIRST_RULE,
      answers: [`${GHCR} is published: ${A}`, `${HUB} is published: ${A}`],
      source: `ghcr.io/${REPO}@${A}`
    })
  })

  it('is the published one when only one registry has it', () => {
    expect(choose(published(A), missing).source).toBe(`ghcr.io/${REPO}@${A}`)
    expect(choose(missing, published(B)).source).toBe(`docker.io/${REPO}@${B}`)
  })

  it('is none when the registries differ, and both are named', () => {
    const { source, stop } = choose(published(A), published(B))
    expect(source).toBeUndefined()
    expect(stop).toContain(`${GHCR} is ${A}, ${HUB} is ${B}`)
  })

  it.each([['v7.4.1'], [undefined]])('needs no rule for "denied" when both answer, with %s before it', earlier => {
    expect(choose(missing, missing, earlier).source).toBe('new-build')
    expect(choose(missing, published(B), earlier).source).toBe(`docker.io/${REPO}@${B}`)
  })

  // A registry may deny a repository that does not exist yet, which must not stop the first release.
  it.each(GHCR_DENIES)('is the new build of the first release when both deny, and the log says so: GHCR %s', (_name, stderr) => {
    const deny = failed(stderr)
    const hubDenies = failed(HUB_DENIES)
    expect(choose(deny, hubDenies)).toMatchObject({ rule: FIRST_RULE, source: 'new-build' })
    expect(choose(missing, hubDenies).source).toBe('new-build')
    expect(choose(deny, published(B)).source).toBe(`docker.io/${REPO}@${B}`)

    const [answer = ''] = choose(deny, missing).answers
    expect(answer).toMatch(/^::notice title=Access denied::.* counts as not there\./)
    expect(answer).toContain(stderr.split('\n')[0])
    expect(answer).not.toContain('\n')
  })

  // The registry that denies may hold this version, and the other one would get a second image of it.
  it('is none when a registry denies a later release, whatever the other registry says', () => {
    for (const [, stderr] of GHCR_DENIES) {
      for (const other of [missing, published(B), failed(HUB_DENIES)]) {
        const choice = choose(failed(stderr), other, 'v8.0.0')
        expect(choice).toMatchObject({ rule: '"Denied" stops this run: git has v8.0.0 from before this one' })
        expect(choice.source).toBeUndefined()
        expect(choice.stop).toContain(`no clear answer for ${GHCR}`)
        expect(choice.answers[0]).toBe(`${GHCR} denied the lookup: ${stderr.trim().replaceAll('\n', ' | ')}`)
      }
    }
    for (const other of [missing, published(A)]) {
      const choice = choose(other, failed(HUB_DENIES), 'v8.0.0')
      expect(choice.source).toBeUndefined()
      expect(choice.stop).toContain(`no clear answer for ${HUB},`)
    }
  })

  // Only the first release may count "denied" as not there, so only its run can make the repository.
  it('says how to go on when a later release is denied because the first was never published', () => {
    const both = choose(failed(GHCR_DENIES[1]?.[1] ?? ''), failed(HUB_DENIES), 'v8.0.0').stop ?? ''
    const steps = ['A denial can pass', 'If the "Docker image" run of v8.0.0 never started its step "Publish every tag", re-run that run, then this one', 'If it did, or if that is not possible, create the repository by hand and re-run this one', 'On GHCR,', 'On Docker Hub,', 'docs/RELEASING.md']
    expect(steps.filter(step => !both.includes(step))).toEqual([])

    const hub = choose(missing, failed(HUB_DENIES), 'v8.0.0').stop ?? ''
    expect(hub).toContain('On Docker Hub,')
    expect(hub).not.toContain('On GHCR,')
    // The other registry's trouble keeps its own advice.
    const mixed = choose(failed('ERROR: something new\n'), failed(HUB_DENIES), 'v8.0.0').stop ?? ''
    expect(mixed).toContain('must learn it')
    expect(mixed).toContain('On Docker Hub,')
  })

  it('takes no registry\'s answer for another\'s', () => {
    expect(choose(failed(HUB_DENIES), missing).source).toBeUndefined()
    for (const [, stderr] of GHCR_DENIES) expect(choose(missing, failed(stderr)).source).toBeUndefined()
  })

  it.each(unclear)('is none after %s, whatever the other registry says', (_name, lookup) => {
    for (const other of [missing, published(A)]) {
      for (const [choice, ref] of [[choose(lookup, other), GHCR], [choose(other, lookup), HUB]] as const) {
        expect(choice.source).toBeUndefined()
        expect(choice.stop).toContain(`no clear answer for ${ref},`)
        expect(choice.answers).toHaveLength(2)
      }
    }
  })

  it('says what to do when it stops', () => {
    const stopAfter = (name: string, other = missing): string | undefined => choose(unclear.find(([title]) => title === name)?.[1] ?? missing, other).stop
    const LATER = 'running this again later is enough'
    for (const limit of ['a rate limit', 'a rate limit on the token']) {
      expect(stopAfter(limit)).toContain(LATER)
      expect(stopAfter(limit)).not.toContain('new version')
    }
    for (const stop of [stopAfter('a server error'), stopAfter('a rate limit', failed('ERROR: something new\n'))]) {
      expect(stop).toContain(LATER)
      expect(stop).toContain('If the same answer comes back, scripts/docker-published.ts must learn it, and that takes a new version')
    }
    expect(choose(published(A), published(B)).stop).toContain('Release a new version instead')
  })

  it('shows the registry\'s own words when it stops', () => {
    expect(choose(missing, failed('WARNING: something else\nERROR: 503\nbusy\n')).answers[1]).toBe(`${HUB} gave no clear answer: WARNING: something else | ERROR: 503 | busy`)
    expect(choose(failed('', null), missing).answers[0]).toBe(`${GHCR} gave no clear answer: no output, exit status null`)
  })

  it('reads an answer that follows a warning', () => {
    const warned = failed(ref => `WARNING: something else\nERROR: ${ref}: not found\n`)
    expect(choose(warned, warned).source).toBe('new-build')
  })
})

// What the publish workflow runs: the script itself, in plain Node. Its `docker` is a stand-in.
describe('the command line', () => {
  const SCRIPT = fileURLToPath(new URL('../../../scripts/docker-published.ts', import.meta.url))
  let dir: string
  const git = (...args: string[]): string => execFileSync('git', ['-C', join(dir, 'repo'), ...args], { encoding: 'utf8', input: '' }).trim()
  const tag = (...names: string[]): void => {
    const object = git('hash-object', '-w', '--stdin')
    for (const name of names) git('update-ref', `refs/tags/${name}`, object)
  }
  let event: string
  beforeEach(() => {
    event = 'push'
    dir = mkdtempSync(join(tmpdir(), 'svgedit-docker-published-'))
    mkdirSync(join(dir, 'repo'))
    git('init', '--quiet')
    tag('v8.0.1', 'pre-cleanup')
  })
  afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

  const run = (docker: string, ...args: string[]) => {
    writeFileSync(join(dir, 'docker'), `#!/bin/sh\necho "$*" >> "${dir}/calls"\nfor ref; do :; done\n${docker}\n`)
    chmodSync(join(dir, 'docker'), 0o755)
    writeFileSync(join(dir, 'output'), 'before=1\n')
    const env = { ...process.env, GITHUB_EVENT_NAME: event, PATH: `${dir}${delimiter}${process.env['PATH'] ?? ''}` }
    const { status, stdout, stderr } = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', cwd: dir, env })
    return { status, stdout, stderr, output: readFileSync(join(dir, 'output'), 'utf8') }
  }
  const NOT_FOUND = 'echo "ERROR: $ref: not found" >&2; exit 1'

  it('looks up the version\'s own tag in both registries, never a channel\'s name', () => {
    expect(run(NOT_FOUND, 'v8.0.1', 'repo', 'output')).toEqual({
      status: 0,
      stdout: `${FIRST_RULE}\n${GHCR} is not there\n${HUB} is not there\nThis version is not published yet, so its tags get the new build.\n`,
      stderr: '',
      output: 'before=1\nsource=new-build\n'
    })
    const inspect = 'buildx imagetools inspect --format {{.Manifest.Digest}}'
    expect(readFileSync(join(dir, 'calls'), 'utf8')).toBe(`${inspect} ${GHCR}\n${inspect} ${HUB}\n`)
  })

  it('names the published image, by digest', () => {
    const result = run(`case $ref in ghcr.io/*) ${NOT_FOUND} ;; *) printf %s ${A} ;; esac`, 'v8.0.1', 'repo', 'output')
    expect(result).toMatchObject({ status: 0, stderr: '', output: `before=1\nsource=docker.io/${REPO}@${A}\n` })
    expect(result.stdout).toContain(`This version keeps its published image, docker.io/${REPO}@${A}. The new build is not used.\n`)
  })

  it('exits 1, shows every answer and names no image when one is not clear', () => {
    const result = run(`case $ref in ghcr.io/*) ${NOT_FOUND} ;; *) echo "ERROR: 503 Service Unavailable" >&2; exit 1 ;; esac`, 'v8.0.1', 'repo', 'output')
    expect(result).toMatchObject({
      status: 1,
      stdout: `${FIRST_RULE}\n${GHCR} is not there\n${HUB} gave no clear answer: ERROR: 503 Service Unavailable\n`,
      output: 'before=1\n'
    })
    expect(result.stderr).toContain(`docker-published: no clear answer for ${HUB},`)
  })

  it('decides about "denied" from the tags of the repository it is given', () => {
    const DENIED = `case $ref in ghcr.io/*) ${NOT_FOUND} ;; *) echo ${JSON.stringify(HUB_DENIES.trim())} >&2; exit 1 ;; esac`
    // A release tagged while the first one waits does not make that one a later release.
    tag('v8.0.2-beta.1', 'v8.1.0')
    expect(run(DENIED, 'v8.0.1', 'repo', 'output')).toMatchObject({ status: 0, output: 'before=1\nsource=new-build\n' })

    const later = run(DENIED, 'v8.1.0', 'repo', 'output')
    expect(later).toMatchObject({ status: 1, output: 'before=1\n' })
    expect(later.stdout).toContain('"Denied" stops this run: git has v8.0.1 from before this one\n')
    expect(later.stderr).toContain('If the "Docker image" run of v8.0.1 never started its step')
  })

  // The tag being published is always in the list. Without it, a later release could pass for the first.
  it.each([
    ['an empty list', []],
    ['an old list without it', ['v8.0.0', 'v8.0.2']]
  ])('stops on a tag push when git gives %s', (_name, others) => {
    git('update-ref', '-d', 'refs/tags/v8.0.1')
    tag(...others)
    const result = run(NOT_FOUND, 'v8.0.1', 'repo', 'output')
    expect(result).toMatchObject({ status: 1, stdout: '', output: 'before=1\n' })
    expect(result.stderr).toContain('git does not list v8.0.1 in repo')
    expect(existsSync(join(dir, 'calls'))).toBe(false)
  })

  // Its version comes from package.json, so before the first release there is no tag yet.
  it('goes on without any release tag in a dry run', () => {
    git('update-ref', '-d', 'refs/tags/v8.0.1')
    event = 'workflow_dispatch'
    const result = run(NOT_FOUND, 'v8.0.1', 'repo', 'output')
    expect(result).toMatchObject({ status: 0, output: 'before=1\nsource=new-build\n' })
    expect(result.stdout).toContain(FIRST_RULE)
  })

  it.each([
    [[], 'usage: '],
    [['v8.0.1'], 'usage: '],
    [['v8.0.1', 'repo'], 'usage: '],
    [['v8.0.1', 'no-such-repo', 'output'], 'no-such-repo'],
    [['latest', 'repo', 'output'], 'not a release tag']
  ])('exits 1 and looks up nothing for %j', (args, reason) => {
    const result = run(NOT_FOUND, ...args)
    expect(result).toMatchObject({ status: 1, stdout: '', output: 'before=1\n' })
    expect(result.stderr).toContain(reason)
    expect(existsSync(join(dir, 'calls'))).toBe(false)
  })
})
