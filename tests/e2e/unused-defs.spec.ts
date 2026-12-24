import { test, expect } from './fixtures.js'
import { visitAndApproveStorage } from './helpers.js'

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
