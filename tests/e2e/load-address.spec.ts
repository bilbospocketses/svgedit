import { test, expect } from './fixtures.js'
import { dialogBox, setWay, settle } from './file-helpers.js'

test('an address without a file is told of once, with the status, and its error page is not loaded', async ({ page, baseURL }) => {
  await setWay(page, 'without file handles', baseURL!)
  const errors: string[] = []
  page.on('pageerror', ({ message }) => { errors.push(message) })
  const answer = page.waitForResponse('**/missing.svg')
  await page.goto('/index.html?url=missing.svg')
  expect((await answer).status()).toBe(404)
  await expect(dialogBox(page).last()).toContainText('404')
  await settle(page)
  expect(await dialogBox(page).evaluateAll(messages => messages.map(({ textContent }) => textContent)))
    .toEqual(['Unable to load from URL: \nError: 404'])
  await dialogBox(page).getByRole('button', { name: 'Ok' }).click()
  await expect(dialogBox(page)).toHaveCount(0)
  expect(errors).toEqual([])
})
