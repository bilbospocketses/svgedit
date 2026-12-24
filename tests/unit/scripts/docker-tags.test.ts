// @vitest-environment node
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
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

describe('the command', () => {
  const run = (...args: string[]) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' })

  it('prints one line for GITHUB_OUTPUT', () => {
    const result = run('v8.0.0-beta.1')
    expect(result.stdout).toBe(`tags=${dockerTags('v8.0.0-beta.1').join(' ')}\n`)
    expect(result.status).toBe(0)
  })

  it.each([[[]], [['v8.0.0-rc.1']]])('fails and prints no tags for %j', args => {
    const result = run(...args)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('not a release tag')
    expect(result.status).toBe(1)
  })
})
