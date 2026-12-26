import { test, expect } from './fixtures.js'
import { drawnColor, setSvgSource, visitAndApproveStorage } from './helpers.js'

const SOURCE = `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg" filter="url(#onRoot)">
  <defs>
    <filter id="onRoot"><feGaussianBlur stdDeviation="1"/></filter>
    <linearGradient id="base"><stop offset="0" stop-color="#ff0000"/></linearGradient>
    <linearGradient id="used" href="#base"/>
    <symbol id="holder"><radialGradient id="held"><stop offset="0" stop-color="#00ff00"/></radialGradient></symbol>
    <linearGradient id="chain1"><stop offset="0" stop-color="#0000ff"/></linearGradient>
    <linearGradient id="chain2" href="#chain1"/>
    <linearGradient id="chain3" href="#chain2"/>
  </defs>
  <g class="layer">
    <title>Layer 1</title>
    <rect x="10" y="10" width="50" height="50" fill="url(#used)" stroke="url(#held)"/>
  </g>
</svg>`

test('undoing a delete after viewing the source brings back everything the shape needs', async ({ page }) => {
  await visitAndApproveStorage(page)
  await setSvgSource(page, `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="base"><stop offset="0" stop-color="#ff0000"/></linearGradient>
    <linearGradient id="grad" href="#base"/>
    <symbol id="sym"><rect width="50" height="50" fill="url(#grad)"/></symbol>
  </defs>
  <g class="layer">
    <title>Layer 1</title>
    <use id="shape" href="#sym"/>
  </g>
</svg>`)
  await page.evaluate(() => {
    const { svgCanvas } = window.svgEditor
    svgCanvas.selectOnly([document.getElementById('shape')!], true)
    svgCanvas.deleteSelectedElements()
  })
  await page.locator('#tool_source').click()
  await expect(page.locator('#svg_source_textarea')).toBeVisible()
  await page.locator('#tool_source_cancel').click()
  await expect(page.locator('#svgcontent #sym')).toHaveCount(0)

  await page.locator('#tool_undo').click()
  for (const id of ['shape', 'sym', 'grad', 'base']) await expect(page.locator(`#svgcontent #${id}`)).toHaveCount(1)
  const width = await page.locator('#shape').evaluate((use) => (use as unknown as SVGGraphicsElement).getBBox().width)
  expect(width).toBe(50)
})

test('saving keeps defs whose references are escaped or percent-encoded', async ({ page }) => {
  await visitAndApproveStorage(page)
  const refs: [id: string, fill: string][] = [
    ['a:b', 'url(#a\\:b)'], ['c d', 'url(#c%20d)'], ['e f', "url('#e%20f')"], ['g:h', 'url("#g\\:h")'], ['i%j', 'url(#i%25j)']
  ]
  const defs = refs.map(([id]) => `<linearGradient id="${id}"><stop offset="0" stop-color="#ff0000"/></linearGradient>`).join('')
  const shapes = refs.map(([, fill], i) => `<rect x="${i * 60}" y="0" width="50" height="50" fill="${fill.replaceAll('"', '&quot;')}"/>`).join('')
  await setSvgSource(page, '<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg">' +
    `<defs>${defs}<linearGradient id="unused"/><linearGradient id="k l"/></defs>` +
    `<g class="layer"><title>Layer 1</title>${shapes}</g></svg>`)
  await page.evaluate(() => window.svgEditor.svgCanvas.getSvgString())
  const left = await page.locator('#svgcontent linearGradient').evaluateAll((grads) => grads.map((grad) => grad.id))
  expect(left).toEqual(refs.map(([id]) => id))
})

test('an imported file with a nested svg is still drawn after a save', async ({ page }) => {
  await visitAndApproveStorage(page)
  await page.evaluate(() => {
    const { svgCanvas } = window.svgEditor
    svgCanvas.importSvgString('<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg">' +
      '<svg viewBox="0 0 4 3" width="640" height="480"><rect width="4" height="3" fill="#ff0000"/></svg></svg>')
    svgCanvas.clearSelection()
  })
  expect(await drawnColor(page, '#svgcontent use')).toEqual([255, 0, 0])
  const before = (await page.locator('#svgcontent use').boundingBox())!
  await page.evaluate(() => window.svgEditor.svgCanvas.getSvgString())
  expect(await page.locator('#svgcontent use').boundingBox()).toEqual(before)
  expect(await drawnColor(page, '#svgcontent use')).toEqual([255, 0, 0])
})

test('saving drops the defs nothing uses and keeps the rest', async ({ page }) => {
  await visitAndApproveStorage(page)
  const saved = await page.evaluate((source) => {
    const { svgCanvas } = window.svgEditor
    svgCanvas.setSvgString(source)
    return svgCanvas.getSvgString()
  }, SOURCE)
  const ids = [...saved.matchAll(/<(?:filter|linearGradient|radialGradient|symbol)[^>]* id="([^"]+)"/g)].map(([, id]) => id)
  expect(ids).toEqual(['onRoot', 'base', 'used', 'holder', 'held'])
})
