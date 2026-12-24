// Keeps the app version the same everywhere it is written.
//
//   npm run version:bump <version>     set every site, and date the changelog's Unreleased notes
//   npm run version:check [<tag>]      fail unless every site matches the tag (or package.json)
//   npm run release-notes <version>    print that version's changelog section
//
// Node runs this file as it is, with no packages installed, so a release job needs only Node.
// Bump and check share SITES: a new place that holds the version is added there once.
import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export interface Site {
  file: string
  label: string
  read: (text: string) => string
  write: (text: string, version: string) => string
}

/** A version found by a pattern with three groups: before, the version, after. */
function textSite (file: string, label: string, pattern: RegExp): Site {
  const only = (text: string): RegExpMatchArray => {
    const found = [...text.matchAll(new RegExp(pattern, 'gm'))]
    const [match] = found
    if (match === undefined || found.length > 1) {
      throw new Error(`${file}: expected one ${label}, found ${found.length}`)
    }
    return match
  }
  return {
    file,
    label,
    read: text => only(text)[2] ?? '',
    write: (text, version) => {
      const match = only(text)
      const start = match.index ?? 0
      const end = start + match[0].length
      return `${text.slice(0, start)}${match[1]}${version}${match[3]}${text.slice(end)}`
    }
  }
}

/** A version inside package-lock.json, which npm writes as two-space JSON and a newline. */
function lockSite (label: string, parents: string[], key = 'version'): Site {
  const file = 'package-lock.json'
  const parent = (lock: unknown): Record<string, unknown> => {
    let node = lock as Record<string, unknown> | undefined
    for (const step of parents) node = node?.[step] as Record<string, unknown> | undefined
    if (typeof node?.[key] !== 'string') throw new Error(`${file}: no ${label}`)
    return node
  }
  return {
    file,
    label,
    read: text => parent(JSON.parse(text))[key] as string,
    write: (text, version) => {
      const lock: unknown = JSON.parse(text)
      parent(lock)[key] = version
      return `${JSON.stringify(lock, null, 2)}\n`
    }
  }
}

export const SITES: readonly Site[] = [
  textSite('package.json', 'version', /^( {2}"version": ")([^"]+)(")/),
  textSite('package.json', '@svgedit/svgcanvas dependency', /^( {4}"@svgedit\/svgcanvas": ")([^"]+)(")/),
  textSite('packages/svgcanvas/package.json', 'version', /^( {2}"version": ")([^"]+)(")/),
  lockSite('root version', []),
  lockSite('root package version', ['packages', '']),
  lockSite('@svgedit/svgcanvas dependency', ['packages', '', 'dependencies'], '@svgedit/svgcanvas'),
  lockSite('svgcanvas workspace version', ['packages', 'packages/svgcanvas']),
  textSite('launcher/Cargo.toml', '[package] version', /^(\[package\]\n(?:[^[\n].*\n)*?version = ")([^"]+)(")/),
  textSite('launcher/Cargo.lock', 'svgedit crate version', /^(name = "svgedit"\nversion = ")([^"]+)(")/),
  textSite('src/editor/Editor.ts', 'SVGEDIT_VERSION', /^(const SVGEDIT_VERSION = ')([^']+)(')/)
]

const CHANGELOG = 'CHANGELOG.md'
const UNRELEASED = '## [Unreleased]'

/** Every file a bump rewrites. */
export const BUMPED_FILES: readonly string[] = [...new Set(SITES.map(site => site.file)), CHANGELOG]

// SemVer 2.0.0 without build metadata: no number may have a leading zero.
const NUMBER = '(?:0|[1-9]\\d*)'
const IDENTIFIER = `(?:${NUMBER}|\\d*[A-Za-z-][0-9A-Za-z-]*)`
const SEMVER = new RegExp(`^${NUMBER}\\.${NUMBER}\\.${NUMBER}(?:-${IDENTIFIER}(?:\\.${IDENTIFIER})*)?$`)

export function checkSemver (version: string): string {
  if (!SEMVER.test(version)) throw new Error(`not a version: "${version}"`)
  return version
}

/** The local date, as YYYY-MM-DD. */
export function today (now: Date = new Date()): string {
  const two = (n: number): string => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}`
}

const LINK_REFERENCE = /^\[[^\]]+\]:\s/

/** Where the link references that close a changelog begin, or the end of the file. */
function footer (lines: string[]): number {
  let start = lines.length
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i] ?? ''
    if (LINK_REFERENCE.test(line)) start = i
    else if (line.trim() !== '') break
  }
  return start
}

/** The same lines with fenced code blanked, so a sample is never taken for a heading. */
function withoutFences (lines: string[]): string[] {
  let open = ''
  return lines.map(line => {
    // Backticks with another one later in the line are inline code, not a fence.
    const [, marks = '', rest = ''] = /^ {0,3}(`{3,}(?!.*`)|~{3,})(.*)$/.exec(line) ?? []
    if (open === '') {
      open = marks
      return marks === '' ? line : ''
    }
    if (marks.startsWith(open) && rest.trim() === '') open = ''
    return ''
  })
}

/** The lines of one changelog section, without blank lines at either end, and where it sits. */
function section (lines: string[], heading: (line: string) => boolean): { start: number; end: number; body: string[] } | undefined {
  const headings = withoutFences(lines)
  const start = headings.findIndex(heading)
  if (start === -1) return undefined
  const next = headings.findIndex((line, i) => i > start && line.startsWith('## '))
  const end = next === -1 ? footer(lines) : next
  const body = lines.slice(start + 1, end)
  while (body[0]?.trim() === '') body.shift()
  while (body.at(-1)?.trim() === '') body.pop()
  return { start, end, body }
}

const versionHeading = (version: string) => (line: string): boolean => line.startsWith(`## [${version}]`)

/** Moves the Unreleased notes under a dated heading and leaves Unreleased empty. */
export function releaseChangelog (text: string, version: string, date: string): string {
  const lines = text.split('\n')
  if (withoutFences(lines).some(versionHeading(version))) throw new Error(`${CHANGELOG}: already has a section for ${version}`)
  const notes = section(lines, line => line.trim() === UNRELEASED)
  if (notes === undefined) throw new Error(`${CHANGELOG}: no "${UNRELEASED}" section`)
  const released = [UNRELEASED, '', `## [${version}] - ${date}`, '']
  if (notes.body.length > 0) released.push(...notes.body, '')
  return [...lines.slice(0, notes.start), ...released, ...lines.slice(notes.end)].join('\n')
}

/** One version's changelog section. A leading "v" is accepted, so a tag works. */
export function releaseNotes (text: string, version: string): string {
  const name = version.replace(/^v/, '')
  const notes = section(text.split('\n'), versionHeading(name))
  if (notes === undefined) throw new Error(`${CHANGELOG}: no section for ${name}`)
  return notes.body.length > 0 ? `${notes.body.join('\n')}\n` : ''
}

/** Works out every file first, so an error leaves them all as they were. */
export function bump (root: string, version: string, date: string = today()): void {
  checkSemver(version)
  const changed = BUMPED_FILES.map(file => {
    const text = readFileSync(join(root, file), 'utf8')
    if (file === CHANGELOG) return { file, text: releaseChangelog(text, version, date) }
    const sites = SITES.filter(site => site.file === file)
    return { file, text: sites.reduce((result, site) => site.write(result, version), text) }
  })
  for (const { file, text } of changed) writeFileSync(join(root, file), text)
}

/** The sites that do not hold the expected version, one line each. */
export function mismatches (root: string, tag?: string): { expected: string; problems: string[] } {
  const found = SITES.map(site => {
    try {
      return { site, version: site.read(readFileSync(join(root, site.file), 'utf8')) }
    } catch (error) {
      return { site, version: undefined, error: error instanceof Error ? error.message : String(error) }
    }
  })
  const expected = tag?.replace(/^v/, '') ?? found[0]?.version ?? ''
  const problems = found
    .filter(entry => entry.version !== expected || expected === '')
    .map(({ site, version, error }) => error ?? `${site.file}: ${site.label} is ${version}`)
  return { expected, problems }
}

function main ([command, argument]: string[]): void {
  const root = resolve(fileURLToPath(import.meta.url), '..', '..')
  if (command === 'bump' && argument !== undefined) {
    bump(root, argument)
    console.log(`Set ${argument} in ${BUMPED_FILES.join(', ')}`)
  } else if (command === 'check') {
    const { expected, problems } = mismatches(root, argument)
    if (problems.length > 0) {
      throw new Error(`expected ${expected || 'a version in package.json'}\n  ${problems.join('\n  ')}\nRun: npm run version:bump <version>`)
    }
    console.log(`Every site is at ${expected}`)
  } else if (command === 'notes' && argument !== undefined) {
    process.stdout.write(releaseNotes(readFileSync(join(root, CHANGELOG), 'utf8'), argument))
  } else {
    throw new Error('usage: version.ts bump <version> | check [<tag>] | notes <version>')
  }
}

/** Whether Node was started with this file, and not with a program that imports it. */
function isMain (): boolean {
  try {
    // Node resolves symlinks in import.meta.url, so the path it was started with needs the same.
    return realpathSync(process.argv[1] ?? '') === fileURLToPath(import.meta.url)
  } catch {
    return false // Not a file: an argument of the program that imports this one.
  }
}

if (isMain()) {
  try {
    main(process.argv.slice(2))
  } catch (error) {
    console.error(`version: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
