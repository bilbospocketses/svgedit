import { test, expect } from './fixtures.js'
import { NOTICES_IN_BUNDLES } from '../license-notices.js'

// The bundled libraries' licenses require their notices to ship, and a bundler option decides
// whether a minified build keeps them. tests/unit/built-files.test.ts checks that no library
// is missing from both this list and THIRD-PARTY-NOTICES.md.
const NOTICES = [
  ...Object.values(NOTICES_IN_BUNDLES).flat(),
  // Only a credit line, so cssesc also has its license text in THIRD-PARTY-NOTICES.md.
  /https:\/\/mths\.be\/cssesc/
]

for (const file of ['Editor.js', 'iife-Editor.js']) {
  test(`${file} carries the license notices of the libraries in it`, async ({ request }) => {
    const response = await request.get(`/${file}`)
    expect(response.ok()).toBe(true)
    const legalComments = ((await response.text()).match(/\/\*[\s\S]*?\*\//g) ?? [])
      .filter(comment => comment.startsWith('/*!') || comment.includes('@license'))
      .map(comment => comment.replace(/[\s*]+/g, ' '))
    const missing = NOTICES.filter(notice => !legalComments.some(comment => notice.test(comment)))
    expect(missing.map(String)).toEqual([])
  })
}
