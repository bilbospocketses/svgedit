import { test, expect } from './fixtures.js'
import { setSnapping } from './box-helpers.js'
import { openDrawing } from './draw-helpers.js'
import { startEditor } from './file-helpers.js'
import type { Page } from '@playwright/test'

// Fitting a page that fits already makes no undo step, and what could be redone stays.

const saved = (page: Page) => page.evaluate(() => window.svgEditor.svgCanvas.getSvgString())
const history = (page: Page) => page.evaluate(() => {
  const { undoMgr } = window.svgEditor.svgCanvas
  return [undoMgr.getUndoStackSize(), undoMgr.getRedoStackSize()]
})
/** Another edit, taken back again, so that there is something to redo. */
const editAndUndo = (page: Page) => page.evaluate(() => {
  const { svgCanvas } = window.svgEditor
  svgCanvas.changeSelectedAttribute('fill', '#aaaa00', [document.getElementById('other')!])
  svgCanvas.undoMgr.undo()
  window.svgEditor.markSaved()
})

test.beforeEach(async ({ page, baseURL }) => {
  await startEditor(page, 'without file handles', baseURL!)
  await setSnapping(page, false)
})

for (const [width, height] of [[640, 480], [203, 117], [100.5, 33.3]] as const) {
  test(`a page of ${width} x ${height} has that size in the file at every zoom`, async ({ page }) => {
    const wrong = await page.evaluate(([width, height]) => {
      const { svgCanvas } = window.svgEditor
      svgCanvas.setSvgString(`<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg"><g class="layer"><title>Layer 1</title></g></svg>`)
      const wrong: string[] = []
      for (let percent = 10; percent <= 400; percent += 3) {
        svgCanvas.setCurrentZoom(percent / 100)
        window.svgEditor.updateCanvas(true)
        const { w, h } = svgCanvas.getResolution()
        const size = /<svg width="([^"]*)" height="([^"]*)"/.exec(svgCanvas.getSvgString())!.slice(1).join(' x ')
        if (size !== `${width} x ${height}` || w !== width || h !== height) wrong.push(`${percent} %: ${size}`)
      }
      return wrong
    }, [width, height] as const)
    expect(wrong).toEqual([])
  })
}

test('an emptied drawing has the size of a new page, before and after the canvas is drawn anew', async ({ page }) => {
  const sizes = await page.evaluate(() => {
    const { svgCanvas } = window.svgEditor
    svgCanvas.setSvgString('<svg width="300" height="200" xmlns="http://www.w3.org/2000/svg"><g class="layer"><title>Layer 1</title></g></svg>')
    svgCanvas.clear()
    const read = () => /<svg width="([^"]*)" height="([^"]*)"/.exec(svgCanvas.getSvgString())!.slice(1).join(' x ')
    const first = read()
    window.svgEditor.updateCanvas(true)
    return [first, read()]
  })
  expect(sizes).toEqual(['640 x 480', '640 x 480'])
})

for (const zoom of [31, 40, 70, 100]) {
  test(`"Fit to content" pressed again at ${zoom} %`, async ({ page }) => {
    await openDrawing(page, '<rect id="other" x="40.3" y="40.7" width="61.4" height="47.2" fill="#aa0000"/><circle id="b" cx="240" cy="200" r="33"/>')
    await page.evaluate((zoom) => {
      window.svgEditor.svgCanvas.setCurrentZoom(zoom / 100)
      window.svgEditor.updateCanvas(true)
    }, zoom)
    const before = await saved(page)
    const fit = () => page.evaluate(() => { window.svgEditor.svgCanvas.setResolution('fit', 0) })
    await fit()
    const fitted = await saved(page)
    expect(fitted, 'the first time').not.toBe(before)
    await editAndUndo(page)
    expect(await history(page)).toEqual([1, 1])
    await fit()
    expect(await saved(page), 'the file').toBe(fitted)
    expect(await history(page), 'to undo and to redo').toEqual([1, 1])
    expect(await page.evaluate(() => window.svgEditor.showSaveWarning), 'counts as changed').toBe(false)
    await page.locator('#tool_undo').click()
    expect(await saved(page), 'Undo of the first').toBe(before)
    await page.locator('#tool_redo').click()
    expect(await saved(page), 'Redo of the first').toBe(fitted)
  })
}
