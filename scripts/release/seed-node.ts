// The Node binary each package carries, so the app runs on a machine without Node.
import { execFileSync } from 'node:child_process'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { basename, join } from 'node:path'
import { fetchVerified } from './download.ts'
import type { Platform } from './product.ts'

export interface NodeArchive {
  url: string
  sha256: string
  /** The archive's one top folder, and the binary inside it. */
  folder: string
  binary: string
}

export const NODE_VERSION = 'v24.24.0'

const archive = (name: string, extension: string, binary: string, sha256: string): NodeArchive => {
  const folder = `node-${NODE_VERSION}-${name}`
  return { url: `https://nodejs.org/dist/${NODE_VERSION}/${folder}.${extension}`, sha256, folder, binary }
}

/** Hashes from the release's signed SHASUMS256.txt.asc. docs/RELEASING.md says how to update them. */
export const NODE_ARCHIVES: Record<Platform, NodeArchive> = {
  win32: archive('win-x64', 'zip', 'node.exe', '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc'),
  linux: archive('linux-x64', 'tar.xz', 'bin/node', 'e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17')
}

// Windows' own tar reads .zip. The GNU tar that Git for Windows puts on PATH does not.
const TARS: Record<Platform, readonly string[]> = {
  win32: ['C:\\Windows\\System32\\tar.exe'],
  linux: ['/usr/bin/tar', '/bin/tar']
}

export function systemTar (platform: Platform, exists: (path: string) => boolean = existsSync): string {
  const found = TARS[platform].find(path => exists(path))
  if (found === undefined) throw new Error(`no tar at ${TARS[platform].join(' or ')}`)
  return found
}

export interface SeedOptions {
  platform: Platform
  cacheDir: string
  dest: string
  archive?: NodeArchive
}

/** Puts Node and its license in `dest`, from an archive whose hash is checked every time. */
export async function seedNode ({ platform, cacheDir, dest, archive = NODE_ARCHIVES[platform] }: SeedOptions): Promise<void> {
  const file = join(cacheDir, basename(archive.url))
  await fetchVerified(archive.url, archive.sha256, file)
  const unpacked = mkdtempSync(join(cacheDir, 'node-'))
  try {
    const members = [archive.binary, 'LICENSE'].map(member => `${archive.folder}/${member}`)
    execFileSync(systemTar(platform), ['-xf', file, '-C', unpacked, ...members], { stdio: 'inherit' })
    mkdirSync(dest, { recursive: true })
    const node = join(dest, basename(archive.binary))
    copyFileSync(join(unpacked, archive.folder, archive.binary), node)
    copyFileSync(join(unpacked, archive.folder, 'LICENSE'), join(dest, 'LICENSE'))
    chmodSync(node, 0o755)
    const reported = execFileSync(node, ['--version'], { encoding: 'utf8' }).trim()
    if (reported !== NODE_VERSION) throw new Error(`the seed Node reports ${reported}, expected ${NODE_VERSION}`)
  } finally {
    rmSync(unpacked, { recursive: true, force: true })
  }
}
