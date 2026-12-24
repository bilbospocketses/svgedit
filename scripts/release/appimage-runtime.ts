// Replaces the start of an AppImage, the small program that mounts the rest of it.
//
// Older runtimes need libfuse2 on the machine, which current Ubuntu, Fedora and Arch no longer
// install. vpk now brings one that does not, but it is an unversioned build. This one is a dated,
// signed release, so we know what starts first, and a vpk update cannot change it.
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

/**
 * How long an ELF program is, read from its header and section table. The runtime finds the
 * filesystem behind itself the same way.
 */
function elfLength (name: string, bytes: Buffer): number {
  const HEADER = 64
  const ENTRY = 64
  const CLASS_64_LITTLE_ENDIAN = '\x7fELF\x02\x01'
  const NOBITS = 8 // a section that takes no room in the file
  if (bytes.length < HEADER || !bytes.toString('latin1', 0, HEADER).startsWith(CLASS_64_LITTLE_ENDIAN)) throw new Error(`${name}: not a 64-bit ELF program`)
  const number = (at: number): number => Number(bytes.readBigUInt64LE(at))
  const table = number(0x28)
  const count = bytes.readUInt16LE(0x3c)
  if (count === 0 || bytes.readUInt16LE(0x3a) !== ENTRY) throw new Error(`${name}: no section table`)
  let end = table + count * ENTRY
  if (end > bytes.length) throw new Error(`${name}: the file ends too early`)
  for (let at = table; at < table + count * ENTRY; at += ENTRY) {
    if (bytes.readUInt32LE(at + 4) !== NOBITS) end = Math.max(end, number(at + 0x18) + number(at + 0x20))
  }
  if (end > bytes.length) throw new Error(`${name}: the file ends too early`)
  return end
}

/** Where the filesystem starts. The AppImage is only read: running it would run a runtime nobody pinned. */
function filesystemOffset (name: string, bytes: Buffer): number {
  const offset = elfLength(name, bytes)
  if (bytes.toString('latin1', offset, offset + SQUASHFS_MAGIC.length) !== SQUASHFS_MAGIC) throw new Error(`${name}: no squashfs filesystem at offset ${offset}`)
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
