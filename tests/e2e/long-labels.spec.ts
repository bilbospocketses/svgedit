import { test, expect } from './fixtures.js'
import { visitAndApproveStorage } from './helpers.js'
import { load, select } from './outlines.js'
import type { Locator, Page } from '@playwright/test'

/** Longer than any of the places below is wide, so it always needs a second line. */
const LONG = 'A label with many words '.repeat(9).trim()

/** Both buttons get the long label, and must show all of it inside their editor and the window. */
async function expectButtonsShowAll (editor: Locator, buttons: Locator, setLabel: (button: Element, label: string) => void) {
  const { width } = editor.page().viewportSize()!
  await expect(buttons).toHaveCount(2)
  const oneLine = (await buttons.first().boundingBox())!.height
  for (const button of await buttons.all()) await button.evaluate(setLabel, LONG)
  const outer = (await editor.boundingBox())!
  for (const button of await buttons.all()) {
    const box = (await button.boundingBox())!
    const { text, room } = await button.evaluate(({ scrollHeight, clientHeight }) => ({ text: scrollHeight, room: clientHeight }))
    expect(text, 'no line is cut off').toBeLessThanOrEqual(room)
    expect(box.x + box.width, 'the button ends inside the window').toBeLessThanOrEqual(width)
    expect(box.y + box.height, 'the button ends inside the editor').toBeLessThanOrEqual(outer.y + outer.height)
  }
  expect((await buttons.first().boundingBox())!.height, 'the label takes more than one line').toBeGreaterThan(oneLine)
}

const openPicker = async (page: Page) => {
  await load(page, '<rect id="t" x="200" y="150" width="100" height="40" fill="#ff0000"/>')
  await select(page)
  await page.locator('#fill_color #picker').click()
}

test.describe('Long labels', () => {
  test.beforeEach(async ({ page }) => { await visitAndApproveStorage(page) })

  test('the color picker shows a long button label in full', async ({ page }) => {
    await openPicker(page)
    const editor = page.locator('se-color-picker')
    await expectButtonsShowAll(editor, editor.locator('.buttons button'), (button, label) => { button.textContent = label })
  })

  test('the gradient editor shows a long button label in full', async ({ page }) => {
    await openPicker(page)
    const editor = page.locator('se-gradient-editor')
    await editor.locator('.tabs li').nth(1).click()
    await expectButtonsShowAll(editor, editor.locator('.buttons input'), (button, label) => { (button as HTMLInputElement).value = label })
  })

  test('the context menu shows a long entry in full, clear of the next one', async ({ page }) => {
    await load(page, '<rect id="t" x="200" y="150" width="100" height="40" fill="#ff0000"/>')
    await page.locator('#t').click({ button: 'right' })
    const menu = page.locator('se-cmenu_canvas-dialog')
    await expect(menu.locator('#cmenu_canvas')).toBeVisible()
    const oneLine = (await menu.locator('#se-cut').boundingBox())!.height
    for (const name of ['cut', 'paste', 'group']) {
      await menu.evaluate((element, [name, label]) => { element.setAttribute(`tools-${name}`, label!) }, [name, LONG])
      await expect(menu.locator(`#se-${name}`)).toContainText(LONG)
    }
    const entries = await menu.locator('a').evaluateAll(links => links.map((link) => {
      const range = document.createRange()
      range.selectNodeContents(link)
      const [box, text] = [link.getBoundingClientRect(), range.getBoundingClientRect()]
      return { id: link.id, top: box.top, bottom: box.bottom, textTop: text.top, textBottom: text.bottom }
    }))
    for (const [i, { id, top, bottom, textTop, textBottom }] of entries.entries()) {
      expect(textTop, `${id} starts inside its entry`).toBeGreaterThanOrEqual(top)
      expect(textBottom, `${id} ends inside its entry`).toBeLessThanOrEqual(bottom)
      if (i) expect(top, `${id} is below the entry before it`).toBeGreaterThanOrEqual(entries[i - 1]!.bottom)
      if (['se-cut', 'se-paste', 'se-group'].includes(id)) {
        expect(bottom - top, `${id} takes more than one line`).toBeGreaterThan(oneLine)
      }
    }
  })
})
