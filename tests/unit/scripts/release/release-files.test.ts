// @vitest-environment node
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { packageFiles } from '../../../../scripts/release/product.js'
import { BODY_LIMIT, collect, isLatest, releaseBody, writeSums } from '../../../../scripts/release/release-files.js'
import { zip } from './zip-fixture.js'

const VERSION = '7.5.0-beta.1'
let dir: string
let from: string
let to: string
const fill = (folder: string, files: string[]): void => {
  for (const file of files) writeFileSync(join(folder, file), `the ${file}`)
}
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'svgedit-files-'))
  from = join(dir, 'packages')
  to = join(dir, 'assets')
  mkdirSync(from)
})
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

describe('collect', () => {
  it('copies what a system ships and leaves the rest', () => {
    fill(from, [...packageFiles('win32', VERSION), 'SvgEdit-beta-Setup.exe', 'assets.beta.json', 'RELEASES-beta'])
    collect('win32', VERSION, from, to)
    expect(readdirSync(to).sort()).toEqual(packageFiles('win32', VERSION).sort())
  })

  it('names every missing file, and what was there instead', () => {
    fill(from, ['releases.linux-beta.json', 'SvgEdit.AppImage'])
    expect(() => { collect('linux', VERSION, from, to) }).toThrow(
      /missing SvgEdit-linux-beta\.AppImage, SvgEdit-7\.5\.0-beta\.1-linux-beta-full\.nupkg.*found SvgEdit\.AppImage, releases\.linux-beta\.json/s)
  })
})

describe('collecting the Linux update package', () => {
  const [APP = '', NUPKG = '', FEED = ''] = packageFiles('linux', VERSION)
  const image = Buffer.from('the AppImage, '.repeat(50))
  const hash = (algorithm: string, bytes: Buffer): string => createHash(algorithm).update(bytes).digest('hex').toUpperCase()
  const fillLinux = ({ inside = [image], stored = false, asset = {} }: { inside?: Buffer[]; stored?: boolean; asset?: object } = {}): void => {
    const nupkg = zip([['SvgEdit.nuspec', Buffer.from('spec')], ...inside.map((bytes, i) => [`lib/app/${i}.AppImage`, bytes] as const)], stored)
    writeFileSync(join(from, APP), image)
    writeFileSync(join(from, NUPKG), nupkg)
    const right = { FileName: NUPKG, Size: nupkg.length, SHA1: hash('sha1', nupkg), SHA256: hash('sha256', nupkg) }
    writeFileSync(join(from, FEED), JSON.stringify({ Assets: [{ ...right, ...asset }] }))
  }

  it.each([['compressed', false], ['stored', true]])('takes a package that holds the released AppImage, %s', (_name, stored) => {
    fillLinux({ stored })
    collect('linux', VERSION, from, to)
    expect(readdirSync(to).sort()).toEqual(packageFiles('linux', VERSION).sort())
  })

  it.each<[string, Parameters<typeof fillLinux>[0], string]>([
    ['holds another AppImage', { inside: [Buffer.from('the AppImage before a change')] }, 'its AppImage is not the same as'],
    ['holds no AppImage', { inside: [] }, 'expected one AppImage, found 0'],
    ['holds two', { inside: [image, image] }, 'expected one AppImage, found 2'],
    ['has another size in the feed', { asset: { Size: 1 } }, 'wrong Size for'],
    ['has other hashes in the feed', { asset: { SHA1: 'AA', SHA256: 'BB' } }, 'wrong SHA1, SHA256 for'],
    ['is not in the feed', { asset: { FileName: 'other.nupkg' } }, `does not name ${NUPKG}`]
  ])('refuses a package that %s, and collects nothing', (_name, wrong, message) => {
    fillLinux(wrong)
    expect(() => { collect('linux', VERSION, from, to) }).toThrow(message)
    expect(existsSync(to)).toBe(false)
  })

  it('refuses a package that is not a zip', () => {
    fillLinux()
    writeFileSync(join(from, NUPKG), 'not a zip')
    expect(() => { collect('linux', VERSION, from, to) }).toThrow('not a zip file')
  })
})

describe('GitHub\'s "Latest" mark', () => {
  it.each<[string, string[]]>([
    ['v8.0.0-beta.1', []],
    ['v8.0.0-beta.10', ['v8.0.0-beta.2', 'v8.0.0-beta.9']],
    ['v8.0.0', ['v8.0.0-beta.10', 'v7.10.0']],
    ['v8.0.0', ['v8.0.0', 'v3.0-old-name', 'nightly']]
  ])('goes to %s when %j are out', (tag, published) => { expect(isLatest(tag, published)).toBe(true) })

  it.each<[string, string[]]>([
    ['v8.0.0', ['v8.0.1']],
    ['v8.0.0', ['v7.9.0', 'v8.0.1-beta.1']],
    ['v8.0.0-beta.2', ['v8.0.0-beta.10']],
    ['v8.0.0-beta.2', ['v8.0.0']]
  ])('stays where it is for %s when %j are out', (tag, published) => { expect(isLatest(tag, published)).toBe(false) })

  it('is refused for a tag that is no version', () => {
    expect(() => isLatest('nightly', [])).toThrow('not a version')
  })
})

describe('checksums', () => {
  const all = [...packageFiles('win32', VERSION), ...packageFiles('linux', VERSION)]

  it('covers every file, by plain name, in the form sha256sum reads', () => {
    fill(from, all)
    writeSums(VERSION, from)
    const lines = readFileSync(join(from, 'SHA256SUMS'), 'utf8').trimEnd().split('\n')
    expect(lines).toEqual([...all].sort().map(file => `${createHash('sha256').update(`the ${file}`).digest('hex')}  ${file}`))
  })

  it('gives the same result when it runs again', () => {
    fill(from, all)
    writeSums(VERSION, from)
    const first = readFileSync(join(from, 'SHA256SUMS'), 'utf8')
    writeSums(VERSION, from)
    expect(readFileSync(join(from, 'SHA256SUMS'), 'utf8')).toBe(first)
  })

  it('refuses a release with a file missing or one too many', () => {
    fill(from, all.slice(1))
    expect(() => { writeSums(VERSION, from) }).toThrow(`missing ${all[0]}`)
    fill(from, [...all, 'stray.txt'])
    expect(() => { writeSums(VERSION, from) }).toThrow('unexpected stray.txt')
  })
})

describe('release body', () => {
  const url = 'https://example.test/CHANGELOG.md'

  it('is the notes as they are when they fit', () => {
    expect(releaseBody('### Fixed\n\n- One.\n', url)).toBe('### Fixed\n\n- One.\n')
  })

  it('cuts notes that are too long for GitHub at a heading, and links the rest', () => {
    const entry = `### Changed\n\n- ${'x'.repeat(1000)}\n\n`
    const body = releaseBody(entry.repeat(300), url)
    expect(body.length).toBeLessThanOrEqual(BODY_LIMIT)
    expect(body.length).toBeGreaterThan(BODY_LIMIT - 2 * entry.length)
    const [kept, footer] = body.split('\n\n---\n\n')
    expect(kept?.split('### Changed').slice(1).every(part => part.trimEnd().length === entry.trimEnd().length - 11)).toBe(true)
    expect(footer).toContain(url)
  })

  it('never cuts inside fenced code, where the link would not be a link', () => {
    const start = `### Changed\n\n- One.\n\n`
    const sample = `### Added\n\n\`\`\`text\n${'### Not a heading\n'.repeat(10_000)}\`\`\`\n`
    expect(releaseBody(start + sample, url).split('\n\n---\n\n')[0]).toBe('### Changed\n\n- One.\n')
  })

  it('cuts at a line when there is no heading to cut at', () => {
    const body = releaseBody(`${'y'.repeat(99)}\n`.repeat(2000), url)
    expect(body.length).toBeLessThanOrEqual(BODY_LIMIT)
    const [kept = ''] = body.split('\n\n---\n\n')
    expect(kept.split('\n').every(line => line === 'y'.repeat(99))).toBe(true)
  })
})
