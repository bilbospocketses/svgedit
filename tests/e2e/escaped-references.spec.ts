import { test, expect } from './fixtures.js'
import { setSvgSource, visitAndApproveStorage } from './helpers.js'
import type { Page } from '@playwright/test'

// A def's id can hold characters that a reference has to escape or percent-encode.
const FILLS: [id: string, fill: string][] = [
  ['a b', 'url(#a%20b)'], ['c:d', 'url(#c\\:d)'], ['e f', "url('#e f')"], ['g%h', 'url(#g%25h)'], ['i%20j', 'url(#i%2520j)']
]
const GREEN = [0, 170, 0]

// Each gradient differs, so that the editor cannot swap in an equal one.
const defs = FILLS.map(([id], i) =>
  `<linearGradient id="${id}" x1="0.${i + 1}"><stop offset="0" stop-color="#00aa00"/><stop offset="1" stop-color="#00aa00"/></linearGradient>`).join('')
const file = (shapes: string): string => '<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg">' +
  `<defs>${defs}</defs><g class="layer"><title>Layer 1</title>${shapes}</g></svg>`

/** The color drawn at the center of an element. */
const drawnColor = async (page: Page, selector: string): Promise<number[]> => {
  const box = (await page.locator(selector).boundingBox())!
  const clip = { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2), width: 1, height: 1 }
  const png = (await page.screenshot({ clip })).toString('base64')
  return page.evaluate(async (png) => {
    const image = new Image()
    image.src = 'data:image/png;base64,' + png
    await image.decode()
    const context = document.createElement('canvas').getContext('2d')!
    context.drawImage(image, 0, 0)
    return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3)
  }, png)
}

test.describe('Escaped and percent-encoded references', () => {
  test.beforeEach(async ({ page }) => { await visitAndApproveStorage(page) })

  for (const [id, fill] of FILLS) {
    test(`an imported shape keeps its fill: ${fill}`, async ({ page }) => {
      await page.evaluate((source) => {
        const { svgCanvas } = window.svgEditor
        svgCanvas.importSvgString(source)
        svgCanvas.clearSelection()
      }, file(`<rect width="640" height="480" fill="${fill}"/>`))
      expect(await drawnColor(page, '#svgcontent use')).toEqual(GREEN)
    })

    test(`the picker shows the gradient, and OK keeps it: ${fill}`, async ({ page }) => {
      await setSvgSource(page, file(`<rect id="r" x="100" y="100" width="100" height="100" fill="${fill}"/>`))
      expect(await drawnColor(page, '#r')).toEqual(GREEN)
      await page.evaluate(() => {
        window.svgEditor.svgCanvas.selectOnly([document.getElementById('r')!], true)
      })
      await page.locator('#fill_color #picker').click()
      const shown = await page.locator('se-gradient-editor se-gradient-stop')
        .evaluateAll((stops) => stops.map((stop) => (stop as unknown as { color: string }).color))
      expect(shown).toEqual(['#00aa00', '#00aa00'])

      await page.locator('se-gradient-editor .buttons input').first().click()
      await page.evaluate(() => { window.svgEditor.svgCanvas.clearSelection() })
      expect(await drawnColor(page, '#r')).toEqual(GREEN)
      const used = await page.evaluate(() => {
        const { svgCanvas } = window.svgEditor
        svgCanvas.getSvgString()
        return [...document.querySelectorAll('#svgcontent linearGradient')].map((grad) => grad.id)
      })
      expect(used).toEqual([id])
    })
  }
})
