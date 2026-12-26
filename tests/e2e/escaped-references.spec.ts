import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test, expect } from './fixtures.js'
import { drawnColor, setSvgSource, visitAndApproveStorage } from './helpers.js'
import { inXml, isCssBlank, XML_BLANKS } from '../unit/helpers/referenceSpellings.js'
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

  for (const way of ['opening', 'importing'] as const) {
    test(`${way} a drawing reads the blanks in its references as the browser does`, async ({ page }) => {
      const asked: string[] = []
      const NAMES = ['clip-path', 'fill', 'filter', 'marker-end', 'mask', 'stroke']
      const DEFS = '<defs><clipPath id="clip-path"><rect width="30" height="30"/></clipPath><linearGradient id="fill"/><filter id="filter"/>' +
        '<marker id="marker-end"/><mask id="mask"/><linearGradient id="stroke"/></defs>'
      const shapes = XML_BLANKS.flatMap((char) => NAMES.flatMap((name) =>
        [`url(${inXml(char)}#${name})`, `url(\\20${inXml(char)}#${name})`].flatMap((value) => {
          const path = (attrs: string) => `<path data-kept="${isCssBlank(char) ? name : ''}" d="M0,0L9,9L0,9Z" ${attrs}/>`
          const rule = `r${char.charCodeAt(0)}-${name}`
          return [path(`${name}="${value}"`), path(`style="${name}:${value}"`), `<style>.${rule}{${name}:${value}}</style>${path(`class="${rule}"`)}`]
        })))
      const source = '<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg">' +
        `${DEFS}<g class="layer"><title>Layer 1</title>${shapes.join('')}</g></svg>`
      // An address with anything but plain characters in its path comes from the drawing, not from the editor.
      page.on('request', (request) => {
        if (/[^!-~]/.test(decodeURIComponent(new URL(request.url()).pathname))) asked.push(request.url())
      })
      if (way === 'opening') await setSvgSource(page, source)
      else await page.evaluate((source) => { window.svgEditor.svgCanvas.importSvgString(source) }, source)
      await expect(page.locator('#svgcontent [data-kept]')).toHaveCount(shapes.length)
      await page.evaluate(() => new Promise((resolve) => { requestAnimationFrame(() => requestAnimationFrame(resolve)) }))
      await page.waitForLoadState('networkidle')
      expect(asked).toEqual([])

      // The references with a blank of CSS name the parts of this drawing, whatever ids they have now.
      const wrong = await page.locator('#svgcontent [data-kept]').evaluateAll((paths) => paths.filter((path) => {
        const name = path.getAttribute('data-kept')!
        const rule = path.getAttribute('class') && path.previousElementSibling?.textContent
        const value = name ? path.getAttribute(name) ?? rule : path.getAttributeNames().map((attr) => path.getAttribute(attr)).join() + (rule ?? '')
        if (!name) return value!.includes('url(')
        const [, id] = /#([\w-]+)/.exec(value ?? '') ?? []
        const def = id ? document.getElementById(id) : null
        const tag = { 'clip-path': 'clipPath', fill: 'linearGradient', stroke: 'linearGradient', 'marker-end': 'marker' }[name] ?? name
        return def?.tagName !== tag
      }).map((path) => path.outerHTML))
      expect(wrong).toEqual([])
    })
  }

  test('a style with capitals and with a property twice is drawn as the browser draws it', async ({ page }) => {
    const STYLES = ['FILL:#00aa00', 'Fill:#ff0000;fill:#00aa00', 'fill:#ff0000;FILL:#00aa00', 'fill:#ff0000;opacity:1;fill:#00aa00']
    const source = file(STYLES.map((style, i) => `<rect id="r${i}" x="${i * 60 + 20}" y="100" width="40" height="40" style="${style}"/>`).join(''))
    // The same drawing beside the editor, which touches nothing in it.
    await page.evaluate((source) => {
      const frame = document.createElement('iframe')
      frame.id = 'as-the-browser'
      frame.srcdoc = source
      document.body.append(frame)
    }, source)
    const fills = page.frameLocator('#as-the-browser').locator('rect')
    await expect(fills).toHaveCount(STYLES.length)
    const wanted = await fills.evaluateAll((rects) => rects.map((rect) => getComputedStyle(rect).fill))
    expect(new Set(wanted)).toEqual(new Set(['rgb(0, 170, 0)']))
    await page.locator('#as-the-browser').evaluate((frame) => { frame.remove() })
    await setSvgSource(page, source)
    await expect(page.locator('#svgcontent rect')).toHaveCount(STYLES.length)
    expect(await page.locator('#svgcontent rect').evaluateAll((rects) => rects.map((rect) => getComputedStyle(rect).fill))).toEqual(wanted)
    for (const i of STYLES.keys()) expect(await drawnColor(page, `#svgcontent #r${i}`)).toEqual(GREEN)
  })

  const STYLED: Record<string, string> = {
    'a style attribute': '<rect width="640" height="480" style="fill:url(#c\\:d)"/>',
    'a quoted reference in a style attribute': "<rect width='640' height='480' style='fill:url(\"#e f\") red'/>",
    'a <style> rule': '<style>.a{fill:url(#a%20b)}.b{fill:#ff0000}</style><rect class="a" width="640" height="480"/>',
    'a quoted reference in a rule': '<style>.b{fill:#ff0000}.a{fill:url("#e f") red}</style><rect class="a" width="640" height="480"/>',
    'a rule for an element name': '<style>rect{fill:url(#c\\:d)}</style><rect width="640" height="480"/>'
  }
  for (const [name, shape] of Object.entries(STYLED)) {
    test(`a shape painted by ${name} is drawn after opening, after a save and after an import`, async ({ page }) => {
      const drawn = '#svgcontent rect'
      await setSvgSource(page, file(shape))
      expect(await drawnColor(page, drawn)).toEqual(GREEN)
      const saved = await page.evaluate(() => window.svgEditor.svgCanvas.getSvgString())
      await setSvgSource(page, saved)
      expect(await drawnColor(page, drawn)).toEqual(GREEN)

      await setSvgSource(page, file(''))
      await page.evaluate((source) => {
        const { svgCanvas } = window.svgEditor
        svgCanvas.importSvgString(source)
        svgCanvas.clearSelection()
      }, file(shape))
      expect(await drawnColor(page, '#svgcontent use')).toEqual(GREEN)
    })
  }

  test('a gradient in drawing units that an attribute and a rule name is drawn as in the file, also after a save', async ({ page }) => {
    const RED = [255, 0, 0]
    await setSvgSource(page, '<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg"><defs>' +
      '<linearGradient id="g" gradientUnits="userSpaceOnUse" x1="0" x2="600"><stop offset="0.25" stop-color="#ff0000"/>' +
      '<stop offset="0.25" stop-color="#00aa00"/></linearGradient></defs><style>.a{fill:url(#g)}</style><g class="layer"><title>Layer 1</title>' +
      '<rect id="plain" x="100" width="100" height="100" fill="url(#g)"/><rect id="ruled" class="a" x="400" width="100" height="100"/></g></svg>')
    // The color changes at 150: in the middle of the first shape, and left of the second.
    const drawn = async (): Promise<number[][]> =>
      [await drawnColor(page, '#plain', 0.2), await drawnColor(page, '#plain', 0.8), await drawnColor(page, '#ruled', 0.2), await drawnColor(page, '#ruled', 0.8)]
    expect(await drawn()).toEqual([RED, GREEN, GREEN, GREEN])
    await setSvgSource(page, await page.evaluate(() => window.svgEditor.svgCanvas.getSvgString()))
    expect(await drawn()).toEqual([RED, GREEN, GREEN, GREEN])
  })

  // Each one stands beside a reference to the drawing itself, which alone would stay.
  const REFUSED: ((outside: string) => string)[] = [
    (outside) => `url(${outside})`, (outside) => `url(#x) url(${outside})`, (outside) => `url(${outside}) url(#x)`,
    (outside) => `var(--a, 'url("#') url(${outside})`, (outside) => `url(#x) u\\72l("${outside}")`,
    (outside) => `/*url(#*/url(${outside})`, (outside) => `url(#x) image-set("${outside}" 1x)`,
    (outside) => `env(safe-area-inset-top, "url('#") url(${outside})`
  ]
  for (const way of ['opening', 'importing'] as const) {
    test(`${way} a drawing whose styles name its own parts asks another server for nothing`, async ({ page }) => {
      const asked: string[] = []
      const server = createServer((request, response) => {
        asked.push(request.url!)
        response.setHeader('access-control-allow-origin', '*')
        response.setHeader('content-type', 'image/svg+xml')
        response.end('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>')
      })
      await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
      try {
        const other = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
        const attrs = ['clip-path', 'fill', 'filter', 'marker-end', 'mask', 'stroke', 'cursor']
        const written = REFUSED.flatMap((write, i) => attrs.map((attr) => ({ attr, value: write(`${other}/${attr}-${i}.svg#x`) })))
        const shapes = written.map(({ attr, value }, i) => `<path class="s${i}" d="M0,0L9,9L0,9L5,0" style="fill:url(#c\\:d);${attr}:${value.replaceAll('"', '&quot;')}"/>`)
        const styles = [
          ...written.map(({ attr, value }, i) => `.s${i}{fill:url(#c\\:d);${attr}:${value}}`),
          `@import "${other}/1.css";.s0{fill:url(#c\\:d)}`, `.s0{fill:url(#c\\:d} .s1{mask:url(${other}/2.svg#x)}`,
          `.s0{fill:url("#c\n)} .s1{mask:url(${other}/3.svg#x)}`, `.s0::before{content:"url(#c} .s1{mask:url(${other}/4.svg#x)}`,
          `@font-face{font-family:x;src:url(${other}/5.woff)} .s0{fill:url(#c\\:d);font-family:x}`
        ].map((css) => `<style>path{--a: ;}</style><style>${css}</style>`)
        const source = file(`${styles.join('')}${shapes.join('')}<image width="9" height="9" href="${other}/allowed.svg"/>`)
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

test.describe('A gradient in drawing units that an attribute and a rule name', () => {
  const RED = [255, 0, 0]
  const SPLIT = [RED, GREEN]
  const stops = (at: number): string => `<stop offset="${at}" stop-color="#ff0000"/><stop offset="${at}" stop-color="#00aa00"/>`
  // The color changes at 150, in the middle of every shape at 100.
  const units = 'gradientUnits="userSpaceOnUse" x1="0" x2="600"'
  const drawing = (shapes: string, defs = `<linearGradient id="g" ${units}>${stops(0.25)}</linearGradient>`): string =>
    `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg"><defs>${defs}</defs><style>.a{fill:url(#g)}</style>` +
    `<g class="layer"><title>Layer 1</title>${shapes}<rect id="ruled" class="a" x="100" y="300" width="100" height="100"/></g></svg>`
  const PLAIN = '<rect id="plain" x="100" y="100" width="100" height="100" fill="url(#g)"/>'

  /** The colors just left and right of the middle of each shape. */
  const drawn = async (page: Page, ...selectors: string[]): Promise<number[][][]> => {
    const colors = []
    for (const selector of selectors) colors.push([await drawnColor(page, selector, 0.45), await drawnColor(page, selector, 0.55)])
    return colors
  }
  const gradients = (page: Page) => page.locator('#svgcontent linearGradient')
  const select = (page: Page, id: string): Promise<void> =>
    page.evaluate((id) => { window.svgEditor.svgCanvas.selectOnly([document.getElementById(id)!], true) }, id)
  const deselect = (page: Page): Promise<void> => page.evaluate(() => { window.svgEditor.svgCanvas.clearSelection() })
  const save = (page: Page): Promise<string> => page.evaluate(() => window.svgEditor.svgCanvas.getSvgString())

  test.beforeEach(async ({ page }) => { await visitAndApproveStorage(page) })

  const MOVES: [way: string, times: number, move: (page: Page) => Promise<void>][] = [
    ['moved from code', 1, (page) => page.evaluate(() => { window.svgEditor.svgCanvas.moveSelectedElements(40, 0) })],
    ['moved with the arrow keys', 4, (page) => page.keyboard.press('ArrowRight')]
  ]
  for (const [way, times, move] of MOVES) {
    test(`a shape ${way} takes its gradient along, and undo and a save keep it`, async ({ page }) => {
      await setSvgSource(page, drawing(PLAIN))
      expect(await drawn(page, '#plain', '#ruled')).toEqual([SPLIT, SPLIT])
      const x = () => page.locator('#plain').evaluate((shape) => shape.getBoundingClientRect().x)
      const start = await x()
      await select(page, 'plain')
      for (let i = 0; i < times; i++) await move(page)
      await expect.poll(x, { message: 'HUNG: the shape never got where the move ends', timeout: 120_000 }).toBeCloseTo(start + 40)
      await deselect(page)
      expect(await drawn(page, '#plain', '#ruled')).toEqual([SPLIT, SPLIT])

      for (let i = 0; i < times; i++) await page.locator('#tool_undo').click()
      expect(await x()).toBeCloseTo(start)
      expect(await drawn(page, '#plain', '#ruled')).toEqual([SPLIT, SPLIT])
      await page.locator('#tool_redo').click()
      expect(await x()).toBeGreaterThan(start)
      expect(await drawn(page, '#ruled')).toEqual([SPLIT])
      await setSvgSource(page, await save(page))
      expect(await drawn(page, '#ruled')).toEqual([SPLIT])
      await expect(gradients(page)).toHaveCount(2)
    })
  }

  const COPIES: Record<string, (page: Page) => Promise<void>> = {
    pasted: (page) => page.evaluate(() => {
      window.svgEditor.svgCanvas.copySelectedElements()
      window.svgEditor.svgCanvas.pasteElements('point', 400, 200)
    }),
    duplicated: async (page) => { await page.locator('#tool_clone').click() }
  }
  for (const [way, copy] of Object.entries(COPIES)) {
    test(`a shape that is ${way} has the gradient where the first one has it`, async ({ page }) => {
      await setSvgSource(page, drawing(PLAIN))
      await select(page, 'plain')
      await copy(page)
      await page.evaluate(() => { window.svgEditor.svgCanvas.getSelectedElements()[0]!.classList.add('copy') })
      await deselect(page)
      const all = ['.copy', '#ruled']
      expect(await page.locator('.copy').evaluate((shape) => shape.id)).not.toBe('plain')
      expect(await drawn(page, ...all)).toEqual([SPLIT, SPLIT])
      await setSvgSource(page, await save(page))
      expect(await drawn(page, ...all)).toEqual([SPLIT, SPLIT])
    })
  }

  test('opening and saving again adds no gradient', async ({ page }) => {
    await setSvgSource(page, drawing(PLAIN + '<circle id="ring" cx="350" cy="150" r="40" stroke="url(#g)" fill="url(#g)"/>'))
    await expect(gradients(page)).toHaveCount(3)
    const saved = await save(page)
    for (let i = 0; i < 2; i++) {
      await setSvgSource(page, await save(page))
      await expect(gradients(page)).toHaveCount(3)
      expect(await drawn(page, '#plain', '#ruled', '#ring')).toEqual([SPLIT, SPLIT, [GREEN, GREEN]])
      expect(await save(page)).toBe(saved)
    }
  })

  test('what a shape\'s own box cannot hold is drawn as in the file', async ({ page }) => {
    // A flat line has no box, the shapes of a group each have their own, and a percentage is one of the drawing.
    await setSvgSource(page, drawing(
      '<line id="flat" x1="100" y1="20" x2="200" y2="20" stroke-width="20" stroke="url(#g)"/>' +
      '<g fill="url(#g)"><rect id="first" x="100" y="50" width="100" height="40"/><rect id="second" x="140" y="100" width="100" height="40"/></g>' +
      '<rect id="percent" x="270" y="50" width="100" height="40" fill="url(#p)"/><rect class="p" width="9" height="9"/>',
      `<linearGradient id="g" ${units}>${stops(0.25)}</linearGradient>` +
      `<linearGradient id="p" gradientUnits="userSpaceOnUse" x1="0%" x2="100%">${stops(0.5)}</linearGradient>`
    ).replace('</style>', '.p{fill:url(#p)}</style>'))
    expect(await drawn(page, '#flat', '#first', '#second', '#percent', '#ruled')).toEqual([SPLIT, SPLIT, [GREEN, GREEN], SPLIT, SPLIT])
  })

  for (const css of ['.r{fill:url(#round)}', '']) {
    test(`a round gradient without a focus is drawn as in the file, ${css ? 'also when a rule names it' : 'when no rule names it'}`, async ({ page }) => {
      // Red within 50 of the middle of the shape, green outside.
      await setSvgSource(page, drawing('<rect id="round_shape" x="300" y="100" width="200" height="200" fill="url(#round)"/>',
        `<linearGradient id="g" ${units}>${stops(0.25)}</linearGradient>` +
        `<radialGradient id="round" gradientUnits="userSpaceOnUse" cx="400" cy="200" r="100">${stops(0.5)}</radialGradient>`
      ).replace('</style>', `${css}</style>`))
      const colors = []
      for (const [x, y] of [[0.3, 0.5], [0.7, 0.5], [0.5, 0.3], [0.5, 0.7], [0.2, 0.5], [0.8, 0.5]]) colors.push(await drawnColor(page, '#round_shape', x, y))
      expect(colors).toEqual([RED, RED, RED, RED, GREEN, GREEN])
    })
  }

  test('a gradient that takes its units from the one a rule names is drawn as in the file', async ({ page }) => {
    await setSvgSource(page, drawing(
      PLAIN.replace('#g', '#own') + '<rect id="own2" x="100" y="210" width="100" height="80" fill="url(#g)"/>',
      `<linearGradient id="base" gradientUnits="userSpaceOnUse" x1="-20" x2="580" gradientTransform="translate(20)">${stops(0.25)}</linearGradient>` +
      '<linearGradient id="g" href="#base" gradientUnits="userSpaceOnUse"/><linearGradient id="own" href="#g" gradientUnits="userSpaceOnUse"/>'
    ))
    expect(await drawn(page, '#plain', '#own2', '#ruled')).toEqual([SPLIT, SPLIT, SPLIT])
    await select(page, 'plain')
    await page.evaluate(() => { window.svgEditor.svgCanvas.moveSelectedElements(40, 0) })
    await deselect(page)
    expect(await drawn(page, '#plain', '#own2', '#ruled')).toEqual([SPLIT, SPLIT, SPLIT])
  })
})
