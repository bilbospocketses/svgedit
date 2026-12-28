import { test, expect } from './fixtures.js'
import { undoSize } from './box-helpers.js'
import { asked, clickMenu, dialogBox, setPick, settle, startEditor } from './file-helpers.js'
import { drawRect } from './group-helpers.js'
import type { Page } from '@playwright/test'

// A question that is closed without one of its buttons is not answered with Ok. With Tab the focus can leave the
// buttons. The browser still closes the question on Escape then, but the question does not get the key.

const drawn = (page: Page) => page.evaluate(() => document.querySelectorAll('#svgcontent g.layer > rect').length)

/** Presses this menu item, closes its question with Escape after these keys, and gives the value the question closed with. */
async function closeQuestion (page: Page, item: string, keys: string[]) {
  await clickMenu(page, item)
  await expect(dialogBox(page).locator('dialog')).toHaveAttribute('open')
  await page.evaluate(() => {
    const dialog = document.querySelector('se-plain-alert-dialog')!.shadowRoot!.querySelector('dialog')!
    const w = window as unknown as { closedWith: Promise<string> }
    w.closedWith = new Promise((resolve) => { dialog.addEventListener('close', () => { resolve(dialog.returnValue) }) })
  })
  for (const key of [...keys, 'Escape']) await page.keyboard.press(key)
  const value = await page.evaluate(() => (window as unknown as { closedWith: Promise<string> }).closedWith)
  await expect(dialogBox(page)).toHaveCount(0)
  await settle(page)
  return value
}

test.beforeEach(async ({ page, baseURL }) => {
  await startEditor(page, 'with file handles', baseURL!)
  await drawRect(page)
  expect([await drawn(page), await undoSize(page)]).toEqual([1, 1])
})

// Which of them leaves the buttons is not the same in every browser.
for (const keys of [[], ['Tab', 'Tab'], ['Shift+Tab'], ['Shift+Tab', 'Shift+Tab']]) {
  test(`New keeps the drawing and its undo after ${[...keys, 'Escape'].join(', ')}`, async ({ page }) => {
    expect(await closeQuestion(page, 'tool_clear', keys), 'no button').toBe('')
    expect([await drawn(page), await undoSize(page)], 'shapes and undo steps').toEqual([1, 1])
    await page.locator('#tool_undo').click()
    expect(await drawn(page), 'after an undo').toBe(0)
  })
}

test('Open asks for no file after Tab, Tab, Escape', async ({ page }) => {
  await setPick(page, 'open', { error: 'AbortError' })
  expect(await closeQuestion(page, 'tool_open', ['Tab', 'Tab']), 'no button').toBe('')
  expect(await asked(page), 'pickers').toEqual([])
  expect([await drawn(page), await undoSize(page)], 'shapes and undo steps').toEqual([1, 1])
})
