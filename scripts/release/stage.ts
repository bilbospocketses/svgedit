// Lays out the folder that becomes the package, as the launcher expects it (launcher/src/spawn.rs).
//
//   node scripts/release/stage.ts [--target <rust target>] [--out <folder>]
//
// Needs `npm run build` and `npm run build:launcher -- --target <rust target>` first.
//
//   svgedit[.exe]           the launcher
//   seed/node/node[.exe]    Node
//   dist/server             the server, with package.json and node_modules
//   dist/editor             the files it serves
//
// The Docker image needs only the server's package.json and package-lock.json. This writes those
// two, and needs nothing built:
//
//   node scripts/release/stage.ts --manifests <folder>
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { parseArgs } from 'node:util'
import { ROOT, exeName, outFolders, platformOf, runAsScript, type Platform } from './product.ts'
import { seedNode } from './seed-node.ts'

/** What src/server imports. The editor's own packages are already bundled into dist/editor. */
export const SERVER_DEPENDENCIES: readonly string[] = ['sirv']

export const TARGETS: Record<Platform, string> = {
  win32: 'x86_64-pc-windows-msvc',
  linux: 'x86_64-unknown-linux-musl'
}

interface PackageJson {
  name: string
  version: string
  license?: string
  dependencies?: Record<string, string>
}
interface LockEntry {
  version?: string
  integrity?: string
  dependencies?: Record<string, string>
}
export interface Lock {
  name: string
  version: string
  lockfileVersion: number
  packages: Record<string, LockEntry>
}

function serverDependencies (all: Record<string, string> = {}, file: string): Record<string, string> {
  return Object.fromEntries(SERVER_DEPENDENCIES.map(name => {
    const range = all[name]
    if (range === undefined) throw new Error(`${file} has no ${name}`)
    return [name, range]
  }))
}

/** A package.json for the server alone. `type` makes Node read dist/server as ES modules. */
export function serverPackage (pkg: PackageJson): PackageJson & { type: string; private: boolean; dependencies: Record<string, string> } {
  const { name, version, license = 'GPL-3.0-only' } = pkg
  return { name, version, license, private: true, type: 'module', dependencies: serverDependencies(pkg.dependencies, 'package.json') }
}

/** The repo's lockfile cut down to the server's packages, so a package ships the versions CI tested. */
export function serverLock (lock: Lock): Lock & { requires: boolean } {
  const { name, version, lockfileVersion } = lock
  const kept: Record<string, LockEntry> = {}
  /** As Node resolves it: the nearest node_modules at or above the package that asks. */
  const find = (from: string, dependency: string): string => {
    for (let folder = from; ; folder = folder.slice(0, Math.max(folder.lastIndexOf('/node_modules/'), 0))) {
      const path = `${folder === '' ? '' : `${folder}/`}node_modules/${dependency}`
      if (path in lock.packages) return path
      if (folder === '') throw new Error(`package-lock.json has no ${dependency}`)
    }
  }
  const keep = (path: string): void => {
    const entry = lock.packages[path]
    if (entry === undefined || path in kept) return
    kept[path] = entry
    for (const dependency of Object.keys(entry.dependencies ?? {})) keep(find(path, dependency))
  }
  for (const dependency of SERVER_DEPENDENCIES) keep(find('', dependency))
  const dependencies = serverDependencies(lock.packages['']?.dependencies, 'package-lock.json')
  return { name, version, lockfileVersion, requires: true, packages: { '': { version, dependencies }, ...kept } }
}

/** Writes the package.json and package-lock.json from which `npm ci` installs the server's packages. */
export function writeManifests (root: string, folder: string): void {
  const read = <T>(file: string): T => JSON.parse(readFileSync(join(root, file), 'utf8')) as T
  const write = (file: string, value: unknown): void => { writeFileSync(join(folder, file), `${JSON.stringify(value, null, 2)}\n`) }
  mkdirSync(folder, { recursive: true })
  write('package.json', serverPackage(read<PackageJson>('package.json')))
  write('package-lock.json', serverLock(read<Lock>('package-lock.json')))
}

/** npm is a script on Windows, which Node starts only through cmd.exe. */
export function npmCommand (platform: Platform, args: string[]): [string, string[]] {
  return platform === 'win32' ? ['cmd.exe', ['/c', 'npm.cmd', ...args]] : ['npm', args]
}

export interface StageOptions {
  root: string
  stageDir: string
  platform: Platform
  target: string
  install: (stageDir: string) => void
  seed: (dest: string) => Promise<void>
}

/** The license texts and what they refer to. The Docker image ships them too. */
export const NOTICES: readonly string[] = ['LICENSE', 'LICENSE-MIT.txt', 'AUTHORS', 'THIRD-PARTY-NOTICES.md']

export async function stage ({ root, stageDir, platform, target, install, seed }: StageOptions): Promise<void> {
  const exe = exeName(platform)
  const launcher = join(root, 'launcher', 'target', target, 'release', exe)
  const needs: Array<[string, string]> = [
    [join(root, 'dist', 'server', 'index.js'), 'npm run build'],
    [join(root, 'dist', 'editor', 'index.html'), 'npm run build'],
    [launcher, `npm run build:launcher -- --target ${target}`]
  ]
  for (const [file, command] of needs) {
    if (!existsSync(file)) throw new Error(`${file} is missing. Run: ${command}`)
  }

  rmSync(stageDir, { recursive: true, force: true })
  mkdirSync(stageDir, { recursive: true })
  copyFileSync(launcher, join(stageDir, exe))
  chmodSync(join(stageDir, exe), 0o755)

  const editor = join(root, 'dist', 'editor')
  const browserTests = 'tests'
  cpSync(join(root, 'dist', 'server'), join(stageDir, 'dist', 'server'), { recursive: true })
  cpSync(editor, join(stageDir, 'dist', 'editor'), { recursive: true, filter: from => relative(editor, from) !== browserTests })
  for (const notice of NOTICES) copyFileSync(join(root, notice), join(stageDir, notice))

  writeManifests(root, stageDir)
  install(stageDir)
  await seed(join(stageDir, 'seed', 'node'))
}

await runAsScript(import.meta.url, 'stage', async () => {
  const platform = platformOf(process.platform)
  const { values } = parseArgs({
    options: { target: { type: 'string', default: TARGETS[platform] }, out: { type: 'string' }, manifests: { type: 'string' } }
  })
  if (values.manifests !== undefined) {
    writeManifests(ROOT, values.manifests)
    return
  }
  const { cache, stage: stageDir } = outFolders(values.out)
  mkdirSync(cache, { recursive: true })
  await stage({
    root: ROOT,
    stageDir,
    platform,
    target: values.target,
    install: cwd => {
      const [file, args] = npmCommand(platform, ['ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'])
      execFileSync(file, args, { cwd, stdio: 'inherit' })
    },
    seed: dest => seedNode({ platform, cacheDir: cache, dest })
  })
  console.log(`Staged ${stageDir}`)
})
