import { test, expect } from './fixtures.js'
import { drawing, openFile, saveFile, startEditor } from './file-helpers.js'
import { drawnColor, setRotationAngle, visitAndApproveStorage } from './helpers.js'
import { drag, load, pullGrip, redo, select, undo } from './outlines.js'
import type { Point } from './outlines.js'
import type { Page } from '@playwright/test'

/** Texts whose parts have places of their own, however deep they are. */
const TEXTS: Record<string, string> = {
  'a tspan in a tspan': '<tspan x="200" y="150">One<tspan id="deep" x="210" y="200">Two</tspan></tspan>',
  'a tspan in a link': '<tspan x="200" y="150">One</tspan><a href="https://example.com"><tspan id="deep" x="210" y="200">Two</tspan></a>',
  'a link in a tspan': '<tspan x="200" y="150">One<a href="https://example.com"><tspan id="deep" x="210" y="200">Two</tspan></a></tspan>',
  'a deep tspan with only a y': '<tspan x="200" y="150">One<tspan id="deep" y="200">Two</tspan></tspan>',
  'a deep tspan that places each letter': '<tspan x="200" y="150">One<tspan id="deep" x="210 250 300" y="200 205">Two</tspan></tspan>',
  'a deep tspan with a size of its own': '<tspan x="200" y="150">One<tspan id="deep" x="210" y="200" font-size="0.5em">Two</tspan></tspan>',
  'a deep tspan with a size from around it': '<tspan x="200" y="150" font-size="50%">One<tspan id="deep" x="210" y="200">Two</tspan></tspan>',
  'a deep tspan moved on by lengths': '<tspan x="200" y="150">One<tspan id="deep" x="210" dx="10 5" dy="50">Two</tspan></tspan>',
  'a text that places each letter': 'One<tspan id="deep" x="210" y="200">Two</tspan>'
}

const textWith = (name: string, parts: string, transform: string): string => {
  const x = name === 'a text that places each letter' ? '200 240 290' : '200'
  return `<text id="t" x="${x}" y="150" font-size="40" fill="#ff0000" transform="${transform}">${parts}</text>`
}

/** Where each letter starts and ends, in drawing coordinates. */
const letters = (page: Page): Promise<Point[]> => page.locator('#t').evaluate((element) => {
  const text = element as unknown as SVGTextElement
  const matrix = (text.closest('g.layer') as SVGGElement).getScreenCTM()!.inverse().multiply(text.getScreenCTM()!)
  return Array.from({ length: text.getNumberOfChars() }, (_, i) => [text.getStartPositionOfChar(i), text.getEndPositionOfChar(i)])
    .flat()
    .map((point): [number, number] => {
      const { x, y } = new DOMPoint(point.x, point.y).matrixTransform(matrix)
      return [x, y]
    })
})

const farthest = (actual: Point[], expected: Point[]): number => {
  expect(actual).toHaveLength(expected.length)
  return Math.max(...actual.map(([x, y], i) => Math.hypot(x - expected[i]![0], y - expected[i]![1])))
}

/** Undo and Redo, twice, draw each letter where it was before and after the change. */
async function expectHistory (page: Page, steps: number, before: Point[], after: Point[], say: (label: string) => string, off = 0.01) {
  for (const cycle of [1, 2]) {
    await undo(page, steps)
    expect(farthest(await letters(page), before), say(`undo ${cycle}`)).toBeLessThan(off)
    await redo(page, steps)
    expect(farthest(await letters(page), after), say(`redo ${cycle}`)).toBeLessThan(off)
  }
}

test.describe('A text with parts inside other parts', () => {
  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
    await page.evaluate(() => { window.svgEditor.setConfig({ gridSnapping: false }) })
  })

  for (const [name, parts] of Object.entries(TEXTS)) {
    test(`${name} moves along`, async ({ page }) => {
      for (const transform of ['', 'rotate(20 250 170)']) {
        for (const [how, move] of Object.entries({
          'arrow keys': async () => {
            for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight')
            for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowDown')
          },
          align: () => page.evaluate(() => { window.svgEditor.svgCanvas.alignSelectedElements('left', 'page') }),
          drag: () => drag(page)
        })) {
          const say = (label: string) => `${name}, ${transform || 'no transform'}, ${how}: ${label}`
          await load(page, textWith(name, parts, transform))
          await select(page)
          const start = await letters(page)
          await move()
          const now = await letters(page)
          const [dx, dy] = [now[0]![0] - start[0]![0], now[0]![1] - start[0]![1]]
          expect(Math.hypot(dx, dy), say('it moved')).toBeGreaterThan(4)
          expect(farthest(now, start.map(([x, y]): Point => [x + dx, y + dy])), say('all of it by as much')).toBeLessThan(0.5)
          await expectHistory(page, how === 'arrow keys' ? 12 : 1, start, now, say)
        }
      }
    })

    test(`${name} grows along`, async ({ page }) => {
      await load(page, textWith(name, parts, 'rotate(20 250 170)'))
      await select(page)
      const half = await page.locator('#t').evaluate((text): Point => {
        const { width, height } = (text as unknown as SVGTextElement).getBBox()
        return [width / 2, height / 2]
      })
      const start = await letters(page)
      await pullGrip(page, 'se', half)
      const pulled = await letters(page)
      expect(farthest(pulled, start), 'it was resized').toBeGreaterThan(20)
      await page.mouse.up()
      const now = await letters(page)
      expect(farthest(now, pulled), 'letting go').toBeLessThan(2)
      await expectHistory(page, 1, start, now, label => label)
    })
  }
})

/** Texts whose letters have places in units of the font, for the size of the very element that names them. */
const IN_FONT_UNITS: Record<string, string> = {
  'its own size': '<text id="t" x="5em 6em 8em" y="4em 4.5em" font-size="40">One<tspan x="10em 13em" y="10em" font-size="20">Two</tspan></text>',
  'a size from around it': '<g font-size="30"><text id="t" x="7em 9em 10em" y="5em">One<tspan x="7em 8em" y="7em">Two</tspan></text></g>',
  'no size anywhere': '<text id="t" x="12em 14em 16em" y="10em">One<tspan x="12em 15em" y="13em">Two</tspan></text>',
  'one place for all its letters': '<text id="t" x="5em" y="4em" font-size="40">One<tspan x="5em" y="5em">Two</tspan></text>',
  'the height of an x': '<text id="t" x="10ex 13ex 16ex" y="8ex" font-size="40">One<tspan x="20ex 25ex" y="22ex" font-size="20">Two</tspan></text>',
  'parts in parts and a link': '<text id="t" x="5em" y="4em" font-size="40">One<tspan x="5em" y="5em" font-size="0.5em">Two<tspan x="7em 9em" y="8em" ' +
    'font-size="150%">Three</tspan></tspan><a href="#t" font-size="25"><tspan x="8em 9em" y="7em">Four</tspan></a></text>',
  'units that only some browsers read here': '<text id="t" x="12rem 14rem" y="9rem" font-size="40">One<tspan x="8ch 12ch" y="7em">Two</tspan></text>',
  'a mix of units': '<text id="t" x="200 7em 60mm" y="150 4em" font-size="40">One<tspan x="30% 6em" y="6em">Two</tspan></text>'
}

/** Firefox writes a matrix with fewer digits than it draws with, so redo can be off by some hundredths. */
const MATRIX_DIGITS = 0.1

test.describe('A text whose letters have places in units of the font', () => {
  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
    await page.evaluate(() => { window.svgEditor.setConfig({ gridSnapping: false }) })
  })

  const withTransform = (markup: string, transform: string) => transform ? markup.replace('id="t"', `id="t" transform="${transform}"`) : markup
  /** The attributes that give places and sizes, as written. */
  const written = (page: Page) => page.locator('#t').evaluate((text) => [text, ...text.querySelectorAll('*')].map((part) =>
    ['x', 'y', 'dx', 'dy', 'font-size', 'transform'].map((name) => part.getAttribute(name))))

  for (const [name, markup] of Object.entries(IN_FONT_UNITS)) {
    for (const transform of ['', 'rotate(20 250 170)']) {
      const turned = transform ? ', turned' : ''
      test(`moves with them: ${name}${turned}`, async ({ page }) => {
        for (const [how, steps, move] of [
          ['arrow keys', 2, async () => {
            await page.keyboard.press('ArrowRight')
            await page.keyboard.press('ArrowDown')
          }],
          ['drag', 1, () => drag(page)],
          ['drag, then an arrow key', 2, async () => {
            await drag(page)
            await page.keyboard.press('ArrowRight')
          }]
        ] as const) {
          const say = (label: string) => `${how}: ${label}`
          await load(page, withTransform(markup, transform))
          await select(page)
          const [start, before] = [await letters(page), await written(page)]
          await move()
          const now = await letters(page)
          const [dx, dy] = [now[0]![0] - start[0]![0], now[0]![1] - start[0]![1]]
          expect(Math.hypot(dx, dy), say('it moved')).toBeGreaterThan(1)
          expect(Math.hypot(dx, dy), say('it moved by no more than it was')).toBeLessThan(60)
          expect(farthest(now, start.map(([x, y]): Point => [x + dx, y + dy])), say('all of it by as much')).toBeLessThan(0.1)
          await expectHistory(page, steps, start, now, say, MATRIX_DIGITS)
          await undo(page, steps)
          expect(await written(page), say('undo writes what was there')).toEqual(before)
        }
      })

      test(`grows with them: ${name}${turned}`, async ({ page }) => {
        await load(page, withTransform(markup, transform))
        await select(page)
        const [start, before] = [await letters(page), await written(page)]
        const half = await page.locator('#t').evaluate((text): Point => {
          const { width, height } = (text as unknown as SVGTextElement).getBBox()
          return [width / 2, height / 2]
        })
        await pullGrip(page, 'se', half)
        const pulled = await letters(page)
        expect(farthest(pulled, start), 'it was resized').toBeGreaterThan(20)
        // At the edge of the canvas a resize ends by itself.
        expect(await page.evaluate(() => window.svgEditor.svgCanvas.getStarted()), 'the button is still down on the canvas').toBe(true)
        await page.mouse.up()
        const resized = await letters(page)
        expect(farthest(resized, pulled), 'letting go').toBeLessThan(2)
        await page.keyboard.press('ArrowRight')
        const now = await letters(page)
        const zoom = await page.evaluate(() => window.svgEditor.svgCanvas.getZoom())
        expect(farthest(now, resized.map(([x, y]): Point => [x + 1 / zoom, y])), 'an arrow key after it').toBeLessThan(MATRIX_DIGITS)
        await expectHistory(page, 2, start, now, label => label, MATRIX_DIGITS)
        await undo(page, 2)
        expect(await written(page), 'undo writes what was there').toEqual(before)
      })
    }
  }
})

test.describe('A drawing that names no font and no text color', () => {
  const WAY = 'with file handles'

  test.beforeEach(async ({ page, baseURL }) => {
    await startEditor(page, WAY, baseURL!)
    await page.evaluate(() => { window.svgEditor.setConfig({ gridSnapping: false }) })
  })

  /** Opens a file by itself, in a page without the editor. */
  async function openAlone (page: Page, text: string) {
    const alone = await page.context().newPage()
    await alone.route('**/alone.svg', (route) => route.fulfill({ contentType: 'image/svg+xml', body: text }))
    await alone.goto('/alone.svg')
    return alone
  }

  /** The corners of the text's own box, and where each of its letters starts and ends. */
  const drawn = async (page: Page): Promise<Point[]> => {
    const corners = await page.locator('#t').evaluate((text): Point[] => {
      const { x, y, width, height } = (text as unknown as SVGTextElement).getBBox()
      return [[x, y], [x + width, y + height]]
    })
    return [...corners, ...await letters(page)]
  }

  for (const [name, markup] of Object.entries({
    'a text in em': '<text id="t" x="12em" y="10em">One</text>',
    'a text in ex': '<text id="t" x="12ex" y="10ex">One</text>',
    'a tspan in em': '<text id="t"><tspan x="12em" y="10em">Two</tspan></text>',
    'a tspan in ex': '<text id="t"><tspan x="12ex" y="10ex">Two</tspan></text>'
  })) {
    test(`${name} stands where its file has it, before and after an arrow key and in the saved file`, async ({ page }) => {
      const file = drawing(markup)
      const start = await drawn(await openAlone(page, file))
      await openFile(page, WAY, 'words.svg', file)
      expect.soft(farthest(await drawn(page), start), 'opened in the editor').toBeLessThan(0.1)

      await select(page)
      await page.keyboard.press('ArrowRight')
      const zoom = await page.evaluate(() => window.svgEditor.svgCanvas.getZoom())
      const moved = start.map(([x, y]): Point => [x + 1 / zoom, y])
      expect.soft(farthest(await drawn(page), moved), 'moved in the editor').toBeLessThan(0.1)

      const saved = await saveFile(page, WAY, 'words.svg')
      expect.soft(farthest(await drawn(await openAlone(page, saved.text)), moved), 'the saved file').toBeLessThan(0.1)
    })
  }

  for (const theme of ['light', 'dark']) {
    test(`looks as in its file in the ${theme} theme`, async ({ page }) => {
      const file = drawing('<text id="t" x="100" y="60">One</text><rect id="color" x="50" y="100" width="60" height="60" fill="currentColor"/>' +
        '<foreignObject x="50" y="200" width="200" height="60"><div xmlns="http://www.w3.org/1999/xhtml" id="html">Two</div></foreignObject>')
      const look = (page: Page) => page.evaluate(() => ['t', 'color', 'html'].map((id) => {
        const { color, fill, fontFamily, fontSize, fontStyle, fontWeight, lineHeight } = getComputedStyle(document.getElementById(id)!)
        return { id, color, fill, fontFamily, fontSize, fontStyle, fontWeight, lineHeight }
      }))
      await page.evaluate((theme) => { document.documentElement.setAttribute('data-theme', theme) }, theme)
      await openFile(page, WAY, 'words.svg', file)
      expect(await look(page)).toEqual(await look(await openAlone(page, file)))
      await page.bringToFront()
      expect(await drawnColor(page, '#color')).toEqual([0, 0, 0])
    })
  }
})

test.describe('A text with fewer places than letters', () => {
  /** How many places each part has, for x and y. A tilt has to give each letter both. */
  const places = (page: Page) => page.locator('#t').evaluate((text) => [text, ...text.querySelectorAll('tspan')].map((part) =>
    ['x', 'y'].map((name) => part.getAttribute(name)?.split(/[\s,]+/).length ?? 0)))

  const LISTS = [
    '', 'rotate(20 250 170)', 'rotate(-90 250 170)', 'translate(40 30) rotate(20 250 170)', 'rotate(20 250 170) translate(40 30)', 'skewX(30)', 'skewY(-40) translate(5 5)',
    'rotate(20 250 170) skewX(60)', 'skewX(20) rotate(35)', 'matrix(0.9 0.4 -0.7 1.1 90 -40)', 'matrix(-1 0 0 1 541 0)', 'matrix(-1 0.2 0.3 1 500 0) rotate(20 250 170)',
    'rotate(20 250 170) matrix(1 0.3 0.6 1 0 0)', 'scale(1.5 0.6) rotate(20 250 170)', 'skewX(25) translate(200 150) scale(1.2 0.7) translate(-200 -150)',
    'rotate(20 250 170) translate(200 150) scale(1.2 0.7) translate(-200 -150)', 'rotate(20 250 170) rotate(15) scale(0.8)'
  ]
  const text = (transform: string) => '<text id="t" x="200 240" y="150 155 160" font-size="30" fill="#ff0000"' +
    `${transform && ` transform="${transform}"`}>One<tspan y="200 205">Two<tspan x="230">Three</tspan></tspan></text>`

  test('never meets a tilt in the editor, whatever its transforms and whatever is done to it', async ({ page }) => {
    await visitAndApproveStorage(page)
    await page.evaluate(() => { window.svgEditor.setConfig({ gridSnapping: false }) })
    const keys = async () => {
      await page.keyboard.press('ArrowRight')
      await page.keyboard.press('ArrowDown')
    }
    const resize = async () => {
      await pullGrip(page, 'se', [25, 15])
      await page.mouse.up()
    }
    const EDITS: Record<string, () => Promise<unknown>> = {
      'arrow keys': keys,
      resize: async () => {
        await resize()
        await keys()
      },
      drag: async () => {
        await drag(page)
        await keys()
        await resize()
      },
      'a new angle': async () => {
        await setRotationAngle(page, 33)
        await keys()
        await resize()
      },
      flip: async () => {
        await page.locator('#tool_flip_h').click()
        await keys()
        await resize()
        await page.locator('#tool_flip_v').click()
        await keys()
      },
      align: () => page.evaluate(() => { window.svgEditor.svgCanvas.alignSelectedElements('left', 'page') }),
      'a turned group and out of it': async () => {
        await select(page, ['t', 'other'])
        await page.locator('#tool_group_elements').click()
        await setRotationAngle(page, 25)
        await keys()
        await resize()
        await page.locator('#tool_ungroup').click()
        await select(page)
        await keys()
        await resize()
        await keys()
      }
    }
    const PLACES = [[2, 3], [0, 2], [1, 0]]
    for (const transform of LISTS) {
      for (const [how, edit] of Object.entries(EDITS)) {
        await load(page, `${text(transform)}<rect id="other" x="450" y="350" width="40" height="40"/>`)
        await select(page)
        expect(await places(page), `${transform}: at the start`).toEqual(PLACES)
        await edit()
        expect(await places(page), `${transform || 'none'}: ${how}`).toEqual(PLACES)
      }
    }

    // The count does change when a tilt gets there, as from a script.
    await page.evaluate(() => {
      const { svgCanvas } = window.svgEditor
      const matrix = Object.assign(svgCanvas.getSvgRoot().createSVGMatrix(), { b: 0.1 })
      svgCanvas.remapElement(document.getElementById('t')!, { x: 200, y: 150 }, matrix)
    })
    expect(await places(page), 'with a tilt').toEqual([[3, 3], [2, 2], [1, 1]])
  })
})

test.describe('The size of a text', () => {
  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
    await page.evaluate(() => { window.svgEditor.setConfig({ gridSnapping: false }) })
  })

  test('reaches its parts after a move, except one with a size of its own', async ({ page }) => {
    await load(page, '<text id="t" x="200" y="150" font-size="20" fill="#ff0000">One<tspan id="plain" x="200" dy="40">Two' +
      '<tspan id="deep">Three</tspan></tspan><tspan id="own" x="200" dy="40" font-size="30">Four</tspan></text>')
    await select(page)
    await page.keyboard.press('ArrowRight')
    const field = page.locator('#font_size input')
    await field.fill('50')
    await field.press('Enter')
    const sizes = () => page.evaluate(() => Object.fromEntries(['t', 'plain', 'deep', 'own'].map(id =>
      [id, getComputedStyle(document.getElementById(id)!).fontSize])))
    expect(await sizes()).toEqual({ t: '50px', plain: '50px', deep: '50px', own: '30px' })
  })

  test('and the distances between its letters grow together, and undo brings both back', async ({ page }) => {
    await load(page, '<text id="t" x="200" y="150" font-size="40" fill="#ff0000" transform="rotate(20 250 170)">One</text>')
    // Opening a drawing takes these off the text itself, so they can come from a script only.
    await page.locator('#t').evaluate((text) => {
      text.setAttribute('dx', '10 20 5')
      text.setAttribute('dy', '0 15')
    })
    await select(page)
    const half = await page.locator('#t').evaluate((text): Point => {
      const { width, height } = (text as unknown as SVGTextElement).getBBox()
      return [width / 2, height / 2]
    })
    const start = await letters(page)
    await pullGrip(page, 'se', half)
    const pulled = await letters(page)
    expect(farthest(pulled, start), 'it was resized').toBeGreaterThan(20)
    await page.mouse.up()
    const now = await letters(page)
    expect(farthest(now, pulled), 'letting go').toBeLessThan(2)
    await expectHistory(page, 1, start, now, label => label)
  })
})

test.describe('Distances between letters in a unit', () => {
  // A turned text gets a new font size when it is resized. Any other keeps its own under a transform.
  for (const unit of ['em', 'ex', 'cap', 'ch', 'ic', 'lh', 'rem', 'px']) {
    test(`${unit}: grow once with the font size`, async ({ page }) => {
      await visitAndApproveStorage(page)
      await page.evaluate(() => { window.svgEditor.setConfig({ gridSnapping: false }) })
      const distances = [unit === 'px' ? '20px' : `1${unit}`, unit === 'px' ? '10px' : `0.5${unit}`]
      await load(page, `<text id="t" x="200" y="150" font-size="40" fill="#ff0000" transform="rotate(20 250 170)">One<tspan id="part" dx="${distances[0]}" dy="${distances[1]}">Two</tspan></text>`)
      await select(page)
      const half = await page.locator('#t').evaluate((text): Point => {
        const { width, height } = (text as unknown as SVGTextElement).getBBox()
        return [width / 2, height / 2]
      })
      const start = await letters(page)
      await pullGrip(page, 'se', half)
      const pulled = await letters(page)
      expect(farthest(pulled, start), 'it was resized').toBeGreaterThan(20)
      await page.mouse.up()
      const written = await page.locator('#part').evaluate(part => ['dx', 'dy'].map(name => part.getAttribute(name)))
      // Only a length that hangs on the font size of the text itself stays as it is written.
      if (['rem', 'px'].includes(unit)) {
        for (const [i, value] of written.entries()) expect(Number.parseFloat(value!)).toBeGreaterThan(1.3 * Number.parseFloat(distances[i]!))
      } else {
        expect(written).toEqual(distances)
      }
      const now = await letters(page)
      expect(farthest(now, pulled), 'letting go').toBeLessThan(2)
      await expectHistory(page, 1, start, now, label => label)
    })
  }
})

test.describe('A text with lines, turned and dragged', () => {
  const LINES = '<text id="t" x="200" y="150" font-size="30" fill="#ff0000">One' +
    '<tspan x="200" dy="40">Two</tspan><tspan x="200" dy="40">Three</tspan></text>'

  for (const degrees of [1, 3, 20, 45]) {
    test(`by ${degrees} degrees keeps its lines apart when an arrow key moves it`, async ({ page }) => {
      await visitAndApproveStorage(page)
      await page.evaluate(() => { window.svgEditor.setConfig({ gridSnapping: false }) })
      await load(page, LINES)
      await select(page)
      await setRotationAngle(page, degrees)
      await drag(page)
      const start = await letters(page)
      const attributes = () => page.locator('#t').evaluate(text => [text, ...text.children].map(part =>
        ['x', 'y', 'dx', 'dy', 'font-size'].filter(name => part.hasAttribute(name))))
      const before = await attributes()
      const zoom = await page.evaluate(() => window.svgEditor.svgCanvas.getZoom())

      for (let press = 1; press <= 3; press++) {
        await page.keyboard.press('ArrowRight')
        const now = await letters(page)
        expect(farthest(now, start.map(([x, y]): Point => [x + press / zoom, y])), `press ${press}`).toBeLessThan(0.1)
      }
      expect(await attributes(), 'the parts get no places they did not have').toEqual(before)
      await expectHistory(page, 3, start, await letters(page), label => label)
    })
  }
})
