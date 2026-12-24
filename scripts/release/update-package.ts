// Checks Velopack's Linux update package: the .nupkg, a zip that holds the AppImage, and the feed
// that names it. An installed app that updates itself gets the AppImage from here.
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { inflateRawSync } from 'node:zlib'

interface Feed {
  Assets: Array<{ FileName: string; Size: number; SHA1: string; SHA256: string }>
}

/** The files in a zip, by name. It reads the plain form only, which is all vpk writes below 4 GB. */
export function zipFiles (zip: Buffer): Map<string, () => Buffer> {
  const ENTRY = 0x02014b50
  const STORED = 0
  const DEFLATED = 8
  const end = zip.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'))
  if (end === -1) throw new Error('not a zip file')
  const files = new Map<string, () => Buffer>()
  let at = zip.readUInt32LE(end + 16)
  for (let left = zip.readUInt16LE(end + 10); left > 0; left--) {
    if (zip.readUInt32LE(at) !== ENTRY) throw new Error('a damaged zip file')
    const method = zip.readUInt16LE(at + 10)
    const size = zip.readUInt32LE(at + 20)
    const nameEnd = at + 46 + zip.readUInt16LE(at + 28)
    const local = zip.readUInt32LE(at + 42)
    const name = zip.toString('utf8', at + 46, nameEnd)
    files.set(name, () => {
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28)
      const data = zip.subarray(start, start + size)
      if (method === STORED) return data
      if (method === DEFLATED) return inflateRawSync(data)
      throw new Error(`${name}: unknown zip method ${method}`)
    })
    at = nameEnd + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32)
  }
  return files
}

/** Fails unless the update package holds exactly this AppImage and the feed describes that package. */
export function checkUpdatePackage (appImage: string, nupkg: string, feed: string): void {
  const bytes = readFileSync(nupkg)
  const inside = [...zipFiles(bytes)].filter(([name]) => name.endsWith('.AppImage'))
  const [found] = inside
  if (found === undefined || inside.length > 1) throw new Error(`${nupkg}: expected one AppImage, found ${inside.length}`)
  if (!found[1]().equals(readFileSync(appImage))) throw new Error(`${nupkg}: its AppImage is not the same as ${appImage}`)

  const hash = (algorithm: string): string => createHash(algorithm).update(bytes).digest('hex').toUpperCase()
  const { Assets: assets } = JSON.parse(readFileSync(feed, 'utf8')) as Feed
  const asset = assets.find(({ FileName }) => FileName === basename(nupkg))
  if (asset === undefined) throw new Error(`${feed}: does not name ${basename(nupkg)}`)
  const wrong = [
    ...(asset.Size === bytes.length ? [] : ['Size']),
    ...(asset.SHA1.toUpperCase() === hash('sha1') ? [] : ['SHA1']),
    ...(asset.SHA256.toUpperCase() === hash('sha256') ? [] : ['SHA256'])
  ]
  if (wrong.length > 0) throw new Error(`${feed}: wrong ${wrong.join(', ')} for ${basename(nupkg)}`)
}
