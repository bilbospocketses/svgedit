// Gathers a release's files and writes its text.
//
//   node scripts/release/release-files.ts collect [--out <folder>]      out/packages -> out/assets
//   node scripts/release/release-files.ts sums <folder> <version>       writes SHA256SUMS there
//   node scripts/release/release-files.ts body <version|Unreleased> <changelog URL>
//   node scripts/release/release-files.ts latest <tag>                  prints true or false
//
// A file that is missing stops the release here. Without its feed or its .nupkg, a release looks
// complete on GitHub and no installed app ever finds it.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { checkSemver, releaseNotes } from '../version.ts'
import { compareVersions } from './auto-release.ts'
import { ROOT, appVersion, outFolders, packageFiles, platformOf, runAsScript, type Platform } from './product.ts'
import { checkUpdatePackage } from './update-package.ts'

const SUMS = 'SHA256SUMS'

function requireAll (folder: string, expected: string[]): string[] {
  const found = readdirSync(folder).sort()
  const missing = expected.filter(file => !found.includes(file))
  if (missing.length > 0) throw new Error(`${folder}: missing ${missing.join(', ')}\n  found ${found.join(', ') || 'nothing'}`)
  return found
}

/** Copies one system's release files out of vpk's output, which also holds files we do not ship. */
export function collect (platform: Platform, version: string, from: string, to: string): void {
  const files = packageFiles(platform, version)
  requireAll(from, files)
  if (platform === 'linux') {
    const [appImage = '', nupkg = '', feed = ''] = files.map(file => join(from, file))
    checkUpdatePackage(appImage, nupkg, feed)
  }
  rmSync(to, { recursive: true, force: true })
  mkdirSync(to, { recursive: true })
  for (const file of files) copyFileSync(join(from, file), join(to, file))
}

/** Checks that `folder` holds the whole release and nothing else, then writes its checksums. */
export function writeSums (version: string, folder: string): void {
  const expected = [...packageFiles('win32', version), ...packageFiles('linux', version)].sort()
  const stray = requireAll(folder, expected).filter(file => file !== SUMS && !expected.includes(file))
  if (stray.length > 0) throw new Error(`${folder}: unexpected ${stray.join(', ')}`)
  const lines = expected.map(file => `${createHash('sha256').update(readFileSync(join(folder, file))).digest('hex')}  ${file}\n`)
  writeFileSync(join(folder, SUMS), lines.join(''))
}

/** GitHub refuses a release body over 125,000 characters. */
export const BODY_LIMIT = 120_000

/** The release's text: its changelog section, cut at a heading when it is too long for GitHub. */
export function releaseBody (notes: string, changelogUrl: string): string {
  if (notes.length <= BODY_LIMIT) return notes
  const footer = `\n\n---\n\nThese notes are cut short. [Read the whole list](${changelogUrl}).\n`
  const room = notes.slice(0, BODY_LIMIT - footer.length)
  // Fenced code is blanked, one still open at the cut included, so a sample heading does not count.
  const text = room.replace(/^(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^\1[^\n]*$|(?![\s\S]))/gm, code => ' '.repeat(code.length))
  const heading = text.lastIndexOf('\n### ')
  const end = heading > 0 ? heading : room.lastIndexOf('\n')
  return `${room.slice(0, end)}${footer}`
}

/**
 * Whether GitHub should call this release "Latest": only when no newer one is out. An older release
 * can come later, when its failed run is started again. A beta counts like any other version.
 */
export function isLatest (tag: string, published: string[]): boolean {
  const version = (name: string): string => checkSemver(name.replace(/^v/, ''))
  const own = version(tag)
  const versions = published.flatMap(name => {
    try { return [version(name)] } catch { return [] } // not a release of the app
  })
  return versions.every(other => compareVersions(other, own) <= 0)
}

function publishedTags (): string[] {
  const json = execFileSync('gh', ['release', 'list', '--limit', '1000', '--json', 'tagName,isDraft'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
  return (JSON.parse(json) as Array<{ tagName: string; isDraft: boolean }>).filter(({ isDraft }) => !isDraft).map(({ tagName }) => tagName)
}

await runAsScript(import.meta.url, 'release-files', () => {
  const { positionals: [command, first, second], values } = parseArgs({ allowPositionals: true, options: { out: { type: 'string' } } })
  if (command === 'collect') {
    const { packages, assets } = outFolders(values.out)
    collect(platformOf(process.platform), appVersion(), packages, assets)
    console.log(readdirSync(assets).join('\n'))
  } else if (command === 'sums' && first !== undefined && second !== undefined) {
    writeSums(second, first)
    console.log(readFileSync(join(first, SUMS), 'utf8'))
  } else if (command === 'body' && first !== undefined && second !== undefined) {
    process.stdout.write(releaseBody(releaseNotes(readFileSync(join(ROOT, 'CHANGELOG.md'), 'utf8'), first), second))
  } else if (command === 'latest' && first !== undefined) {
    console.log(isLatest(first, publishedTags()))
  } else {
    throw new Error('usage: release-files.ts collect | sums <folder> <version> | body <version|Unreleased> <changelog URL> | latest <tag>')
  }
})
