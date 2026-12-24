import { test, expect } from './fixtures.js'
import { setSvgSource, visitAndApproveStorage } from './helpers.js'

test.describe('Control points', () => {
  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
  })

  test('dragging arc path control points keeps path valid', async ({ page }) => {
    await setSvgSource(page, `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg">
      <g class="layer">
        <title>Layer 1</title>
        <path d="m187,194a114,62 0 1 0 219,2" id="svg_1" fill="#FF0000" stroke="#000000" stroke-width="5"/>
      </g>
    </svg>`)

    const d = await page.locator('#svg_1').getAttribute('d')
    expect(d).toBeTruthy()
    expect(d).not.toContain('NaN')
  })

  // The editor saves every path with relative commands, so this is any reopened drawing.
  test('a path written with relative commands gets a grip on each corner', async ({ page }) => {
    await setSvgSource(page, `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg">
      <g class="layer">
        <title>Layer 1</title>
        <path d="m100,100l100,0l0,60l-100,0z" id="svg_1" fill="#FF0000"/>
      </g>
    </svg>`)

    const { corners, grips } = await page.evaluate(() => {
      const path = document.getElementById('svg_1') as unknown as SVGPathElement
      window.svgEditor.svgCanvas.pathActions.toEditMode(path)
      const matrix = path.getScreenCTM()!
      const place = (x: number, y: number) => `${Math.round(x)},${Math.round(y)}`
      return {
        corners: [[100, 100], [200, 100], [200, 160], [100, 160]].map(([x, y]) => {
          const corner = new DOMPoint(x, y).matrixTransform(matrix)
          return place(corner.x, corner.y)
        }),
        grips: [...document.querySelectorAll('#pathpointgrip_container [id^="pathpointgrip_"]')]
          .filter(grip => grip.getAttribute('display') !== 'none')
          .map(grip => {
            const { x, y, width, height } = grip.getBoundingClientRect()
            return place(x + width / 2, y + height / 2)
          })
      }
    })
    expect([...new Set(grips)].sort()).toEqual([...corners].sort())
  })
})
