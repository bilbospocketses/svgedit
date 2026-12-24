// @vitest-environment node
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { packageFiles } from '../../../../scripts/release/product.js'
import { BODY_LIMIT, collect, releaseBody, writeSums } from '../../../../scripts/release/release-files.js'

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
