// @vitest-environment node
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BUMPED_FILES, SITES, bump, checkSemver, mismatches, releaseChangelog, releaseNotes, today } from '../../../scripts/version.js'

const REPO = fileURLToPath(new URL('../../../', import.meta.url))
const NEW = '9.8.7-beta.6'
const DATE = '2030-01-02'

// Works on a copy of the repo's real files, so a format change in any of them shows here.
let root: string
const read = (file: string): string => readFileSync(join(root, file), 'utf8')
const edit = (file: string, change: (text: string) => string): void => {
  const before = read(file)
  const after = change(before)
  expect(after, `the edit to ${file} changed nothing`).not.toBe(before)
  writeFileSync(join(root, file), after)
}
const snapshot = (): string[] => BUMPED_FILES.map(read)

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'svgedit-version-'))
  for (const file of BUMPED_FILES) cpSync(join(REPO, file), join(root, file))
})
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

describe('version check', () => {
  it('passes on the repo as it is', () => {
    expect(mismatches(REPO).problems).toEqual([])
  })

  it('compares every site with a tag, with or without its "v"', () => {
    bump(root, NEW, DATE)
    expect(mismatches(root, `v${NEW}`).problems).toEqual([])
    expect(mismatches(root, NEW).problems).toEqual([])
    expect(mismatches(root, 'v1.0.0').problems).toHaveLength(SITES.length)
  })

  it.each(SITES.map(site => [`${site.file}: ${site.label}`, site] as const))('reports %s when only it differs', (_name, site) => {
    const expected = mismatches(root).expected
    edit(site.file, text => site.write(text, '0.0.1'))
    expect(mismatches(root, expected).problems).toEqual([`${site.file}: ${site.label} is 0.0.1`])
  })

  it('reports a site it cannot find instead of passing', () => {
    edit('src/editor/Editor.ts', text => text.replace('SVGEDIT_VERSION =', 'APP_VERSION ='))
    expect(mismatches(root).problems).toEqual(['src/editor/Editor.ts: expected one SVGEDIT_VERSION, found 0'])
  })
})

describe('version bump', () => {
  it('sets every site and nothing else', () => {
    const old = mismatches(root).expected
    const before = snapshot()
    bump(root, NEW, DATE)
    expect(mismatches(root, NEW).problems).toEqual([])
    BUMPED_FILES.forEach((file, i) => {
      if (file === 'CHANGELOG.md') return
      const was = before[i]!.split('\n')
      const now = read(file).split('\n')
      expect(now).toHaveLength(was.length)
      const changed = now.flatMap((line, n) => line === was[n] ? [] : [[was[n]!, line] as const])
      expect(changed).toHaveLength(SITES.filter(site => site.file === file).length)
      for (const [from, to] of changed) expect(to).toBe(from.replace(old, NEW))
    })
  })

  it.each([
    ['a missing site', () => { edit('launcher/Cargo.lock', text => text.replace('name = "svgedit"', 'name = "renamed"')) }],
    ['a missing lockfile entry', () => { edit('package-lock.json', text => text.replaceAll('"packages/svgcanvas": {', '"packages/moved": {')) }],
    ['a changelog without Unreleased', () => { edit('CHANGELOG.md', text => text.replace('## [Unreleased]', '## Notes')) }],
    ['a changelog that already has the version', () => { edit('CHANGELOG.md', text => `${text}\n## [${NEW}] - ${DATE}\n`) }]
  ])('writes nothing when it meets %s', (_name, damage) => {
    damage()
    const before = snapshot()
    expect(() => { bump(root, NEW, DATE) }).toThrow()
    expect(snapshot()).toEqual(before)
  })

  it.each(['', '1.2', 'v1.2.3', '1.2.3-', '1.2.3 ', '1.2.3"'])('refuses %j as a version', version => {
    expect(() => checkSemver(version)).toThrow('not a version')
  })
})

describe('changelog', () => {
  const text = '# Changelog\n\n## [Unreleased]\n\n### Fixed\n\n- One.\n\n## [1.0.0] - 2029-01-01\n\n- Old.\n'

  it('dates the Unreleased notes and leaves an empty section for the next ones', () => {
    expect(releaseChangelog(text, '1.1.0', DATE)).toBe(
      `# Changelog\n\n## [Unreleased]\n\n## [1.1.0] - ${DATE}\n\n### Fixed\n\n- One.\n\n## [1.0.0] - 2029-01-01\n\n- Old.\n`)
  })

  it('works for the first release, and for one with no notes', () => {
    expect(releaseChangelog('## [Unreleased]\n\n- One.\n', '1.0.0', DATE)).toBe(`## [Unreleased]\n\n## [1.0.0] - ${DATE}\n\n- One.\n`)
    expect(releaseChangelog('## [Unreleased]\n', '1.0.0', DATE)).toBe(`## [Unreleased]\n\n## [1.0.0] - ${DATE}\n`)
  })

  it('returns one version\'s notes, by version or tag', () => {
    expect(releaseNotes(text, 'v1.0.0')).toBe('- Old.\n')
    expect(releaseNotes(text, 'Unreleased')).toBe('### Fixed\n\n- One.\n')
    expect(() => releaseNotes(text, '1.0')).toThrow('no section for 1.0')
  })

  it('uses the local date', () => {
    expect(today(new Date(2030, 0, 2, 23, 59))).toBe(DATE)
  })
})
