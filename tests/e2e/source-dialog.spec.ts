import { test, expect } from './fixtures.js'
import { dragOnCanvas, drawnColor, setSvgSource, visitAndApproveStorage } from './helpers.js'
import type { Page } from '@playwright/test'

const SOURCE = `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg">
  <g class="layer"><title>Layer 1</title><rect id="applied" width="50" height="50"/></g>
</svg>`

/** Ways a button's label can need a second line: a wider font, or less room. */
const SQUEEZES: Record<string, (page: Page) => Promise<void>> = {
  'the letters are wide': (page) => page.locator('se-svg-source-editor-dialog').evaluate((dialog) => {
    const style = document.createElement('style')
    style.textContent = 'button { letter-spacing: 5px }'
    dialog.shadowRoot!.append(style)
  }),
  'the window is narrow': (page) => page.setViewportSize({ width: 400, height: 720 })
}

for (const [name, squeeze] of Object.entries(SQUEEZES)) {
  test(`the source dialog's buttons stay clear of the text when ${name}`, async ({ page }) => {
    await visitAndApproveStorage(page)
    const text = page.locator('#svg_source_textarea')
    const save = page.locator('#tool_source_save')
    const cancel = page.locator('#tool_source_cancel')
    const size = page.viewportSize()!

    for (const button of [cancel, save]) {
      await page.setViewportSize(size)
      await page.locator('#tool_source').click()
      await expect(text).toBeVisible()
      await squeeze(page)
      const top = (await text.boundingBox())!.y
      const [saveBox, cancelBox] = [(await save.boundingBox())!, (await cancel.boundingBox())!]
      // The save label is the longer one. If it still fits on one line, this shows nothing.
      const lines = await save.evaluate((element) => {
        const range = document.createRange()
        range.selectNodeContents(element)
        return new Set([...range.getClientRects()].map(({ y }) => Math.round(y))).size
      })
      expect(lines).toBeGreaterThan(1)
      expect(saveBox.y + saveBox.height).toBeLessThanOrEqual(top)
      expect(cancelBox.y + cancelBox.height).toBeLessThanOrEqual(top)

      await text.fill(SOURCE)
      await button.click()
      await expect(text).toBeHidden()
      await expect(page.locator('#svgcontent #applied')).toHaveCount(button === save ? 1 : 0)
    }
  })
}

test.describe('Undo of a source edit', () => {
  const GRADIENT = '<linearGradient id="g"><stop offset="0" stop-color="#00aa00"/></linearGradient>'
  const drawing = (id: string, size: number, layer: string, fill: string): string =>
    `<svg width="${size}" height="${size}" xmlns="http://www.w3.org/2000/svg"><defs>${GRADIENT}</defs>
  <g class="layer"><title>${layer}</title><rect id="${id}" x="20" y="20" width="50" height="50" fill="${fill}"/></g>
</svg>`
  const GREEN = [0, 170, 0]

  /** What the source dialog shows, which is what a save writes. */
  const savedShapes = async (page: Page): Promise<string[]> => {
    await page.locator('#tool_source').click()
    const text = await page.locator('#svg_source_textarea').inputValue()
    await page.locator('#tool_source_cancel').click()
    return [...text.matchAll(/<rect[^>]* id="(\w+)"/g)].map(([, id]) => id!)
  }
  const shownShapes = (page: Page): Promise<string[]> =>
    page.locator('#svgcontent .layer rect').evaluateAll((shapes) => shapes.map((shape) => shape.id))
  const expectShapes = async (page: Page, ids: string[]): Promise<void> => {
    expect(await shownShapes(page)).toEqual(ids)
    expect(await savedShapes(page)).toEqual(ids)
  }
  /** The page's own size in the drawing and on screen, and the layers in the panel. */
  const editorState = (page: Page) => page.evaluate(() => {
    const { svgCanvas } = window.svgEditor
    const box = (id: string): number => Number(document.getElementById(id)!.getAttribute('width')) / svgCanvas.getZoom()
    return {
      size: [svgCanvas.contentW, svgCanvas.contentH],
      shown: [box('svgcontent'), box('canvasBackground')],
      layers: [...document.querySelectorAll('#layerlist td.layername')].map((cell) => cell.textContent)
    }
  })

  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
    await setSvgSource(page, drawing('first', 300, 'One', 'url(#g)'))
  })

  test('a save after it, and after redo, writes the drawing on screen', async ({ page }) => {
    const first = await editorState(page)
    expect(first).toEqual({ size: [300, 300], shown: [300, 300], layers: ['One'] })
    await setSvgSource(page, drawing('second', 400, 'Two', '#ff0000'))
    await setSvgSource(page, drawing('third', 500, 'Three', '#ff0000'))
    const undo = page.locator('#tool_undo')
    const redo = page.locator('#tool_redo')
    await undo.click()
    await expectShapes(page, ['second'])
    await undo.click()
    await expectShapes(page, ['first'])
    expect(await editorState(page)).toEqual(first)
    expect(await drawnColor(page, '#first')).toEqual(GREEN)
    await redo.click()
    await expectShapes(page, ['second'])
    expect(await editorState(page)).toEqual({ size: [400, 400], shown: [400, 400], layers: ['Two'] })
    await redo.click()
    await expectShapes(page, ['third'])
  })

  test('a shape drawn after it is saved with the drawing on screen, and can be undone', async ({ page }) => {
    await setSvgSource(page, drawing('second', 300, 'Two', '#ff0000'))
    await page.locator('#tool_undo').click()
    await page.locator('#tools_rect').click()
    const box = (await page.locator('#first').boundingBox())!
    const root = (await page.locator('#svgroot').boundingBox())!
    const [x, y] = [box.x - root.x, box.y - root.y]
    await dragOnCanvas(page, { x: x + 80, y: y + 80 }, { x: x + 140, y: y + 140 })
    await expect(page.locator('#svgcontent .layer rect')).toHaveCount(2)
    // The shape gets its undo step once it has faded in.
    await expect.poll(() => page.evaluate(() => window.svgEditor.svgCanvas.undoMgr.getNextUndoCommandText()),
      { message: 'HUNG: the drawn shape never got an undo step', timeout: 120_000 }).toBe('Create rect')
    const [, drawn] = await shownShapes(page)
    await expectShapes(page, ['first', drawn!])
    await page.locator('#tool_undo').click()
    await expectShapes(page, ['first'])
    await page.locator('#tool_redo').click()
    await expectShapes(page, ['first', drawn!])
  })

  test('undoing further brings a deleted shape back painted, also after a save', async ({ page }) => {
    await page.evaluate(() => {
      const { svgCanvas } = window.svgEditor
      svgCanvas.selectOnly([document.getElementById('first')!], true)
      svgCanvas.deleteSelectedElements()
    })
    await expectShapes(page, [])
    await setSvgSource(page, drawing('second', 300, 'Two', '#ff0000'))
    await page.locator('#tool_undo').click()
    await page.locator('#tool_undo').click()
    await expectShapes(page, ['first'])
    expect(await drawnColor(page, '#first')).toEqual(GREEN)
  })
})
