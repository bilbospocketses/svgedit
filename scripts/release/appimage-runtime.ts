// Chooses the start of the AppImage, the small program that mounts the rest of it.
//
// Older runtimes need libfuse2 on the machine, which current Ubuntu, Fedora and Arch no longer
// install. vpk now brings one that does not, but it is an unversioned build. This one is a dated,
// signed release, so we know what starts first, and a vpk update cannot change it.
import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'

/**
 * A dated release. Never `continuous`: it is rebuilt under the same name, and the next build then
 * fails on the hash. This is the first code that runs when the app starts.
 */
export const RUNTIME = {
  url: 'https://github.com/AppImage/type2-runtime/releases/download/20251108/runtime-x86_64',
  sha256: '2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d'
} as const

/** The runtime's name inside vpk. */
export const VPK_RUNTIME = 'appimagekit-runtime-x86_64'

/**
 * Replaces the runtime in a freshly installed vpk. vpk packs its AppImage into the update package
 * too and writes that package's hashes to the feed, so this way all of them hold the pinned one.
 */
export function setRuntime (tool: string, runtime: Uint8Array): void {
  const found = readdirSync(tool, { recursive: true, encoding: 'utf8' }).filter(file => basename(file) === VPK_RUNTIME)
  const [file] = found
  if (file === undefined || found.length > 1) throw new Error(`${tool}: expected one ${VPK_RUNTIME}, found ${found.length}`)
  writeFileSync(join(tool, file), runtime)
}

const SQUASHFS_MAGIC = 'hsqs'

/** Checks that an AppImage is the runtime and right behind it a filesystem. The file is only read. */
export function checkRuntime (appImage: string, runtime: Uint8Array): void {
  const bytes = readFileSync(appImage)
  if (!bytes.subarray(0, runtime.length).equals(runtime)) throw new Error(`${appImage}: does not start with the pinned runtime`)
  const magic = bytes.toString('latin1', runtime.length, runtime.length + SQUASHFS_MAGIC.length)
  if (magic !== SQUASHFS_MAGIC) throw new Error(`${appImage}: no squashfs filesystem at offset ${runtime.length}`)
}
