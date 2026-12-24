import { test, expect } from './fixtures.js'
import { setSvgSource, visitAndApproveStorage } from './helpers.js'
import type { Page } from '@playwright/test'

const SOURCE = `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg">
  <g class="layer">
    <title>Layer 1</title>
    <path id="tri" d="m100,100l100,0l-100,60z" fill="#ff0000"/>
    <path id="moved" d="m100,100l100,0l-100,60z" fill="#0000ff" transform="translate(200 150)"/>
  </g>
</svg>`

/** The path's first three corners in drawing coordinates, its own transform applied. */
async function corners (page: Page, id: string): Promise<Array<[number, number]>> {
  return page.evaluate((id) => {
    const path = document.getElementById(id) as unknown as SVGPathElement
    const matrix = path.transform.baseVal.consolidate()?.matrix
    const side = 100
    const slope = Math.hypot(100, 60)
    return [0, side, side + slope].map((length): [number, number] => {
      let point: DOMPoint = path.getPointAtLength(length)
      if (matrix) point = point.matrixTransform(matrix)
      return [Math.round(point.x), Math.round(point.y)]
    })
  }, id)
}

async function select (page: Page, id: string) {
  await page.evaluate((id) => {
    window.svgEditor.svgCanvas.selectOnly([document.getElementById(id)!], true)
  }, id)
}

test.describe('Flip buttons', () => {
  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
    await setSvgSource(page, SOURCE)
  })

  test('flip horizontal mirrors left to right only, and undoes', async ({ page }) => {
    await select(page, 'tri')
    await page.locator('#tool_flip_h').click()
    expect(await corners(page, 'tri')).toEqual([[200, 100], [100, 100], [200, 160]])
    await page.locator('#tool_undo').click()
    expect(await corners(page, 'tri')).toEqual([[100, 100], [200, 100], [100, 160]])
  })

  test('flip vertical mirrors top to bottom only, and undoes', async ({ page }) => {
    await select(page, 'tri')
    await page.locator('#tool_flip_v').click()
    expect(await corners(page, 'tri')).toEqual([[100, 160], [200, 160], [100, 100]])
    await page.locator('#tool_undo').click()
    expect(await corners(page, 'tri')).toEqual([[100, 100], [200, 100], [100, 160]])
  })

  test('an element with a transform flips in place', async ({ page }) => {
    await select(page, 'moved')
    await page.locator('#tool_flip_v').click()
    expect(await corners(page, 'moved')).toEqual([[300, 310], [400, 310], [300, 250]])
  })
})
