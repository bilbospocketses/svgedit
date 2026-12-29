import { test, expect } from './fixtures.js'
import { clickCanvas, setSvgSource, visitAndApproveStorage } from './helpers.js'

const SAMPLE_SVG = `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg">
   <g class="layer">
    <title>Layer 1</title>
    <circle cx="100" cy="100" r="50" fill="#FF0000" id="testCircle" stroke="#000000" stroke-width="5"/>
   </g>
  </svg>`

test.describe('Clipboard', () => {
  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
    await setSvgSource(page, SAMPLE_SVG)
    await expect(page.locator('#testCircle')).toBeVisible()
  })

  test('copy, paste, cut and delete shapes', async ({ page }) => {
    await page.locator('#testCircle').click({ button: 'right' })
    await page.locator('#cmenu_canvas a[href="#copy"]').click()

    await clickCanvas(page, { x: 200, y: 200 })
    await page.locator('#svgroot').click({ position: { x: 200, y: 200 }, button: 'right' })
    await page.locator('#cmenu_canvas a[href="#paste"]').click()

    await expect(page.locator('#svg_1')).toBeVisible()
    await expect(page.locator('#svg_2')).toHaveCount(0)

    await page.locator('#testCircle').click({ button: 'right' })
    await page.locator('#cmenu_canvas a[href="#cut"]').click()
    await expect(page.locator('#testCircle')).toHaveCount(0)
    await expect(page.locator('#svg_1')).toBeVisible()

    await page.locator('#svgroot').click({ position: { x: 240, y: 240 }, button: 'right' })
    await page.locator('#cmenu_canvas a[href="#paste"]').click()
    await expect(page.locator('#svg_2')).toBeVisible()

    await page.locator('#svg_2').click({ button: 'right' })
    await page.locator('#cmenu_canvas a[href="#delete"]').click()
    await page.locator('#svg_1').click({ button: 'right' })
    await page.locator('#cmenu_canvas a[href="#delete"]').click()
    await expect(page.locator('#svg_1')).toHaveCount(0)
    await expect(page.locator('#svg_2')).toHaveCount(0)
  })

  for (const way of ['a click', 'Enter']) {
    test(`the menu closes after ${way} on Copy, Paste and Delete, and after Delete the shape is gone`, async ({ page }) => {
      const menu = page.locator('#cmenu_canvas')
      const pick = async (entry: string, position?: { x: number, y: number }) => {
        if (position) await page.locator('#svgroot').click({ position, button: 'right' })
        else await page.locator('#testCircle').click({ button: 'right' })
        await expect(menu).toBeVisible()
        const link = menu.locator(`a[href="#${entry}"]`)
        if (way === 'Enter') {
          await link.focus()
          await page.keyboard.press('Enter')
        } else await link.click()
        await expect(menu, `after ${entry}`).toBeHidden()
      }
      await pick('copy')
      await clickCanvas(page, { x: 200, y: 200 })
      await pick('paste', { x: 200, y: 200 })
      await expect(page.locator('#svg_1')).toBeVisible()
      await clickCanvas(page, { x: 20, y: 20 })
      await pick('delete')
      await expect(page.locator('#testCircle')).toHaveCount(0)
    })
  }
})
