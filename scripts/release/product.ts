// The names every release script shares: the product, its channels, its files and its folders.
import { realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { mismatches } from '../version.ts'

export const ROOT = resolve(fileURLToPath(import.meta.url), '..', '..', '..')

export const PRODUCT = {
  /** Velopack's id. It names the packages and the folder under Program Files, so it never changes. */
  id: 'SvgEdit',
  title: 'SVG Edit',
  authors: 'svgedit contributors'
} as const

export type Platform = 'win32' | 'linux'

export function platformOf (name: string): Platform {
  if (name !== 'win32' && name !== 'linux') throw new Error(`no package for ${name}`)
  return name
}

export function exeName (platform: Platform): string {
  return platform === 'win32' ? 'svgedit.exe' : 'svgedit'
}

/** The channel a version ships on. Any other shape is refused, so none can reach stable by mistake. */
export function channelOf (version: string): 'beta' | 'stable' {
  if (/^\d+\.\d+\.\d+$/.test(version)) return 'stable'
  if (/^\d+\.\d+\.\d+-beta\.\d+$/.test(version)) return 'beta'
  throw new Error(`"${version}" is neither X.Y.Z nor X.Y.Z-beta.N`)
}

/** Velopack's channel name. One update feed cannot hold two systems' packages, so Linux has its own. */
export function feedChannel (platform: Platform, version: string): string {
  const channel = channelOf(version)
  return platform === 'linux' ? `linux-${channel}` : channel
}

/** The files one system's build adds to a release, as `vpk pack` names them. */
export function packageFiles (platform: Platform, version: string): string[] {
  const channel = feedChannel(platform, version)
  const { id } = PRODUCT
  const installers = platform === 'win32' ? [`${id}-${channel}.msi`, `${id}-${channel}-Portable.zip`] : [`${id}-${channel}.AppImage`]
  return [...installers, `${id}-${version}-${channel}-full.nupkg`, `releases.${channel}.json`]
}

/** Where a build writes. `out` is git-ignored; every script takes `--out` to use another folder. */
export function outFolders (out: string = join(ROOT, 'out')): { cache: string; stage: string; packages: string; assets: string } {
  const at = (name: string): string => join(resolve(out), name)
  return { cache: at('cache'), stage: at('stage'), packages: at('packages'), assets: at('assets') }
}

/** The app's version, when every file that holds it agrees. */
export function appVersion (root: string = ROOT): string {
  const { expected, problems } = mismatches(root)
  if (problems.length > 0) throw new Error(`the version differs between files:\n  ${problems.join('\n  ')}`)
  return expected
}

/** Whether Node was started with the file at `url`, and not with a program that imports it. */
function isMain (url: string): boolean {
  try {
    // Node resolves symlinks in `url`, so the path it was started with needs the same.
    return realpathSync(process.argv[1] ?? '') === fileURLToPath(url)
  } catch {
    return false // Not a file: an argument of the program that imports this one.
  }
}

/** Runs `main` when `url` is the file Node was started with, and reports an error in one line. */
export async function runAsScript (url: string, name: string, main: () => void | Promise<void>): Promise<void> {
  if (!isMain(url)) return
  try {
    await main()
  } catch (error) {
    console.error(`${name}: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
