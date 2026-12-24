import { test, expect } from './fixtures.js'
import { visitAndApproveStorage } from './helpers.js'

// The undo handler picks its refresh by command type. These run against the built
// editor, where a bundler may rename classes, so the type must not come from one.
test.describe('Undo refreshes editor state', () => {
  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
  })

  test('undoing and redoing a canvas resize restores the stored canvas size', async ({ page }) => {
    const sizes = await page.evaluate(() => {
      const { svgCanvas } = window.svgEditor
      const size = () => [svgCanvas.contentW, svgCanvas.contentH]
      const before = size()
      svgCanvas.setResolution(before[0]! + 160, before[1]! + 120)
      const resized = size()
      svgCanvas.undoMgr.undo()
      const undone = size()
      svgCanvas.undoMgr.redo()
      return { before, resized, undone, redone: size() }
    })
    expect(sizes.resized).not.toEqual(sizes.before)
    expect(sizes.undone).toEqual(sizes.before)
    expect(sizes.redone).toEqual(sizes.resized)
  })

  test('undoing a new layer drops it from the layer list', async ({ page }) => {
    const counts = await page.evaluate(() => {
      const { svgCanvas } = window.svgEditor
      const count = () => svgCanvas.getCurrentDrawing().getNumLayers()
      const before = count()
      svgCanvas.createLayer('Second')
      const added = count()
      svgCanvas.undoMgr.undo()
      return { before, added, undone: count() }
    })
    expect(counts.added).toBe(counts.before + 1)
    expect(counts.undone).toBe(counts.before)
  })
})
