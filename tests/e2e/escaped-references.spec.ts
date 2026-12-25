import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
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

  // What each drawing asks the other server for. It may have the image, and nothing else.
  const DRAWINGS: Record<string, (other: string) => string> = {
    'a <style>': (other) => [
      `@im<g>x</g>port "${other}/1.css";`, `@im <!--c--> port "${other}/2.css";`, `@im <![CDATA[port "${other}/3.css";]]>`,
      `.s{mask:u<g>x</g>rl(${other}/4.svg#x)}`, `.s{filter:u <!--c--> rl(${other}/5.svg#x)}`
    ].map((css) => `<style>${css}</style>`).join('') + '<rect class="s" width="9" height="9"/>',
    'an attribute': (other) => '<style>path{--a: ;}</style>' +
      ['clip-path', 'fill', 'filter', 'marker-end', 'marker-mid', 'marker-start', 'mask', 'stroke'].flatMap((attr) => [
        `env(safe-area-inset-top, 'url(&quot;#') url(${other}/${attr}-1.svg#x)`,
        `var(--a, 'url(&quot;#') url(${other}/${attr}-2.svg#x)`
      ].map((value) => `<path d="M0,0L9,9L0,9L5,0" ${attr}="${value}"/>`)).join('')
  }
  for (const [holder, draw] of Object.entries(DRAWINGS)) {
    for (const way of ['opening', 'importing'] as const) {
      test(`${way} a drawing asks another server for no file that ${holder} names`, async ({ page }) => {
        const asked: string[] = []
        const server = createServer((request, response) => {
          asked.push(request.url!)
          response.setHeader('access-control-allow-origin', '*')
          response.setHeader('content-type', request.url!.endsWith('.css') ? 'text/css' : 'image/svg+xml')
          response.end(request.url!.endsWith('.css') ? '' : '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>')
        })
        await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
        try {
          const other = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
          const source = file(`${draw(other)}<image width="9" height="9" href="${other}/allowed.svg"/>`)
          if (way === 'opening') await setSvgSource(page, source)
          else await page.evaluate((source) => { window.svgEditor.svgCanvas.importSvgString(source) }, source)
          await expect.poll(() => asked, { message: 'HUNG: the allowed image was never asked for', timeout: 120_000 }).toContain('/allowed.svg')
          // Browsers ask for a file at the latest when they draw what uses it.
          await page.evaluate(() => new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(resolve)) }))
          await page.waitForLoadState('networkidle')
          expect(new Set(asked)).toEqual(new Set(['/allowed.svg']))
        } finally {
          server.closeAllConnections()
          server.close()
        }
      })
    }
  }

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
