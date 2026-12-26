import { test, expect } from './fixtures.js'
import { visitAndApproveStorage } from './helpers.js'
import { expectDrawn, load, outlines, redo, select, undo } from './outlines.js'
import type { Page } from '@playwright/test'

const TEXTS: Record<string, string> = {
  'a rotated text': `<text id="t" x="200" y="190" font-size="48" fill="#ff0000"
    transform="rotate(20 245 175)">Flip</text>`,
  'a rotated text with tspans': `<text id="t" x="200" y="190" font-size="48" fill="#ff0000"
    transform="rotate(20 245 175)">Fl<tspan x="200" y="230" font-size="30">ip</tspan><tspan x="200" dy="1.2em">p</tspan></text>`
}

/** Position, size and transform of the text and of each of its tspans. */
const attributes = (page: Page) => page.locator('#t').evaluate(text =>
  [text, ...text.querySelectorAll('tspan')].map(elem =>
    ['x', 'y', 'dy', 'font-size', 'transform'].map(name => elem.getAttribute(name))))

/** Drags the south-east resize grip of the selected element. */
async function resize (page: Page) {
  const box = (await page.locator('#selectorGrip_resize_se').boundingBox())!
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 20, y + 12, { steps: 3 })
  await page.mouse.move(x + 40, y + 25, { steps: 3 })
  await page.mouse.up()
}

for (const [name, markup] of Object.entries(TEXTS)) {
  test(`undo and redo of a resize restore ${name} exactly`, async ({ page }) => {
    await visitAndApproveStorage(page)
    await page.evaluate(() => { window.svgEditor.setConfig({ gridSnapping: false }) })
    await load(page, markup)
    await select(page)
    const [before, drawnBefore] = [await attributes(page), await outlines(page)]
    await resize(page)
    const [after, drawnAfter] = [await attributes(page), await outlines(page)]
    expect(after[0]![3], 'the font size changed').not.toBe(before[0]![3])
    for (let cycle = 1; cycle <= 3; cycle++) {
      await undo(page)
      expect(await attributes(page), `undo ${cycle}`).toEqual(before)
      await expectDrawn(page, drawnBefore, `undo ${cycle}`)
      await redo(page)
      expect(await attributes(page), `redo ${cycle}`).toEqual(after)
      await expectDrawn(page, drawnAfter, `redo ${cycle}`)
    }
  })
}
