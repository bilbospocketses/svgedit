// Velopack's packaging tool, pinned by its content, and installed again for every build.
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkSha256, fetchVerified, type DownloadOptions } from './download.ts'
import type { Platform } from './product.ts'

/** The only place this version is written. It follows the `velopack` crate in launcher/Cargo.lock. */
export const VPK_VERSION = '1.3.39-g8d2844f'

const PACKAGE = `vpk.${VPK_VERSION}.nupkg`

/**
 * The package holds everything vpk runs and depends on no other package. Its SHA-512 was compared
 * with the `packageHash` in nuget.org's catalog, and `dotnet nuget verify --all` accepted its
 * nuget.org signature, on 2026-12-24. docs/RELEASING.md has the commands for the next version.
 */
export const VPK_PACKAGE = {
  url: `https://api.nuget.org/v3-flatcontainer/vpk/${VPK_VERSION}/${PACKAGE}`,
  sha256: '1a7e031f285768b6418cae43baf98d3bc295510c140a7dc5757bf99af9b78ecf'
} as const

export function crateVersion (cargoLock: string): string {
  const version = /^name = "velopack"\nversion = "([^"]+)"/m.exec(cargoLock)?.[1]
  if (version === undefined) throw new Error('launcher/Cargo.lock has no velopack crate')
  return version
}

/**
 * The installed app reads what vpk wrote, so vpk may be newer than the app's crate, within the
 * same major version, and never older.
 */
export function checkVpkMatchesCrate (vpk: string, crate: string): void {
  const parts = (version: string): [number, number, number] => {
    const [major = NaN, minor = NaN, patch = NaN] = version.replace(/-.*$/, '').split('.').map(Number)
    return [major, minor, patch]
  }
  const [vpkMajor, vpkMinor, vpkPatch] = parts(vpk)
  const [major, minor, patch] = parts(crate)
  if (vpkMajor === major && (vpkMinor > minor || (vpkMinor === minor && vpkPatch >= patch))) return
  throw new Error(`vpk ${vpk} cannot package a launcher built with velopack ${crate}. Set VPK_VERSION in scripts/release/vpk.ts to match`)
}

export interface VpkOptions {
  cacheDir: string
  platform: Platform
  pin?: { url: string; sha256: string }
  download?: DownloadOptions
  run?: (file: string, args: string[], env: NodeJS.ProcessEnv) => void
}

/** The feed folder is the only source. Nothing from the machine's or the user's settings is added. */
const NUGET_CONFIG = `<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <packageSources>
    <clear />
    <add key="verified" value="feed" />
  </packageSources>
  <fallbackPackageFolders>
    <clear />
  </fallbackPackageFolders>
</configuration>
`

const runTool = (file: string, args: string[], env: NodeJS.ProcessEnv): void => { execFileSync(file, args, { env, stdio: 'inherit' }) }

/** dotnet keeps the package next to what it unpacked, so this shows which one it used. */
function checkInstalledPackage (tool: string, sha256: string): void {
  const packages = readdirSync(tool, { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('.nupkg'))
  if (packages.length === 0) throw new Error(`dotnet left no package to check in ${tool}`)
  for (const file of packages) checkSha256(readFileSync(join(tool, file)), sha256, file)
}

/**
 * Installs the pinned vpk from its verified package and returns its full path. An earlier install
 * is deleted, never trusted. PATH is never searched either: another version may be there.
 */
export async function installVpk ({ cacheDir, platform, pin = VPK_PACKAGE, download, run = runTool }: VpkOptions): Promise<string> {
  const verified = join(cacheDir, PACKAGE)
  await fetchVerified(pin.url, pin.sha256, verified, download)

  const work = join(cacheDir, 'vpk')
  const tool = join(work, 'tool')
  const config = join(work, 'nuget.config')
  rmSync(work, { recursive: true, force: true })
  mkdirSync(join(work, 'feed'), { recursive: true })
  copyFileSync(verified, join(work, 'feed', PACKAGE))
  writeFileSync(config, NUGET_CONFIG)
  run('dotnet', ['tool', 'install', 'vpk', '--version', VPK_VERSION, '--tool-path', tool, '--configfile', config], {
    ...process.env,
    NUGET_PACKAGES: join(work, 'packages'),
    NUGET_HTTP_CACHE_PATH: join(work, 'http')
  })

  const vpk = join(tool, platform === 'win32' ? 'vpk.exe' : 'vpk')
  if (!existsSync(vpk)) throw new Error(`dotnet installed no vpk at ${vpk}`)
  checkInstalledPackage(tool, pin.sha256)
  return vpk
}
