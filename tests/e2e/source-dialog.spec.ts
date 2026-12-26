import { test, expect } from './fixtures.js'
import { visitAndApproveStorage } from './helpers.js'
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
