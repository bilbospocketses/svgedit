import { test, expect } from './fixtures.js'
import { dragOnCanvas, drawnColor, setSvgSource, visitAndApproveStorage } from './helpers.js'
import { dialogBox } from './file-helpers.js'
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
      if (button === cancel) await dialogBox(page).getByRole('button', { name: 'Throw away' }).click()
      await expect(text).toBeHidden()
      await expect(page.locator('#svgcontent #applied')).toHaveCount(button === save ? 1 : 0)
    }
  })
}

test.describe('A source with an error in it', () => {
  const WRONG = SOURCE.replace('id="applied"', 'id="applied')
  const text = (page: Page) => page.locator('#svg_source_textarea')
  const button = (page: Page, name: string) => dialogBox(page).getByRole('button', { name, exact: true })

  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
    await setSvgSource(page, SOURCE.replace('applied', 'before'))
    await expect(page.locator('#svgcontent #before')).toHaveCount(1)
    await setSvgSource(page, WRONG)
    await expect(dialogBox(page).locator('dialog')).toBeVisible()
  })

  test('is told of, and Throw away keeps the drawing as it was', async ({ page }) => {
    expect(await dialogBox(page).evaluate(question => question.textContent)).toBe(
      'There is an error in the SVG source, so it cannot be used. Throw away your changes and keep the drawing as it was?')
    expect(await dialogBox(page).getByRole('button').allTextContents()).toEqual(['Throw away', 'Keep editing'])
    await button(page, 'Throw away').click()
    await expect(text(page)).toBeHidden()
    await expect(page.locator('#svgcontent #before')).toHaveCount(1)
    await page.locator('#tool_source').click()
    await expect(text(page)).toHaveValue(/id="before"/)
  })

  const WAYS: Record<string, (page: Page) => Promise<void>> = {
    'Keep editing': page => button(page, 'Keep editing').click(),
    Escape: page => page.keyboard.press('Escape'),
    'Tab, Tab, Escape': async (page) => { for (const key of ['Tab', 'Tab', 'Escape']) await page.keyboard.press(key) }
  }
  for (const [name, answer] of Object.entries(WAYS)) {
    test(`stays after ${name}, and can be mended`, async ({ page }) => {
      await answer(page)
      await expect(dialogBox(page)).toHaveCount(0)
      await expect(text(page)).toBeVisible()
      await expect(text(page)).toHaveValue(WRONG)
      await text(page).fill(SOURCE)
      await page.locator('#tool_source_save').click()
      await expect(text(page)).toBeHidden()
      await expect(page.locator('#svgcontent #applied')).toHaveCount(1)
    })
  }
})

test.describe('A source that was typed in', () => {
  const TYPED = SOURCE.replace('applied', 'typed')
  const text = (page: Page) => page.locator('#svg_source_textarea')
  const box = (page: Page) => page.locator('#tool_source_dynamic')
  const button = (page: Page, name: string) => dialogBox(page).getByRole('button', { name, exact: true })
  const isDynamic = (page: Page) => page.evaluate(() => window.svgEditor.configObj.curConfig.dynamicOutput)

  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
    await setSvgSource(page, SOURCE)
    await expect(page.locator('#svgcontent #applied')).toHaveCount(1)
    await page.locator('#tool_source').click()
    await expect(text(page)).toBeFocused()
    await expect(text(page)).toHaveValue(/id="applied"/)
  })

  async function expectQuestion (page: Page) {
    await expect(dialogBox(page).locator('dialog')).toBeVisible()
    expect(await dialogBox(page).evaluate(question => question.textContent)).toBe('Throw away your changes to the SVG source?')
    expect(await dialogBox(page).getByRole('button').allTextContents()).toEqual(['Throw away', 'Keep editing'])
  }

  /** The editor has closed it, without a question. On Escape the browser does so first, and it can come back. */
  async function expectClosed (page: Page) {
    await expect(page.locator('#se-svg-editor-dialog')).toHaveAttribute('dialog', 'close')
    await expect(text(page)).toBeHidden()
    await expect(dialogBox(page)).toHaveCount(0)
  }

  const CLOSES: Record<string, (page: Page) => Promise<void>> = {
    Cancel: page => page.locator('#tool_source_cancel').click(),
    Escape: page => page.keyboard.press('Escape')
  }
  const KEEPS: Record<string, (page: Page) => Promise<void>> = {
    'Keep editing': page => button(page, 'Keep editing').click(),
    Escape: page => page.keyboard.press('Escape')
  }

  for (const [name, close] of Object.entries(CLOSES)) {
    test(`is asked about by ${name}, and Throw away closes it`, async ({ page }) => {
      await text(page).fill(TYPED)
      await close(page)
      await expectQuestion(page)
      await button(page, 'Throw away').click()
      await expect(text(page)).toBeHidden()
      await expect(dialogBox(page)).toHaveCount(0)
      await expect(page.locator('#svgcontent #applied')).toHaveCount(1)
      await page.locator('#tool_source').click()
      await expect(text(page)).toHaveValue(/id="applied"/)
    })

    for (const [answer, keep] of Object.entries(KEEPS)) {
      test(`stays after ${name} and then ${answer}, each time, and can be applied`, async ({ page }) => {
        await text(page).fill(TYPED)
        // After some Escapes in a row, the browser closes the window whatever the page says, or closes both at once.
        for (let time = 1; time < 6; time++) {
          await close(page)
          await expectQuestion(page)
          await expect(text(page), `behind question ${time}`).toBeVisible()
          await keep(page)
          await expect(dialogBox(page), `after question ${time}`).toHaveCount(0)
          await expect(text(page), `after question ${time}`).toBeVisible()
          await expect(text(page), `after question ${time}`).toHaveValue(TYPED)
        }
        await page.locator('#tool_source_save').click()
        await expect(text(page)).toBeHidden()
        await expect(page.locator('#svgcontent #typed')).toHaveCount(1)
        await expect(dialogBox(page)).toHaveCount(0)
      })
    }

    test(`is not asked about by ${name} when nothing was typed`, async ({ page }) => {
      await close(page)
      await expectClosed(page)
    })
  }

  test('goes on where it was typed after Escape and then Escape', async ({ page }) => {
    const long = TYPED.replace('</g>', Array.from({ length: 200 }, (_, i) => `<g id="more${i}"/>\n`).join('') + '</g>')
    await text(page).fill(long)
    const caret = long.indexOf('<g id="more120"')
    await text(page).evaluate((element, caret) => { (element as HTMLTextAreaElement).setSelectionRange(caret, caret) }, caret)
    // The next key scrolls to the caret.
    await page.keyboard.press('Shift+ArrowRight')
    await page.keyboard.press('ArrowLeft')
    const where = await text(page).evaluate((element) => (element as HTMLTextAreaElement).scrollTop)
    expect(where).toBeGreaterThan(0)
    await page.keyboard.press('Escape')
    await expectQuestion(page)
    await page.keyboard.press('Escape')
    await expect(dialogBox(page)).toHaveCount(0)
    await expect(text(page)).toBeFocused()
    expect(await text(page).evaluate((element) => (element as HTMLTextAreaElement).scrollTop)).toBe(where)
    await page.keyboard.type('<!--here-->')
    await expect(text(page)).toHaveValue(long.slice(0, caret) + '<!--here-->' + long.slice(caret))
  })

  test('is asked about by "Toggle dynamic size", and Throw away writes the source anew', async ({ page }) => {
    await text(page).fill(TYPED)
    await box(page).click()
    await expectQuestion(page)
    await expect(text(page)).toHaveValue(TYPED)
    await button(page, 'Throw away').click()
    await expect(text(page)).toHaveValue(/id="applied"/)
    await expect(text(page)).toHaveValue(/^<svg viewBox=/)
    await expect(box(page)).toBeChecked()
    expect(await isDynamic(page)).toBe(true)
  })

  for (const [answer, keep] of Object.entries(KEEPS)) {
    test(`stays after "Toggle dynamic size" and then ${answer}, and so does the box`, async ({ page }) => {
      await box(page).click()
      await expect(text(page)).toHaveValue(/^<svg viewBox=/)
      for (const isOn of [true, false]) {
        await text(page).fill(TYPED)
        await box(page).click()
        await expectQuestion(page)
        await keep(page)
        await expect(dialogBox(page)).toHaveCount(0)
        await expect(box(page)).toBeChecked({ checked: isOn })
        expect(await isDynamic(page)).toBe(isOn)
        await expect(text(page)).toHaveValue(TYPED)
        // Now with the box the other way.
        await box(page).click()
        await button(page, 'Throw away').click()
        await expect(box(page)).toBeChecked({ checked: !isOn })
        await expect(text(page)).toHaveValue(/id="applied"/)
      }
    })
  }

  test('is not asked about by "Toggle dynamic size" when nothing was typed', async ({ page }) => {
    await box(page).click()
    await expect(text(page)).toHaveValue(/^<svg viewBox=/)
    await box(page).click()
    await expect(text(page)).toHaveValue(/width="640"/)
    await expect(box(page)).not.toBeChecked()
    await expect(dialogBox(page)).toHaveCount(0)
    await page.keyboard.press('Escape')
    await expectClosed(page)
  })
})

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
