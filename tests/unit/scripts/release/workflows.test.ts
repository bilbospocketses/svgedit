// @vitest-environment node
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const workflow = (name: string): string => readFileSync(new URL(`../../../../.github/workflows/${name}`, import.meta.url), 'utf8')
/** One job's lines, without comments. */
const job = (name: string, text: string): string =>
  (new RegExp(`^ {2}${name}:\\n((?: {4}.*\\n|\\s*\\n| {2}#.*\\n)+)`, 'm').exec(text)?.[1] ?? '').replace(/(^|\s)#.*$/gm, '')

// GitHub's default cancels a waiting job when another one starts to wait.
it.each([['auto-release.yml', 'bump'], ['release.yml', 'publish']])('%s lets every %s job wait its turn', (file, name) => {
  expect(job(name, workflow(file))).toMatch(/concurrency:\n {6}group: \S+\n {6}queue: max\n/)
})

it('asks the script whether a release is the latest', () => {
  const publish = job('publish', workflow('release.yml'))
  expect(publish).toContain('latest=$(node scripts/release/release-files.ts latest "$GITHUB_REF_NAME")')
  expect(publish).toMatch(/gh release create .* --latest="\$latest" /)
})
