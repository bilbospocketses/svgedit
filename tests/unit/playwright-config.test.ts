// @vitest-environment node
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const REPO = fileURLToPath(new URL('../../', import.meta.url))

let root: string
beforeEach(() => { root = realpathSync(mkdtempSync(join(tmpdir(), 'svgedit-playwright-'))) })
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

/** What Playwright itself would run, as "project: spec", for the repo's config in a folder. */
function collected (folder: string): string[] {
  mkdirSync(join(folder, 'tests', 'e2e', 'perf'), { recursive: true })
  mkdirSync(join(folder, 'tests', 'e2e', 'sub'))
  cpSync(join(REPO, 'playwright.config.mjs'), join(folder, 'playwright.config.mjs'))
  symlinkSync(join(REPO, 'node_modules'), join(folder, 'node_modules'), 'junction')
  for (const spec of ['plain', 'sub/nested', 'perf/count']) {
    writeFileSync(join(folder, 'tests', 'e2e', `${spec}.spec.mjs`), "import { test } from '@playwright/test'\ntest('one', () => {})\n")
  }
  const cli = join(REPO, 'node_modules', '@playwright', 'test', 'cli.js')
  const list = execFileSync(process.execPath, [cli, 'test', '--list', '--config', join(folder, 'playwright.config.mjs')], {
    cwd: folder,
    encoding: 'utf8',
    // Playwright keeps compiled files in the temporary folder. Here they go when the test ends.
    env: { ...process.env, TMPDIR: root, TEMP: root, TMP: root }
  })
  return [...list.matchAll(/^\s*\[(\w+)\] › (\S+?)\.spec\.mjs/gm)].map(([, project, spec]) => `${project}: ${spec?.replaceAll('\\', '/')}`).sort()
}

describe('the perf specs', () => {
  it.each([
    ['an ordinary folder', 'repo'],
    ['a perf folder', 'perf/repo'],
    ['a folder named like the perf specs\' own', 'tests/e2e/perf/repo']
  ])('are the only ones Firefox leaves out, with the repo in %s', (_name, folder) => {
    expect(collected(join(root, folder))).toEqual([
      'chromium: perf/count', 'chromium: plain', 'chromium: sub/nested',
      'firefox: plain', 'firefox: sub/nested'
    ])
  })
})
