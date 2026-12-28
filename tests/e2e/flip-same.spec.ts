import { test, expect } from './fixtures.js'
import { setSnapping } from './box-helpers.js'
import { openDrawing } from './draw-helpers.js'
import { startEditor } from './file-helpers.js'
import type { Page } from '@playwright/test'

// A flip that leaves the picture as it is makes no undo step, and what could be redone stays.

const history = (page: Page) => page.evaluate(() => {
  const { undoMgr } = window.svgEditor.svgCanvas
  return [undoMgr.getUndoStackSize(), undoMgr.getRedoStackSize()]
})
const saved = (page: Page) => page.evaluate(() => window.svgEditor.svgCanvas.getSvgString())
const GRADIENT = '<linearGradient id="gradient"><stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#0000ff"/></linearGradient>'

/** Opens a drawing with the shape `t` and another one, whose change is undone: so there is one step to redo. */
async function start (page: Page, shape: string) {
  await openDrawing(page, `${shape}<rect id="other" x="300" y="200" width="60" height="40" fill="#aa0000"/>`)
  await page.evaluate(() => {
    const { svgCanvas } = window.svgEditor
    svgCanvas.changeSelectedAttribute('fill', '#aaaa00', [document.getElementById('other')!])
    svgCanvas.undoMgr.undo()
    window.svgEditor.markSaved()
  })
}
async function flip (page: Page, axis: string) {
  await page.evaluate(() => { window.svgEditor.svgCanvas.selectOnly([document.getElementById('t')!], true) })
  await page.locator(`#tool_flip_${axis}`).click()
}

test.beforeEach(async ({ page, baseURL }) => {
  await startEditor(page, 'without file handles', baseURL!)
  await setSnapping(page, false)
})

const SAME: Record<string, string> = {
  'a circle': '<circle id="t" cx="150.1" cy="130.7" r="33.3"/>',
  'a turned circle': '<circle id="t" cx="150.1" cy="130.7" r="33.3" transform="rotate(30 100 100)"/>',
  'an ellipse': '<ellipse id="t" cx="150.1" cy="130.7" rx="33.3" ry="20"/>',
  'a rectangle': '<rect id="t" x="60.1" y="60.30" width="70.7" height="40.4" rx="5"/>',
  'a rectangle without an x': '<rect id="t" width="70" height="40"/>',
  'a rectangle turned by a right angle': '<rect id="t" x="100" y="100" width="70" height="40" transform="rotate(90 135 120)"/>',
  'a rectangle that is moved and stretched': '<rect id="t" x="60" y="60" width="70" height="40" transform="matrix(1.3 0 0 0.8 10 40)"/>',
  'a square on its corner': '<rect id="t" x="100" y="100" width="60" height="60" transform="rotate(45 130 130)"/>'
}
for (const [name, shape] of Object.entries(SAME)) {
  test(`a flip of ${name} changes nothing and keeps what can be redone`, async ({ page }) => {
    await start(page, shape)
    const outerHTML = () => page.locator('#t').evaluate(element => element.outerHTML)
    const before = await outerHTML()
    for (const axis of ['h', 'v']) {
      await flip(page, axis)
      expect.soft(await outerHTML(), `flip ${axis}`).toBe(before)
      expect(await history(page), `flip ${axis}: to undo and to redo`).toEqual([0, 1])
      expect(await page.evaluate(() => window.svgEditor.showSaveWarning), `flip ${axis}: counts as changed`).toBe(false)
    }
    await page.locator('#tool_redo').click()
    await expect(page.locator('#other')).toHaveAttribute('fill', '#aaaa00')
  })
}

test('a level line changes nothing with a flip from top to bottom', async ({ page }) => {
  await start(page, '<line id="t" x1="100.1" y1="100.7" x2="190" y2="100.7" stroke="#000000" stroke-width="6"/>')
  await flip(page, 'v')
  expect(await history(page)).toEqual([0, 1])
})

const DIFFERENT: Record<string, string> = {
  'a circle with a gradient': `<defs>${GRADIENT}</defs><circle id="t" cx="150" cy="130" r="33" fill="url(#gradient)"/>`,
  'a circle whose group has a gradient': `<defs>${GRADIENT}</defs><g fill="url(#gradient)"><circle id="t" cx="150" cy="130" r="33"/></g>`,
  'a rectangle with a gradient named by URL()': `<defs>${GRADIENT}</defs><rect id="t" x="60" y="60" width="70" height="40" fill="URL(#gradient)"/>`,
  'a rectangle with a gradient named with an escape': `<defs>${GRADIENT}</defs><rect id="t" x="60" y="60" width="70" height="40" fill="u\\72l(#gradient)"/>`,
  'a rectangle with a gradient named with blanks and quotes': `<defs>${GRADIENT}</defs><rect id="t" x="60" y="60" width="70" height="40" fill=" url( '#gradient' )"/>`,
  'a turned rectangle': '<rect id="t" x="60" y="60" width="70" height="40" transform="rotate(30 95 80)"/>',
  'a turned square': '<rect id="t" x="60" y="60" width="60" height="60" transform="rotate(30 90 90)"/>',
  'a turned ellipse': '<ellipse id="t" cx="150" cy="130" rx="33" ry="20" transform="rotate(30 150 130)"/>',
  'a slanted circle': '<circle id="t" cx="150" cy="130" r="33" transform="matrix(1 0 0.5 1 0 0)"/>',
  'a rectangle in a turned group': '<g transform="rotate(30 95 80)"><rect id="t" x="60" y="60" width="70" height="40"/></g>'
}
for (const [name, shape] of Object.entries(DIFFERENT)) {
  test(`a flip of ${name} is a step`, async ({ page }) => {
    await start(page, shape)
    const before = await saved(page)
    await flip(page, 'h')
    expect(await history(page)).toEqual([1, 0])
    const flipped = await saved(page)
    expect(flipped).not.toBe(before)
    await page.locator('#tool_undo').click()
    expect(await saved(page), 'Undo').toBe(before)
    await page.locator('#tool_redo').click()
    expect(await saved(page), 'Redo').toBe(flipped)
  })
}

test('a flip of a circle together with a line is a step for the line alone', async ({ page }) => {
  await start(page, `${SAME['a circle']}<line id="line" x1="300" y1="100" x2="360" y2="160" stroke="#000000"/>`)
  const before = await saved(page)
  await page.evaluate(() => {
    const { svgCanvas } = window.svgEditor
    svgCanvas.selectOnly([document.getElementById('t')!, document.getElementById('line')!], true)
    svgCanvas.flipSelectedElements(-1, 1)
  })
  expect(await history(page)).toEqual([1, 0])
  expect(await page.evaluate(() => window.svgEditor.svgCanvas.undoMgr.undoStack[0]!.elements().map(({ id }) => id))).toEqual(['line'])
  await page.locator('#tool_undo').click()
  expect(await saved(page)).toBe(before)
})
