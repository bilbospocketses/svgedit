import { test, expect } from './fixtures.js'
import { visitAndApproveStorage } from './helpers.js'

test('starting the editor asks for no missing file and no nameless image', async ({ page }) => {
  const nameless: string[] = []
  const missing: string[] = []
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.endsWith('/images/')) nameless.push(request.url())
  })
  page.on('response', (response) => {
    if (response.status() >= 400) missing.push(`${response.status()} ${response.url()}`)
  })
  await visitAndApproveStorage(page)
  await page.waitForLoadState('networkidle')
  expect(nameless).toEqual([])
  expect(missing).toEqual([])
})
