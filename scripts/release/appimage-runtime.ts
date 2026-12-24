// Replaces the start of an AppImage, the small program that mounts the rest of it.
//
// Older runtimes need libfuse2 on the machine, which current Ubuntu, Fedora and Arch no longer
// install. vpk now brings one that does not, but it is an unversioned build. This one is a dated,
// signed release, so we know what starts first, and a vpk update cannot change it.
import { execFileSync } from 'node:child_process'
import { chmodSync, readFileSync, renameSync, writeFileSync } from 'node:fs'

/**
 * A dated release. Never `continuous`: it is rebuilt under the same name, and the next build then
 * fails on the hash. This is the first code that runs when the app starts.
 */
export const RUNTIME = {
  url: 'https://github.com/AppImage/type2-runtime/releases/download/20251108/runtime-x86_64',
  sha256: '2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d'
} as const

const SQUASHFS_MAGIC = 'hsqs'

/** Where the filesystem starts, which is also the old runtime's size. The old runtime says so itself. */
function filesystemOffset (appImage: string, bytes: Buffer): number {
  const answer = execFileSync(appImage, ['--appimage-offset'], { encoding: 'utf8' }).trim()
  const offset = Number(answer)
  if (!Number.isInteger(offset) || bytes.toString('latin1', offset, offset + SQUASHFS_MAGIC.length) !== SQUASHFS_MAGIC) {
    throw new Error(`${appImage}: no squashfs filesystem at offset "${answer}"`)
  }
  return offset
}

export function swapRuntime (appImage: string, runtime: Uint8Array): void {
  const bytes = readFileSync(appImage)
  const offset = filesystemOffset(appImage, bytes)
  const swapped = `${appImage}.part`
  writeFileSync(swapped, Buffer.concat([runtime, bytes.subarray(offset)]))
  chmodSync(swapped, 0o755)
  renameSync(swapped, appImage)
}
