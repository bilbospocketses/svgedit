import { test, expect } from './fixtures.js'
import { setSnapping } from './box-helpers.js'
import { clickOn, onScreen, openDrawing } from './draw-helpers.js'
import { startEditor } from './file-helpers.js'
import type { Page } from '@playwright/test'

// One button of the toolbar is pressed: the one of the tool that is on, whatever was open when it was picked.

const pressed = (page: Page) => page.evaluate(() => [
  window.svgEditor.svgCanvas.getMode(),
  ...[...document.querySelectorAll('#tools_left *')].filter(button => (button as unknown as { pressed?: boolean }).pressed).map(({ id }) => id)
])
const TOOLS = { tool_line: 'line', tool_path: 'path', tool_connect: 'connector', tool_select: 'select' }

const OPEN: Record<string, (page: Page) => Promise<void>> = {
  'nothing is open': async () => {},
  'the points of a path are open': async (page) => {
    for (let i = 0; i < 2; i++) await clickOn(page, [120, 75])
    await expect.poll(async () => (await pressed(page))[0], { message: 'HUNG: the points of the path never opened', timeout: 120_000 }).toBe('pathedit')
  },
  'a text without letters is open': async (page) => {
    await page.locator('#tool_text').click()
    await clickOn(page, [100, 300])
    await expect.poll(() => page.evaluate(() => window.svgEditor.svgCanvas.undoMgr.getUndoStackSize()), { message: 'HUNG: the text never got its step', timeout: 120_000 }).toBe(1)
  }
}

test.beforeEach(async ({ page, baseURL }) => {
  await startEditor(page, 'without file handles', baseURL!)
  await expect(page.locator('#tool_connect')).toBeAttached()
  await setSnapping(page, false)
  await openDrawing(page, '<path id="p" d="M60,60L140,60L140,110Z" fill="#ffcccc" stroke="#000000"/>')
  await page.locator('#tool_select').click()
})

for (const [name, open] of Object.entries(OPEN)) {
  test(`the tool that is picked while ${name}`, async ({ page }) => {
    for (const [button, mode] of Object.entries(TOOLS)) {
      await openDrawing(page, '<path id="p" d="M60,60L140,60L140,110Z" fill="#ffcccc" stroke="#000000"/>')
      await page.locator('#tool_select').click()
      await open(page)
      await page.locator(`#${button}`).click()
      expect.soft(await pressed(page), button).toEqual([mode, button])
    }
  })
}

test('the tool that a key picks during a drag', async ({ page }) => {
  await clickOn(page, [120, 75])
  const [x, y] = await onScreen(page, [120, 75])
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 40, y + 30, { steps: 4 })
  await page.keyboard.press('l')
  expect(await pressed(page)).toEqual(['line', 'tool_line'])
  await page.mouse.up()
  expect(await pressed(page), 'after the button came up').toEqual(['line', 'tool_line'])
  expect(await page.evaluate(() => window.svgEditor.svgCanvas.undoMgr.getUndoStackSize()), 'the drag is one step').toBe(1)
})
