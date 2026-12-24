// Velopack's packaging tool, pinned, and installed into the build's own cache folder.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Platform } from './product.ts'

/** The only place this version is written. It follows the `velopack` crate in launcher/Cargo.lock. */
export const VPK_VERSION = '1.3.39-g8d2844f'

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
  run?: (file: string, args: string[]) => void
}

const runTool = (file: string, args: string[]): void => { execFileSync(file, args, { stdio: 'inherit' }) }

/** The pinned vpk's full path. It never looks on PATH, where another version may be. */
export function ensureVpk ({ cacheDir, platform, run = runTool }: VpkOptions): string {
  const folder = join(cacheDir, 'vpk', VPK_VERSION)
  const vpk = join(folder, platform === 'win32' ? 'vpk.exe' : 'vpk')
  if (existsSync(vpk)) return vpk
  run('dotnet', ['tool', 'install', 'vpk', '--version', VPK_VERSION, '--tool-path', folder])
  if (!existsSync(vpk)) throw new Error(`dotnet installed no vpk at ${vpk}`)
  return vpk
}
