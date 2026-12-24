// @vitest-environment node
// What can be checked about the image without Docker. docker-smoke.sh checks the rest.
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { matchesGlob } from 'node:path'
import { describe, expect, it } from 'vitest'

const read = (file: string): string => readFileSync(new URL(`../../../${file}`, import.meta.url), 'utf8')
const linesOf = (text: string): string[] => text.split('\n').filter(line => line.trim() !== '' && !line.startsWith('#'))

/** The Dockerfile's instructions, one per line. */
const instructions = linesOf(linesOf(read('Dockerfile')).join('\n').replace(/\\\n\s*/g, ''))
const only = (keyword: string): string[] => instructions.filter(line => line.startsWith(`${keyword} `))

// Dependabot does not follow an ARG in a FROM line. The docker-keeps check in CI does, and it
// compares digests only, so neither notices a variable or a tag that no longer fits its digest.
it('names the declared base image on every FROM line', () => {
  const { images } = JSON.parse(read('docker-images.json')) as { images: Array<{ ref: string }> }
  const declared = images.map(image => image.ref).filter(ref => ref.startsWith('node:'))
  expect(declared).toEqual([expect.stringMatching(/^node:[\w.-]+@sha256:[0-9a-f]{64}$/)])
  const bases = only('FROM').map(line => line.split(/\s+/).slice(1).find(word => !word.startsWith('--')))
  expect(bases).toEqual([declared[0], declared[0]])
})

it('keeps apt-get from asking questions, during the build only', () => {
  const apt = only('RUN').filter(line => line.includes('apt-get'))
  expect(apt).toEqual([expect.stringMatching(/^RUN export DEBIAN_FRONTEND=noninteractive && apt-get /)])
  expect([...only('ENV'), ...only('ARG')].join('\n')).not.toContain('DEBIAN_FRONTEND')
})

describe('the health check', () => {
  const [, command = ''] = /^HEALTHCHECK .*?CMD (\[.*\])$/.exec(only('HEALTHCHECK')[0] ?? '') ?? []
  const [, ...args] = JSON.parse(command) as [string, string, string]
  // The program itself, with a fetch that prints the address and answers as told
  const probe = (answer: string, port?: string) => {
    const [flag, program] = args
    const { status, stdout } = spawnSync(process.execPath, [flag, `globalThis.fetch = async url => { console.log(url); ${answer} };${program}`], {
      encoding: 'utf8',
      env: { ...process.env, SVGEDIT_WEB_PORT: port }
    })
    return { status, url: stdout.trim() }
  }

  it.each([
    ['unset', undefined, 8100],
    ['empty', '', 8100],
    ['set', '9000', 9000]
  ])('asks the port the server uses when SVGEDIT_WEB_PORT is %s', (_name, port, expected) => {
    expect(probe('return { ok: true }', port)).toEqual({ status: 0, url: `http://127.0.0.1:${expected}/healthz` })
  })

  it.each(['return { ok: false }', 'throw new Error("refused")'])('fails on "%s"', answer => {
    expect(probe(answer, '8100').status).toBe(1)
  })
})

describe('.dockerignore', () => {
  /** Docker's rule: the last pattern that matches the path, or a folder it is in, decides. */
  const ignored = (path: string): boolean => {
    const parts = path.split('/')
    const paths = parts.map((_part, i) => parts.slice(0, i + 1).join('/'))
    const last = linesOf(read('.dockerignore')).findLast(line => paths.some(entry => matchesGlob(entry, line.replace(/^!/, ''))))
    return last !== undefined && !last.startsWith('!')
  }

  it.each(['.env', '.env.local', 'server.pem', 'tls.key', 'src/server/.env', 'packages/svgcanvas/.env.production', 'src/server/tls.key'])('leaves %s out', path => {
    expect(ignored(path)).toBe(true)
  })

  it.each([
    'package.json', 'package-lock.json', 'packages/svgcanvas/package.json', 'src/server/index.ts', 'scripts/copy-static.ts',
    'tests/e2e/fixtures/embed-host.html', 'LICENSE', 'LICENSE-MIT.txt', 'THIRD-PARTY-NOTICES.md'
  ])('sends %s', path => {
    expect(ignored(path)).toBe(false)
  })
})
