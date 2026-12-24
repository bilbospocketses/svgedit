// @vitest-environment node
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { IMAGES, dockerTags } from '../../../scripts/docker-tags.js'

const SCRIPT = fileURLToPath(new URL('../../../scripts/docker-tags.ts', import.meta.url))
const GHCR = 'ghcr.io/bilbospocketses/svgedit'
const HUB = 'docker.io/bilbospocketses/svgedit'

describe('dockerTags', () => {
  it('publishes to GHCR and Docker Hub', () => {
    expect(IMAGES).toEqual([GHCR, HUB])
  })

  it('gives a stable release its version, stable and latest on both registries', () => {
    expect(dockerTags('v8.0.1')).toEqual([
      `${GHCR}:8.0.1`, `${GHCR}:stable`, `${GHCR}:latest`,
      `${HUB}:8.0.1`, `${HUB}:stable`, `${HUB}:latest`
    ])
  })

  it.each(['v8.0.0-beta', 'v8.0.0-beta.1', 'v10.20.30-beta.12'])('never moves latest or stable for %s', tag => {
    const version = tag.slice(1)
    expect(dockerTags(tag)).toEqual([`${GHCR}:${version}`, `${GHCR}:beta`, `${HUB}:${version}`, `${HUB}:beta`])
  })

  it('accepts a version without its "v"', () => {
    expect(dockerTags('8.0.1')).toEqual(dockerTags('v8.0.1'))
  })

  it.each([
    '', 'v', 'latest', 'v8', 'v8.0', 'vv8.0.1', 'v8.0.1 ', 'v8.0.1\n', 'v8.0.1,evil', 'v8.0.1+build',
    'v8.0.0-rc.1', 'v8.0.0-betamax', 'v8.0.0-beta.x', 'v8.0.0-alpha-beta.1'
  ])('refuses %j', tag => {
    expect(() => dockerTags(tag)).toThrow('not a release tag')
  })
})

// What the publish workflow runs: the script itself, in plain Node.
describe('the command line', () => {
  let dir: string
  let link: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'svgedit-docker-tags-'))
    link = join(dir, 'link')
    symlinkSync(dirname(SCRIPT), link, 'junction')
  })
  afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

  const run = (script: string, ...args: string[]) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', cwd: dir })
    return { status, stdout, stderr }
  }

  describe.each([
    ['its own path', () => SCRIPT],
    ['a symlinked path', () => join(link, 'docker-tags.ts')]
  ])('through %s', (_name, script) => {
    it('prints one line for GITHUB_OUTPUT', () => {
      expect(run(script(), 'v8.0.0-beta.1')).toEqual({
        status: 0,
        stdout: `tags=${GHCR}:8.0.0-beta.1 ${GHCR}:beta ${HUB}:8.0.0-beta.1 ${HUB}:beta\n`,
        stderr: ''
      })
    })

    it.each([[[]], [['v8.0.0-rc.1']]])('exits 1, says why and prints no tags for %j', args => {
      const result = run(script(), ...args)
      expect(result).toMatchObject({ status: 1, stdout: '' })
      expect(result.stderr).toContain('not a release tag')
    })
  })

  it('only loads when another program imports it, whatever that program\'s arguments are', () => {
    const load = `await import(${JSON.stringify(pathToFileURL(SCRIPT).href)})`
    expect(run('--input-type=module', '-e', load, 'no-such-file')).toEqual({ status: 0, stdout: '', stderr: '' })
  })
})
