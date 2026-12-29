import { test, expect } from './fixtures.js'
import { setSnapping } from './box-helpers.js'
import { visitAndApproveStorage } from './helpers.js'
import type { Page } from '@playwright/test'

// Every drag but a move ends at the edge of the canvas. The button then comes up over a panel, and
// that is no click there.

const middleOf = async (page: Page, selector: string) => {
  const { x, y, width, height } = (await page.locator(selector).boundingBox())!
  return [x + width / 2, y + height / 2] as const
}

const currentLayer = (page: Page) =>
  page.evaluate(() => window.svgEditor.svgCanvas.getCurrentDrawing().getCurrentLayerName())

const LOWER = '#layerlist tr.layer:has-text("Lower") td.layername'

/** Each with where the drag begins, from the middle of the shape or on a grip. */
const DRAGS: Record<string, (page: Page) => Promise<readonly [number, number]>> = {
  'the resize of a shape': page => middleOf(page, '#selectorGrip_resize_e'),
  'the turn of a shape': page => middleOf(page, '#selectorGrip_rotate'),
  'the move of a shape': page => middleOf(page, '#t'),
  'a rubber band': async (page) => {
    const [x, y] = await middleOf(page, '#t')
    return [x, y + 90]
  },
  'a rectangle that is being drawn': async (page) => {
    const [x, y] = await middleOf(page, '#t')
    await page.evaluate(() => { window.svgEditor.leftPanel.clickRect() })
    return [x, y + 90]
  }
}

test.describe('Letting go over the names of the layers', () => {
  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
    await setSnapping(page, false)
    await page.locator('div#sidepanel_handle').first().click()
    await page.waitForSelector('#layer_new', { state: 'visible' })
    await page.evaluate(() => {
      const { svgCanvas, layersPanel } = window.svgEditor
      svgCanvas.setSvgString(`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480">
        <g class="layer"><title>Lower</title></g>
        <g class="layer"><title>Upper</title><rect id="t" x="400" y="150" width="100" height="40" fill="#ff0000"/></g></svg>`)
      layersPanel.populateLayers()
      window.svgEditor.updateCanvas()
      svgCanvas.selectOnly([document.getElementById('t')!], true)
    })
    await page.waitForSelector(LOWER, { state: 'visible' })
  })

  for (const [name, begin] of Object.entries(DRAGS)) {
    test(`${name} keeps the layer`, async ({ page }) => {
      expect(await currentLayer(page)).toBe('Upper')
      const [x, y] = await begin(page)
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + 20, y + 5, { steps: 3 })
      await page.mouse.move(...await middleOf(page, LOWER), { steps: 12 })
      // A panel for a selected shape comes and goes on the way, which moves the names.
      await page.mouse.move(...await middleOf(page, LOWER))
      await page.mouse.up()
      expect(await currentLayer(page), 'after the drag').toBe('Upper')
      await page.mouse.click(...await middleOf(page, LOWER))
      expect(await currentLayer(page), 'after a click on the name').toBe('Lower')
    })
  }

  test('a rectangle that is being drawn, and that Ctrl+Z ends, keeps the layer', async ({ page }) => {
    await page.mouse.move(...await DRAGS['a rectangle that is being drawn']!(page))
    const [x, y] = await middleOf(page, '#t')
    await page.mouse.down()
    await page.mouse.move(x + 20, y + 95, { steps: 3 })
    const rects = () => page.locator('#svgcontent rect').count()
    expect(await rects(), 'the rectangle is being drawn').toBe(2)
    await page.keyboard.press('Control+z')
    expect(await rects(), 'Ctrl+Z ends it and takes it back').toBe(1)
    await page.mouse.move(...await middleOf(page, LOWER), { steps: 12 })
    await page.mouse.move(...await middleOf(page, LOWER))
    await page.mouse.up()
    expect(await currentLayer(page), 'after the release').toBe('Upper')
    await page.mouse.click(...await middleOf(page, LOWER))
    expect(await currentLayer(page), 'after a click on the name').toBe('Lower')
  })
})
