import { test, expect } from './fixtures.js'
import { drawnColor, setSvgSource, visitAndApproveStorage } from './helpers.js'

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

test.describe('Escaped and percent-encoded references', () => {
  test.beforeEach(async ({ page }) => { await visitAndApproveStorage(page) })

  test('a shape whose id needs encoding is drawn blurred', async ({ page }) => {
    await setSvgSource(page, file('<rect id="a) b" x="100" y="100" width="100" height="100" fill="#ff0000"/>'))
    const WHITE = [255, 255, 255]
    const shape = '#svgcontent rect'
    // Three pixels outside the left edge.
    expect(await drawnColor(page, shape, -0.03)).toEqual(WHITE)
    await page.evaluate(() => {
      const { svgCanvas } = window.svgEditor
      svgCanvas.selectOnly([document.getElementById('a) b')!])
      svgCanvas.setBlur(5, true)
      svgCanvas.clearSelection()
    })
    expect(await drawnColor(page, shape, -0.03)).not.toEqual(WHITE)
  })

  test('no spelling of url() makes the editor fetch another file', async ({ page, baseURL }) => {
    const outside: string[] = []
    page.on('request', (request) => { if (request.url().includes('/outside/')) outside.push(request.url()) })
    const urls = ['url', 'URL', 'u\\72l', '\\75 r\\6c ', '\\url', '\\u\\r\\l'].map((name, i) => `${name}(${baseURL}/outside/${i}.svg#x)`)
    const shapes = urls.flatMap((url) => ['fill', 'filter', 'mask'].flatMap((attr) =>
      [`<rect width="9" height="9" ${attr}="${url}"/>`, `<rect width="9" height="9" style="${attr}:${url}"/>`]))
    const styles = urls.map((url) => `<style>rect{fill:${url}}</style>`)
    await setSvgSource(page, file(shapes.join('') + styles.join('')))
    await expect(page.locator('#svgcontent rect')).toHaveCount(shapes.length)
    await page.waitForLoadState('networkidle')
    expect(await page.locator('#svgcontent').evaluate((root) => root.outerHTML)).not.toContain('/outside/')
    expect(outside).toEqual([])
  })

  test('a reference to another file next to other CSS makes the editor fetch nothing', async ({ page, baseURL }) => {
    const outside: string[] = []
    page.on('request', (request) => { if (request.url().includes('/outside/')) outside.push(request.url()) })
    const values = [
      (url: string) => `/**/url(${url})`, (url: string) => `/*url(#*/url(${url})`, (url: string) => `/*url("#*/url(${url})`,
      (url: string) => `blur(1px) url(${url})`, (url: string) => `image-set("${url}" 1x)`,
      (url: string) => `-webkit-image-set("${url}" 1x)`, (url: string) => `im\\61ge-set("${url}" 1x)`
    ]
    const shapes = ['clip-path', 'fill', 'filter', 'mask', 'stroke'].flatMap((attr) => values.flatMap((write, i) => {
      const value = write(`${baseURL}/outside/${attr}-${i}.svg#x`).replaceAll('"', '&quot;')
      return [`<rect width="9" height="9" ${attr}="${value}"/>`, `<rect width="9" height="9" style="${attr}:${value}"/>`]
    }))
    await setSvgSource(page, file(shapes.join('')))
    await expect(page.locator('#svgcontent rect')).toHaveCount(shapes.length)
    await page.waitForLoadState('networkidle')
    expect(outside).toEqual([])
    expect(await page.locator('#svgcontent').evaluate((root) => root.outerHTML)).not.toContain('/outside/')
  })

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
