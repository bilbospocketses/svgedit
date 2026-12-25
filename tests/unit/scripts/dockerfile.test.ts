// @vitest-environment node
// What can be checked about the image without Docker. docker-smoke.sh checks the rest.
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, matchesGlob } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { NOTICES } from '../../../scripts/release/stage.js'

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

const last = instructions.findLastIndex(line => line.startsWith('FROM '))
const runtime = instructions.slice(last)

// LICENSE-MIT.txt names its copyright holders by pointing to AUTHORS.
it('ships the same license texts as the desktop packages, and what they refer to', () => {
  expect(runtime).toContain(`COPY ${NOTICES.join(' ')} ./`)
})

describe('the packages in the runtime image', () => {
  const [, script = '', folder = ''] = /\bnode (\S+) --manifests (\S+)/.exec(instructions.slice(0, last).join('\n')) ?? []

  it('are installed from the manifests the build stage writes, never from the repo\'s own', () => {
    expect(folder).toMatch(/^\//)
    const copies = (lines: string[]): string[] => lines.filter(line => line.startsWith('COPY '))
    const install = runtime.findIndex(line => line.startsWith('RUN npm ci '))
    expect(copies(runtime.slice(0, install))).toEqual([`COPY --from=build ${folder} ./`])
    expect(copies(runtime).join('\n')).not.toMatch(/package(-lock)?\.json|COPY \. /)
  })

  // Runs the build stage's own command, into another folder.
  it('are sirv and what sirv needs, as the repo locks them, and nothing else', () => {
    const out = mkdtempSync(join(tmpdir(), 'svgedit-manifests-'))
    try {
      const file = fileURLToPath(new URL(`../../../${script}`, import.meta.url))
      const { status, stderr } = spawnSync(process.execPath, [file, '--manifests', out], { encoding: 'utf8', cwd: out })
      expect({ status, stderr }).toEqual({ status: 0, stderr: '' })
      expect(readdirSync(out).sort()).toEqual(['package-lock.json', 'package.json'])

      interface Manifest { version: string; dependencies: object; packages: Record<string, unknown> }
      const parse = (text: string): Manifest => JSON.parse(text) as Manifest
      const written = (name: string): Manifest => parse(readFileSync(join(out, name), 'utf8'))
      const pkg = written('package.json')
      expect(pkg).toMatchObject({ version: parse(read('package.json')).version, type: 'module' })
      expect(Object.keys(pkg.dependencies)).toEqual(['sirv'])

      const locked = parse(read('package-lock.json')).packages
      const paths = ['@polka/url', 'mrmime', 'sirv', 'totalist'].map(name => `node_modules/${name}`)
      expect(written('package-lock.json').packages).toEqual({
        '': { version: pkg.version, dependencies: pkg.dependencies },
        ...Object.fromEntries(paths.map(path => [path, locked[path]]))
      })
    } finally {
      rmSync(out, { recursive: true, force: true })
    }
  })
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

/** Docker's rule: the last pattern that matches the path, or a folder it is in, decides. */
const ignored = (path: string): boolean => {
  const parts = path.split('/')
  const paths = parts.map((_part, i) => parts.slice(0, i + 1).join('/'))
  const last = linesOf(read('.dockerignore')).findLast(line => paths.some(entry => matchesGlob(entry, line.replace(/^!/, ''))))
  return last !== undefined && !last.startsWith('!')
}

describe('the pull requests that build the image', () => {
  const [, paths = ''] = /^ {2}pull_request:\n {4}paths:\n((?: {6}- .*\n)+)/m.exec(read('.github/workflows/docker-publish.yml')) ?? []
  const patterns = paths.trimEnd().split('\n').map(line => line.replace(/^ *- /, ''))
  const starts = (path: string): boolean => patterns.some(pattern => matchesGlob(path, pattern))

  it('are those that change a file the Dockerfile names', () => {
    const sources = only('COPY').filter(line => !line.includes('--from=')).flatMap(line => line.split(/\s+/).slice(1, -1))
    expect(sources).toContain('packages/svgcanvas/package.json')
    expect(['Dockerfile', '.dockerignore', ...sources].filter(file => file !== '.' && !starts(file))).toEqual([])
  })

  // `COPY . .` sends the rest. A new file must be added to the paths, or here when no build step reads it.
  it('are those that change a file the build reads', () => {
    const root = fileURLToPath(new URL('../../../', import.meta.url))
    const files = execFileSync('git', ['-C', root, 'ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(file => file !== '')
    expect(files.filter(file => !ignored(file) && !starts(file))).toEqual([
      '.editorconfig', '.gitattributes', '.gitignore', '.markdownlint-cli2.jsonc', '.markdownlint.jsonc', '.npmignore',
      'eslint.config.js', 'playwright.config.mjs'
    ])
  })
})

describe('.dockerignore', () => {
  it.each(['.env', '.env.local', 'server.pem', 'tls.key', 'src/server/.env', 'packages/svgcanvas/.env.production', 'src/server/tls.key'])('leaves %s out', path => {
    expect(ignored(path)).toBe(true)
  })

  // The release scripts' downloads and packages, after a build by hand
  it.each(['out/cache/node.tar.xz', 'out/packages/SvgEdit-stable.msi'])('leaves %s out', path => {
    expect(ignored(path)).toBe(true)
  })

  it.each([
    'package.json', 'package-lock.json', 'packages/svgcanvas/package.json', 'src/server/index.ts', 'scripts/copy-static.ts',
    'scripts/version.ts', 'scripts/release/stage.ts', 'scripts/release/product.ts', 'scripts/release/seed-node.ts', 'scripts/release/download.ts',
    'tests/e2e/fixtures/embed-host.html', 'LICENSE', 'LICENSE-MIT.txt', 'AUTHORS', 'THIRD-PARTY-NOTICES.md'
  ])('sends %s', path => {
    expect(ignored(path)).toBe(false)
  })
})
