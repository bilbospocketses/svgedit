import { test, expect } from './fixtures.js'
import { undoSize } from './box-helpers.js'
import { setSvgSource, visitAndApproveStorage } from './helpers.js'
import { redo, undo } from './outlines.js'

test.describe('Text tools', () => {
  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
  })

  test('creates and styles text', async ({ page }) => {
    await setSvgSource(page, `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg">
      <g class="layer">
        <title>Layer 1</title>
        <text id="svg_1" x="200" y="200">AB</text>
      </g>
    </svg>`)

    const firstText = page.locator('#svg_1')
    await expect(firstText).toBeVisible()

    await firstText.click()
    await page.locator('#tool_clone').click()
    await expect(page.locator('#svg_2')).toBeVisible()

    await firstText.click()
    await page.locator('#tool_bold').click()
    await page.locator('#tool_italic').click()
  })

  for (const [button, value] of [['underline', 'underline'], ['overline', 'overline'], ['linethrough', 'line-through']] as const) {
    for (const other of [null, value === 'underline' ? 'overline' : 'underline']) {
      test(`Undo and Redo put ${value} on a text and take it off${other ? `, and leave its ${other} alone` : ''}`, async ({ page }) => {
        await setSvgSource(page, `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg"><g class="layer"><title>Layer 1</title>
          <text id="t" x="200" y="200" font-size="40"${other ? ` text-decoration="${other}"` : ''}>AB</text></g></svg>`)
        const text = page.locator('#svgcontent #t')
        await expect(text).toBeVisible()
        await page.evaluate(() => { window.svgEditor.svgCanvas.undoMgr.resetUndoStack() })
        const look = () => text.getAttribute('text-decoration')
        const both = other ? `${other} ${value}` : value
        for (const [steps, before, after] of [[0, other, both], [1, both, other]] as const) {
          await text.click()
          await page.locator(`#tool_text_decoration_${button}`).click()
          expect(await look(), 'the button').toBe(after)
          expect(await undoSize(page), 'undo steps').toBe(steps + 1)
          await undo(page)
          expect(await look(), 'undo').toBe(before)
          await redo(page)
          expect(await look(), 'redo').toBe(after)
        }
        await undo(page, 2)
        expect(await look(), 'both undone').toBe(other)
      })
    }
  }
})
