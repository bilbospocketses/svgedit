import { test, expect } from './fixtures.js'
import { clickMenu } from './file-helpers.js'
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

test.describe('Names in words', () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 })
    await visitAndApproveStorage(page)
  })

  for (const [shape, names] of [
    ['<circle id="t" cx="250" cy="170" r="30"/>', ['Center X', 'Center Y', 'Radius']],
    ['<ellipse id="t" cx="250" cy="170" rx="50" ry="20"/>', ['Center X', 'Center Y', 'Radius X', 'Radius Y']]
  ] as const) {
    test(`${names.join(', ')} stand in one row of the bar, and the bar is no higher than for a rectangle`, async ({ page }) => {
      const bar = page.locator('#tools_top')
      await load(page, '<rect id="t" x="200" y="150" width="100" height="40"/>')
      await select(page)
      const { height } = (await bar.boundingBox())!
      await load(page, shape)
      await select(page)
      const fields = bar.locator('.circle_panel se-spin-input:visible, .ellipse_panel se-spin-input:visible')
      expect((await fields.locator('#label').allTextContents())).toEqual(names)
      const looks = await fields.evaluateAll(all => all.map((field) => {
        const [label, input] = [field.shadowRoot!.querySelector('#label')!, field.shadowRoot!.querySelector('input')!]
        const [box, name, number] = [field, label, input].map(element => element.getBoundingClientRect())
        return { top: box!.top, right: box!.right, lines: label.getClientRects().length, ends: name!.right, starts: number!.left }
      }))
      expect(new Set(looks.map(({ top }) => top)).size, 'rows').toBe(1)
      for (const { right, lines, ends, starts } of looks) {
        expect(right, 'the field ends inside the window').toBeLessThanOrEqual(1280)
        expect(lines, 'lines of its name').toBe(1)
        expect(ends, 'its name ends before its number').toBeLessThanOrEqual(starts)
      }
      expect((await bar.boundingBox())!.height).toBe(height)
    })
  }

  test('the center of an ellipse says what its numbers do', async ({ page }) => {
    await load(page, '<ellipse id="t" cx="250" cy="170" rx="50" ry="20"/>')
    await select(page)
    await expect(page.locator('#ellipse_cx').locator('div')).toHaveAttribute('title', /^Move the ellipse's center left or right/)
    await expect(page.locator('#ellipse_cy').locator('div')).toHaveAttribute('title', /^Move the ellipse's center up or down/)
  })

  test('the gradient editor has Oval and Opacity, clear of their sliders', async ({ page }) => {
    await openPicker(page)
    const editor = page.locator('se-gradient-editor')
    await editor.locator('.tabs li').nth(2).click()
    const names = editor.locator('.slider-row .slider-label')
    await expect(names).toHaveText(['Radius:', 'Oval:', 'Angle:', 'Opacity:'])
    const gaps = await names.evaluateAll(labels => labels.map((label) => {
      const range = document.createRange()
      range.selectNodeContents(label)
      const text = range.getBoundingClientRect()
      return [text.left - label.parentElement!.getBoundingClientRect().left, label.nextElementSibling!.getBoundingClientRect().left - text.right]
    }))
    for (const gap of gaps.flat()) expect(gap).toBeGreaterThanOrEqual(0)
  })

  test('the window behind Document Properties has that name, also for a screen reader', async ({ page }) => {
    await clickMenu(page, 'tool_docprops')
    await expect(page.getByRole('dialog', { name: 'Document Properties', exact: true })).toBeVisible()
    await expect(page.locator('#svginfo_image_props')).toHaveText('Document Properties')
  })
})
