// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { NODE_ARCHIVES, NODE_VERSION, seedNode, systemTar } from '../../../../scripts/release/seed-node.js'
import { SERVER_DEPENDENCIES, npmCommand, serverLock, serverPackage, stage, type Lock } from '../../../../scripts/release/stage.js'

const REPO = fileURLToPath(new URL('../../../../', import.meta.url))
const json = <T>(...path: string[]): T => JSON.parse(readFileSync(join(...path), 'utf8')) as T

let dir: string
const put = (file: string, text = 'x'): void => {
  mkdirSync(dirname(join(dir, file)), { recursive: true })
  writeFileSync(join(dir, file), text)
}
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'svgedit-stage-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

describe('the server\'s packages', () => {
  it('lists every package the server imports, and no other', () => {
    const files = readdirSync(join(REPO, 'src/server'), { encoding: 'utf8', recursive: true }).filter(file => file.endsWith('.ts'))
    const imports = files.flatMap(file =>
      [...readFileSync(join(REPO, 'src/server', file), 'utf8').matchAll(/(?:from|import\()\s*'([^'.][^']*)'/g)].map(match => match[1] ?? ''))
    expect(new Set(imports.filter(name => !name.startsWith('node:')))).toEqual(new Set(SERVER_DEPENDENCIES))
  })

  it('takes only those from package.json, and keeps the server an ES module', () => {
    const pkg = serverPackage(json(REPO, 'package.json'))
    expect(pkg.type).toBe('module')
    expect(pkg.version).toBe(json<{ version: string }>(REPO, 'package.json').version)
    expect(Object.keys(pkg.dependencies)).toEqual([...SERVER_DEPENDENCIES])
  })

  it('takes the same locked versions as the repo, with their hashes', () => {
    const lock = json<Lock>(REPO, 'package-lock.json')
    const { packages } = serverLock(lock)
    expect(Object.keys(packages).sort()).toEqual(
      ['', 'node_modules/@polka/url', 'node_modules/mrmime', 'node_modules/sirv', 'node_modules/totalist'])
    for (const [path, entry] of Object.entries(packages)) {
      if (path === '') continue
      expect(entry).toEqual(lock.packages[path])
      expect(entry.integrity).toMatch(/^sha512-/)
    }
  })

  it('finds a nested package before a top-level one of the same name', () => {
    const lock: Lock = {
      name: 'app',
      version: '1.0.0',
      lockfileVersion: 3,
      packages: {
        '': { version: '1.0.0', dependencies: { sirv: '^3.0.0' } },
        'node_modules/sirv': { version: '3.0.0', dependencies: { inner: '1' } },
        'node_modules/inner': { version: '9.0.0' },
        'node_modules/sirv/node_modules/inner': { version: '1.0.0', dependencies: { inner: '9', sirv: '3' } }
      }
    }
    expect(Object.keys(serverLock(lock).packages)).toEqual(['', 'node_modules/sirv', 'node_modules/sirv/node_modules/inner'])
  })

  it('fails when the lockfile lacks a package', () => {
    const lock: Lock = { name: 'app', version: '1.0.0', lockfileVersion: 3, packages: { '': { version: '1.0.0', dependencies: { sirv: '3' } } } }
    expect(() => serverLock(lock)).toThrow('package-lock.json has no sirv')
  })

  it('runs npm through cmd.exe on Windows, where npm is a script', () => {
    expect(npmCommand('win32', ['ci'])).toEqual(['cmd.exe', ['/c', 'npm.cmd', 'ci']])
    expect(npmCommand('linux', ['ci'])).toEqual(['npm', ['ci']])
  })
})

describe('stage', () => {
  const root = (file = ''): string => join(dir, 'repo', file)
  const out = (file = ''): string => join(dir, 'out', 'stage', file)
  const target = 'x86_64-unknown-linux-musl'
  const run = async (platform: 'linux' | 'win32' = 'linux', triple = target): Promise<string[]> => {
    const done: string[] = []
    await stage({
      root: root(),
      stageDir: out(),
      platform,
      target: triple,
      install: at => { done.push(`install ${at}`) },
      seed: at => { done.push(`seed ${at}`); return Promise.resolve() }
    })
    return done
  }
  beforeEach(() => {
    for (const file of ['package.json', 'package-lock.json']) put(`repo/${file}`, readFileSync(join(REPO, file), 'utf8'))
    for (const file of ['LICENSE', 'LICENSE-MIT.txt', 'AUTHORS', 'THIRD-PARTY-NOTICES.md', 'dist/server/index.js', 'dist/editor/index.html',
      'dist/editor/images/logo.svg', 'dist/editor/dist/embed/index.js', 'dist/editor/tests/vendor/harness.js', 'dist/embed/index.js',
      `launcher/target/${target}/release/svgedit`, 'launcher/target/x86_64-pc-windows-msvc/release/svgedit.exe']) put(`repo/${file}`, file)
  })

  it('lays the files out where the launcher looks for them', async () => {
    const done = await run()
    expect(readFileSync(out('svgedit'), 'utf8')).toContain(target)
    expect(existsSync(out('dist/server/index.js'))).toBe(true)
    expect(existsSync(out('dist/editor/images/logo.svg'))).toBe(true)
    for (const notice of ['LICENSE', 'LICENSE-MIT.txt', 'AUTHORS', 'THIRD-PARTY-NOTICES.md']) expect(existsSync(out(notice))).toBe(true)
    expect(json<{ dependencies: object }>(out('package.json')).dependencies).toEqual({ sirv: expect.any(String) as string })
    expect(done).toEqual([`install ${out()}`, `seed ${out(join('seed', 'node'))}`])
  })

  it('ships the embed client, but not the browser test files', async () => {
    await run()
    expect(existsSync(out('dist/editor/dist/embed/index.js'))).toBe(true)
    expect(existsSync(out('dist/editor/tests'))).toBe(false)
  })

  it('names the Windows launcher svgedit.exe', async () => {
    await run('win32', 'x86_64-pc-windows-msvc')
    expect(existsSync(out('svgedit.exe'))).toBe(true)
    expect(existsSync(out('svgedit'))).toBe(false)
  })

  it('starts clean, so nothing from an earlier run is shipped', async () => {
    put('out/stage/old.txt')
    await run()
    expect(existsSync(out('old.txt'))).toBe(false)
  })

  it.each([
    ['dist/server/index.js', 'npm run build'],
    ['dist/editor/index.html', 'npm run build'],
    [`launcher/target/${target}/release/svgedit`, 'npm run build:launcher']
  ])('without %s, says to run "%s" and leaves the old stage alone', async (file, command) => {
    put('out/stage/old.txt')
    rmSync(root(file))
    await expect(run()).rejects.toThrow(command)
    expect(existsSync(out('old.txt'))).toBe(true)
  })
})

describe('seed Node', () => {
  it('pins one Node 24 version, by hash, for both systems', () => {
    expect(NODE_VERSION).toMatch(/^v24\.\d+\.\d+$/)
    for (const archive of Object.values(NODE_ARCHIVES)) {
      expect(archive.url).toContain(`/${NODE_VERSION}/node-${NODE_VERSION}-`)
      expect(archive.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(archive.folder).toContain(NODE_VERSION)
    }
  })

  it('uses the system tar by its full path, never one from PATH', () => {
    expect(systemTar('win32', () => true)).toBe('C:\\Windows\\System32\\tar.exe')
    expect(systemTar('linux', () => true)).toBe('/usr/bin/tar')
    expect(systemTar('linux', path => path === '/bin/tar')).toBe('/bin/tar')
    expect(() => systemTar('linux', () => false)).toThrow('no tar at /usr/bin/tar or /bin/tar')
  })

  /** A small archive with the layout of the real Linux one, already in the cache. */
  const fakeArchive = (reported: string): { url: string; sha256: string; folder: string; binary: string } => {
    put('node-x/bin/node', `#!/bin/sh\necho ${reported}\n`)
    put('node-x/LICENSE', 'the license')
    put('node-x/README.md')
    execFileSync('chmod', ['755', join(dir, 'node-x/bin/node')])
    mkdirSync(join(dir, 'cache'))
    const file = join(dir, 'cache/node-x.tar.xz')
    execFileSync(systemTar('linux'), ['-cJf', file, '-C', dir, 'node-x'])
    const sha256 = createHash('sha256').update(readFileSync(file)).digest('hex')
    return { url: 'http://unused.test/node-x.tar.xz', sha256, folder: 'node-x', binary: 'bin/node' }
  }

  it('puts the binary and its license, and nothing else, in the seed folder', async () => {
    const dest = join(dir, 'stage/seed/node')
    await seedNode({ platform: 'linux', cacheDir: join(dir, 'cache'), dest, archive: fakeArchive(NODE_VERSION) })
    expect(readdirSync(dest).sort()).toEqual(['LICENSE', 'node'])
    expect(execFileSync(join(dest, 'node'), ['--version'], { encoding: 'utf8' }).trim()).toBe(NODE_VERSION)
    expect(readdirSync(join(dir, 'cache'))).toEqual(['node-x.tar.xz'])
  })

  it('fails when the binary reports another version', async () => {
    const archive = fakeArchive('v1.2.3')
    await expect(seedNode({ platform: 'linux', cacheDir: join(dir, 'cache'), dest: join(dir, 'seed'), archive }))
      .rejects.toThrow(`the seed Node reports v1.2.3, expected ${NODE_VERSION}`)
  })
})
