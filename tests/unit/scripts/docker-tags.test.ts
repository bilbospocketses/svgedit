// @vitest-environment node
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { IMAGES, dockerTags, earlierRelease, versionTags } from '../../../scripts/docker-tags.js'

const SCRIPT = fileURLToPath(new URL('../../../scripts/docker-tags.ts', import.meta.url))
const GHCR = 'ghcr.io/bilbospocketses/svgedit'
const HUB = 'docker.io/bilbospocketses/svgedit'

describe('dockerTags', () => {
  it('publishes to GHCR and Docker Hub', () => {
    expect(IMAGES).toEqual([GHCR, HUB])
  })

  it('gives a stable release its version, stable and latest on both registries', () => {
    expect(dockerTags('v8.0.1', [])).toEqual({
      tags: [
        `${GHCR}:8.0.1`, `${GHCR}:stable`, `${GHCR}:latest`,
        `${HUB}:8.0.1`, `${HUB}:stable`, `${HUB}:latest`
      ],
      left: ''
    })
  })

  it.each(['v8.0.0-beta', 'v8.0.0-beta.1', 'v10.20.30-beta.12'])('never moves latest or stable for %s', tag => {
    const version = tag.slice(1)
    expect(dockerTags(tag, [])).toEqual({ tags: [`${GHCR}:${version}`, `${GHCR}:beta`, `${HUB}:${version}`, `${HUB}:beta`], left: '' })
  })

  it('accepts a version without its "v"', () => {
    expect(dockerTags('8.0.1', [])).toEqual(dockerTags('v8.0.1', []))
  })

  it.each([
    '', 'v', 'latest', 'v8', 'v8.0', 'vv8.0.1', 'v8.0.1 ', 'v8.0.1\n', 'v8.0.1,evil', 'v8.0.1+build',
    'v8.0.0-rc.1', 'v8.0.0-betamax', 'v8.0.0-beta.x', 'v8.0.0-alpha-beta.1', 'v08.0.1', 'v8.0.0-beta.01'
  ])('refuses %j', tag => {
    expect(() => dockerTags(tag, [])).toThrow('not a release tag')
    expect(() => versionTags(tag)).toThrow('not a release tag')
  })

  it.each(['v8.0.1', '8.0.1', 'v8.0.0-beta.2'])('knows the version\'s own tag of %s from its channel\'s names', tag => {
    const version = tag.replace('v', '')
    expect(versionTags(tag)).toEqual([`${GHCR}:${version}`, `${HUB}:${version}`])
  })
})

describe('publishing beside other releases', () => {
  const names = (tag: string, gitTags: string[]): string[] =>
    dockerTags(tag, gitTags).tags.filter(ref => ref.startsWith(`${GHCR}:`)).map(ref => ref.slice(GHCR.length + 1))

  it.each([
    ['nothing, as the first release', 'v8.0.1', []],
    ['its own tag', 'v8.0.1', ['v8.0.1']],
    ['older stable releases', 'v8.0.10', ['v7.4.1', 'v8.0.2', 'v8.0.9', 'v8.0.10']],
    ['a newer beta', 'v8.0.1', ['v8.0.1', 'v8.1.0-beta.1', 'v9.0.0-beta.2']],
    ['newer tags that are no release', 'v8.0.1', ['v8.0.1', 'v9', 'v9.0.0-rc.1', 'v09.0.0', 'v9.0.0+build', '9.0.0', 'x/v9.0.0', 'post-cleanup', '']]
  ])('moves stable and latest beside %s', (_name, tag, gitTags) => {
    expect(names(tag, gitTags)).toEqual([tag.slice(1), 'stable', 'latest'])
    expect(dockerTags(tag, gitTags).left).toBe('')
  })

  it.each([
    ['its own tag', 'v8.0.0-beta.2', ['v8.0.0-beta.2']],
    ['older betas', 'v8.0.0-beta.10', ['v7.9.9-beta.11', 'v8.0.0-beta.2', 'v8.0.0-beta.9', 'v8.0.0-beta.10']],
    ['a newer stable release', 'v8.0.0-beta.2', ['v8.0.0-beta.2', 'v8.0.0', 'v8.0.1']]
  ])('moves beta beside %s', (_name, tag, gitTags) => {
    expect(names(tag, gitTags)).toEqual([tag.slice(1), 'beta'])
    expect(dockerTags(tag, gitTags).left).toBe('')
  })

  it.each([
    ['v8.0.1', ['v8.0.1', 'v8.0.2'], 'stable, latest (v8.0.2 is newer)'],
    ['v8.0.2', ['v8.0.9', 'v8.0.10', 'v8.0.2', 'v8.0.3', 'v9.0.0-beta.1'], 'stable, latest (v8.0.10 is newer)'],
    ['v8.0.0-beta.2', ['v8.0.0-beta.2', 'v8.0.0-beta.10', 'v8.0.0-beta.9', 'v8.0.0'], 'beta (v8.0.0-beta.10 is newer)']
  ])('gives %s only its own name beside %j', (tag, gitTags, left) => {
    const version = tag.slice(1)
    expect(dockerTags(tag, gitTags)).toEqual({ tags: [`${GHCR}:${version}`, `${HUB}:${version}`], left })
  })
})

describe('the first release', () => {
  it.each([
    ['nothing', 'v8.0.0-beta.1', []],
    ['its own tag', 'v8.0.0-beta.1', ['v8.0.0-beta.1']],
    ['releases tagged while it waits', 'v8.0.0-beta.2', ['v8.0.0-beta.10', 'v8.0.0', 'v8.0.0-beta.2', 'v9.0.0-beta.1']],
    ['tags that are no release', 'v8.0.0', ['pre-cleanup', 'v7', 'v7.0.0-rc.1', '7.4.1', 'x/v7.4.1', '']]
  ])('has none before it beside %s', (_name, tag, gitTags) => {
    expect(earlierRelease(tag, gitTags)).toBeUndefined()
  })

  it.each([
    ['v8.0.0-beta.10', ['v8.0.0-beta.10', 'v8.0.0-beta.9', 'v8.0.0-beta.2'], 'v8.0.0-beta.2'],
    ['v8.0.1', ['v8.0.1', 'v8.0.0', 'v8.0.0-beta.1'], 'v8.0.0-beta.1'],
    ['v8.1.0-beta.1', ['v9.0.0', 'v8.0.10', 'v8.0.9'], 'v8.0.9']
  ])('is named for a later one, whatever its channel: %s beside %j', (tag, gitTags, first) => {
    expect(earlierRelease(tag, gitTags)).toBe(first)
  })
})

// What the publish workflow runs: the script itself, in plain Node.
describe('the command line', () => {
  let dir: string
  let link: string
  let event: string
  beforeEach(() => {
    event = 'workflow_dispatch'
    dir = mkdtempSync(join(tmpdir(), 'svgedit-docker-tags-'))
    link = join(dir, 'link')
    symlinkSync(dirname(SCRIPT), link, 'junction')
    mkdirSync(join(dir, 'repo'))
    git('init', '--quiet')
    const object = git('hash-object', '-w', '--stdin')
    for (const tag of ['v8.0.0-beta.2', 'v8.0.0-beta.10', 'v8.0.0', 'pre-cleanup']) git('update-ref', `refs/tags/${tag}`, object)
  })
  afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

  const git = (...args: string[]): string => execFileSync('git', ['-C', join(dir, 'repo'), ...args], { encoding: 'utf8', input: '' }).trim()
  const run = (script: string, ...args: string[]) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', cwd: dir, env: { ...process.env, GITHUB_EVENT_NAME: event } })
    return { status, stdout, stderr }
  }

  describe.each([
    ['its own path', () => SCRIPT],
    ['a symlinked path', () => join(link, 'docker-tags.ts')]
  ])('through %s', (_name, script) => {
    it('prints the lines for GITHUB_OUTPUT, from the tags of the repository it is given', () => {
      expect(run(script(), 'v8.0.0-beta.11', 'repo')).toEqual({
        status: 0,
        stdout: `tags=${GHCR}:8.0.0-beta.11 ${GHCR}:beta ${HUB}:8.0.0-beta.11 ${HUB}:beta\nleft=\n`,
        stderr: ''
      })
      expect(run(script(), 'v8.0.0-beta.2', 'repo')).toEqual({
        status: 0,
        stdout: `tags=${GHCR}:8.0.0-beta.2 ${HUB}:8.0.0-beta.2\nleft=beta (v8.0.0-beta.10 is newer)\n`,
        stderr: ''
      })
    })

    // Without the list of tags, an older release would look like the newest.
    it.each([
      [[], 'usage: '],
      [['v8.0.1'], 'usage: '],
      [['v8.0.1', 'no-such-repo'], 'no-such-repo'],
      [['', 'repo'], 'not a release tag'],
      [['v8.0.0-rc.1', 'repo'], 'not a release tag']
    ])('exits 1, says why and prints no tags for %j', (args, reason) => {
      const result = run(script(), ...args)
      expect(result).toMatchObject({ status: 1, stdout: '' })
      expect(result.stderr).toContain(reason)
    })
  })

  // With a list that is empty or old, publishing v8.0.1 again after v8.0.2 would move latest back.
  it.each([
    ['an empty list', 'v8.0.0', ['v8.0.0-beta.2', 'v8.0.0-beta.10', 'v8.0.0']],
    ['an old list without it', 'v8.0.1', []]
  ])('stops on a tag push when git gives %s, and goes on in a dry run', (_name, tag, gone) => {
    for (const name of gone) git('update-ref', '-d', `refs/tags/${name}`)
    event = 'push'
    const result = run(SCRIPT, tag, 'repo')
    expect(result).toMatchObject({ status: 1, stdout: '' })
    expect(result.stderr).toContain(`git does not list ${tag} in repo`)

    event = 'workflow_dispatch'
    expect(run(SCRIPT, tag, 'repo')).toMatchObject({ status: 0, stderr: '' })
  })

  it('goes on on a tag push when git lists the tag', () => {
    event = 'push'
    expect(run(SCRIPT, 'v8.0.0-beta.2', 'repo')).toEqual({
      status: 0,
      stdout: `tags=${GHCR}:8.0.0-beta.2 ${HUB}:8.0.0-beta.2\nleft=beta (v8.0.0-beta.10 is newer)\n`,
      stderr: ''
    })
  })

  it('only loads when another program imports it, whatever that program\'s arguments are', () => {
    const load = `await import(${JSON.stringify(pathToFileURL(SCRIPT).href)})`
    expect(run('--input-type=module', '-e', load, 'no-such-file')).toEqual({ status: 0, stdout: '', stderr: '' })
  })
})
