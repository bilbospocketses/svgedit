import { test, expect } from './fixtures.js'
import { setSvgSource, visitAndApproveStorage } from './helpers.js'
import type { Page } from '@playwright/test'

type Point = [number, number]
type Axis = 'h' | 'v'

/** One drawn shape as points in drawing coordinates, every transform applied. */
interface Outline {
  points: Point[]
  /** False where a flip may start the outline at another point (rect, ellipse, circle). */
  ordered: boolean
}

const PIXEL = 'data:image/svg+xml;utf8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="6"><path d="M0,0H10L0,6z" fill="red"/></svg>'
)

const PAINT = 'fill="#ff0000" stroke="#000000" stroke-width="6"'

const SHAPES: Record<string, string> = {
  'absolute path': `<path id="t" d="M100,100 L200,100 L100,160 Z" ${PAINT}/>`,
  'relative path': `<path id="t" d="m100,100l100,0l-100,60z" ${PAINT}/>`,
  'path with every segment type': `<path id="t" d="M100,100 H180 V120 h20 v20 A30,15 20 0 1 150,170
    a20,10 -30 1 0 -20,10 C120,190 110,180 110,165 c-5,-5 -8,-8 -10,-20 S95,130 100,125 s-4,-6 2,-10
    Q104,110 108,108 q2,-3 0,-4 T102,102 t-1,-1 Z" ${PAINT}/>`,
  rect: `<rect id="t" x="103" y="101" width="95" height="44" ${PAINT}/>`,
  ellipse: `<ellipse id="t" cx="151" cy="133" rx="55" ry="25" ${PAINT}/>`,
  circle: `<circle id="t" cx="151" cy="133" r="35" ${PAINT}/>`,
  line: `<line id="t" x1="100" y1="100" x2="190" y2="150" ${PAINT}/>`,
  polygon: `<polygon id="t" points="100,100 200,110 150,170" ${PAINT}/>`,
  text: '<text id="t" x="110" y="150" font-size="48" fill="#ff0000">Flip</text>',
  image: `<image id="t" x="100" y="100" width="100" height="60" href="${PIXEL}"/>`,
  group: `<g id="t">
    <path d="M100,100 L200,100 L100,160 Z" ${PAINT}/>
    <rect x="210" y="105" width="30" height="20" ${PAINT} transform="rotate(20 225 115)"/>
  </g>`
}

const STATES: Array<{ name: string, transform?: string, drag?: boolean }> = [
  { name: 'fresh' },
  { name: 'dragged', drag: true },
  { name: 'translate()', transform: 'translate(40 30)' },
  { name: 'rotated 30', transform: 'rotate(30 150 130)' },
  { name: 'rotated 90', transform: 'rotate(90 150 130)' },
  { name: 'rotated 30, then dragged', transform: 'rotate(30 150 130)', drag: true },
  { name: 'scaled by a matrix', transform: 'matrix(1.3 0 0 0.8 10 40)' }
]

const drawing = (body: string) => `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg">
  <g class="layer"><title>Layer 1</title>${body}</g>
</svg>`

async function load (page: Page, body: string) {
  await setSvgSource(page, drawing(body))
  await page.waitForFunction(() => document.getElementById('t'))
  // Opening a drawing rewrites a path as absolute M, L, C, Q, A, S, T and Z. The canvas has to
  // flip every other segment type too, so put the path back as it was written.
  const d = /^\s*<path id="t" [^>]*?d="([^"]*)"/.exec(body)?.[1]
  if (d) await page.locator('#t').evaluate((path, d) => { path.setAttribute('d', d) }, d)
}

async function select (page: Page, ids = ['t']) {
  await page.evaluate((ids) => {
    window.svgEditor.svgCanvas.selectOnly(ids.map(id => document.getElementById(id)!), true)
  }, ids)
}

/** Everything the element draws, in drawing coordinates. */
async function outlines (page: Page, id = 't'): Promise<Outline[]> {
  return page.evaluate((id) => {
    const element = document.getElementById(id) as unknown as SVGGraphicsElement
    const toDrawing = (element.closest('g.layer') as SVGGElement).getScreenCTM()!.inverse()
    const leaves = element.localName === 'g'
      ? [...element.children] as SVGGraphicsElement[]
      : [element]
    return leaves.map((leaf) => {
      const matrix = toDrawing.multiply(leaf.getScreenCTM()!)
      const local: DOMPoint[] = []
      if (leaf instanceof SVGGeometryElement) {
        const length = leaf.getTotalLength()
        for (let i = 0; i <= 400; i++) local.push(leaf.getPointAtLength(length * i / 400))
      } else {
        const { x, y, width, height } = leaf.getBBox()
        local.push(new DOMPoint(x, y), new DOMPoint(x + width, y),
          new DOMPoint(x + width, y + height), new DOMPoint(x, y + height))
      }
      return {
        ordered: !(leaf === element && ['rect', 'ellipse', 'circle'].includes(leaf.localName)),
        points: local.map((point): [number, number] => {
          const { x, y } = point.matrixTransform(matrix)
          return [x, y]
        })
      }
    })
  }, id)
}

/** The center of the element's own box, in drawing coordinates. */
async function visualCenter (page: Page, id = 't'): Promise<Point> {
  return page.evaluate((id): [number, number] => {
    const element = document.getElementById(id) as unknown as SVGGraphicsElement
    const toDrawing = (element.closest('g.layer') as SVGGElement).getScreenCTM()!.inverse()
    const box = element.getBBox()
    const center = new DOMPoint(box.x + box.width / 2, box.y + box.height / 2)
      .matrixTransform(toDrawing.multiply(element.getScreenCTM()!))
    return [center.x, center.y]
  }, id)
}

const mapPoints = (shape: Outline[], map: (point: Point) => Point): Outline[] =>
  shape.map(({ ordered, points }) => ({ ordered, points: points.map(map) }))

const mirror = (shape: Outline[], axis: Axis, [cx, cy]: Point): Outline[] =>
  mapPoints(shape, ([x, y]) => axis === 'h' ? [2 * cx - x, y] : [x, 2 * cy - y])

const shift = (shape: Outline[], dx: number, dy: number): Outline[] =>
  mapPoints(shape, ([x, y]) => [x + dx, y + dy])

/** The largest distance in pixels between two drawings of the same shape. */
function distance (actual: Outline[], expected: Outline[]): number {
  const gap = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1])
  const farthest = (from: Point[], to: Point[]) =>
    Math.max(...from.map(point => Math.min(...to.map(other => gap(point, other)))))
  expect(actual).toHaveLength(expected.length)
  return Math.max(...actual.map(({ ordered, points }, i) => {
    const other = expected[i]!.points
    expect(points).toHaveLength(other.length)
    return ordered
      ? Math.max(...points.map((point, j) => gap(point, other[j]!)))
      : Math.max(farthest(points, other), farthest(other, points))
  }))
}

async function expectDrawn (page: Page, expected: Outline[], label: string, id = 't') {
  expect(distance(await outlines(page, id), expected), label).toBeLessThan(1)
}

const flip = (page: Page, axis: Axis) => page.locator(`#tool_flip_${axis}`).click()

async function undo (page: Page, times = 1) {
  for (let i = 0; i < times; i++) await page.locator('#tool_undo').click()
}

async function redo (page: Page, times = 1) {
  for (let i = 0; i < times; i++) await page.locator('#tool_redo').click()
}

/** Drags the element by 50 px, 20 px with the mouse, from a point well inside it. */
async function drag (page: Page) {
  const from = await page.evaluate(() => {
    const element = document.getElementById('t')!
    const box = element.getBoundingClientRect()
    const isOnTop = (x: number, y: number) => element.contains(document.elementFromPoint(x, y))
    for (let row = 1; row < 40; row++) {
      for (let column = 1; column < 40; column++) {
        const x = Math.round(box.x + box.width * column / 40)
        const y = Math.round(box.y + box.height * row / 40)
        if ([[0, 0], [-2, 0], [2, 0], [0, -2], [0, 2]].every(([dx, dy]) => isOnTop(x + dx!, y + dy!))) return { x, y }
      }
    }
    throw new Error('no point of the element is on top')
  })
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + 25, from.y + 10, { steps: 3 })
  await page.mouse.move(from.x + 50, from.y + 20, { steps: 3 })
  await page.mouse.up()
}

test.describe('Flip buttons', () => {
  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
    await page.evaluate(() => { window.svgEditor.setConfig({ gridSnapping: false }) })
  })

  for (const [shapeName, markup] of Object.entries(SHAPES)) {
    test(`${shapeName}: every flip is the exact mirror image`, async ({ page }) => {
      for (const state of STATES) {
        await test.step(state.name, async () => {
          const say = (label: string) => `${shapeName}, ${state.name}: ${label}`
          await load(page, state.transform
            ? markup.replace('id="t"', `id="t" transform="${state.transform}"`)
            : markup)
          await select(page)
          if (state.drag) {
            const before = await outlines(page)
            await drag(page)
            expect(distance(await outlines(page), before), say('the drag moved it')).toBeGreaterThan(20)
            await select(page)
          }

          const start = await outlines(page)
          const center = await visualCenter(page)
          const once = { h: mirror(start, 'h', center), v: mirror(start, 'v', center) }

          for (const axis of ['h', 'v'] as const) {
            await flip(page, axis)
            await expectDrawn(page, once[axis], say(`flip ${axis}`))
            await undo(page)
            await expectDrawn(page, start, say(`undo flip ${axis}`))
            await redo(page)
            await expectDrawn(page, once[axis], say(`redo flip ${axis}`))
            await select(page)
            await flip(page, axis)
            await expectDrawn(page, start, say(`flip ${axis} twice`))
            await undo(page, 2)
            await expectDrawn(page, start, say(`undo flip ${axis} twice`))
            await select(page)
          }

          const both = mirror(once.h, 'v', center)
          await flip(page, 'h')
          await flip(page, 'v')
          await expectDrawn(page, both, say('flip h, then v'))
          await undo(page)
          await expectDrawn(page, once.h, say('undo the v of h, then v'))
          await redo(page)
          await expectDrawn(page, both, say('redo the v of h, then v'))
          await undo(page, 2)
          await expectDrawn(page, start, say('undo h, then v'))

          await select(page)
          await flip(page, 'h')
          for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight')
          for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowDown')
          const zoom = await page.evaluate(() => window.svgEditor.svgCanvas.getZoom())
          const moved = shift(once.h, 6 / zoom, 4 / zoom)
          await expectDrawn(page, moved, say('flip h, then arrow keys'))
          await undo(page, 10)
          await expectDrawn(page, once.h, say('undo the arrow keys'))
          await redo(page, 10)
          await expectDrawn(page, moved, say('redo the arrow keys'))
        })
      }
    })
  }

  test('a multi-selection: each shape mirrors about its own center', async ({ page }) => {
    const ids = ['t', 'other']
    await load(page, `${SHAPES['relative path']}
      <rect id="other" x="303" y="201" width="95" height="44" ${PAINT} transform="rotate(30 350 223)"/>`)
    const start = await Promise.all(ids.map(id => outlines(page, id)))
    const centers = await Promise.all(ids.map(id => visualCenter(page, id)))
    for (const axis of ['h', 'v'] as const) {
      await select(page, ids)
      // The panel hides the flip buttons for a multi-selection, so nothing can click them.
      await page.locator(`#tool_flip_${axis}`).dispatchEvent('click')
      for (const [i, id] of ids.entries()) {
        await expectDrawn(page, mirror(start[i]!, axis, centers[i]!), `flip ${axis} ${id}`, id)
      }
      await undo(page)
      for (const [i, id] of ids.entries()) await expectDrawn(page, start[i]!, `undo flip ${axis} ${id}`, id)
      await redo(page)
      for (const [i, id] of ids.entries()) {
        await expectDrawn(page, mirror(start[i]!, axis, centers[i]!), `redo flip ${axis} ${id}`, id)
      }
      await undo(page)
    }
  })

  test('a shape inside a rotated group mirrors on screen', async ({ page }) => {
    await load(page, `<g transform="rotate(40 200 200)">${SHAPES['absolute path']}</g>`)
    const start = await outlines(page)
    const center = await visualCenter(page)
    for (const axis of ['h', 'v'] as const) {
      await select(page)
      await flip(page, axis)
      await expectDrawn(page, mirror(start, axis, center), `flip ${axis}`)
      await undo(page)
      await expectDrawn(page, start, `undo flip ${axis}`)
    }
  })

  test('a flip negates the angle the panel shows', async ({ page }) => {
    const angle = page.locator('#angle')
    for (const shape of ['rect', 'text', 'group']) {
      await load(page, SHAPES[shape]!.replace('id="t"', 'id="t" transform="rotate(30 150 130)"'))
      await select(page)
      await expect(angle).toHaveJSProperty('value', 30)
      await flip(page, 'h')
      await expect(angle).toHaveJSProperty('value', -30)
      await flip(page, 'v')
      await expect(angle).toHaveJSProperty('value', 30)
    }
  })

  test('a flip keeps an off-grid shape in place while grid snapping is on', async ({ page }) => {
    // The editor and the canvas each hold the setting; the preferences dialog sets both.
    await page.evaluate(() => {
      window.svgEditor.setConfig({ gridSnapping: true })
      window.svgEditor.svgCanvas.setConfig({ gridSnapping: true })
    })
    await load(page, SHAPES.rect!)
    const start = await outlines(page)
    await select(page)
    await flip(page, 'h')
    await expectDrawn(page, start, 'flip h')
  })

  for (const [name, gradient] of Object.entries({
    'box-relative': '<linearGradient id="lg" x1="0" y1="0.2" x2="1" y2="0.7">',
    'box-relative, default direction': '<linearGradient id="lg">',
    'user-space': '<linearGradient id="lg" gradientUnits="userSpaceOnUse" x1="100" y1="110" x2="180" y2="150">',
    transformed: '<linearGradient id="lg" y2="0.3" gradientTransform="matrix(0,1,-1,0,1,0)">'
  })) {
    test(`a ${name} gradient fill mirrors with the shape`, async ({ page }) => {
      /** Where the fill's gradient starts and ends, in drawing coordinates. */
      const gradientLine = async (): Promise<Outline[]> => [{
        ordered: true,
        points: await page.evaluate((): Point[] => {
          const element = document.getElementById('t') as unknown as SVGGraphicsElement
          const id = /#([^")]+)/.exec(element.getAttribute('fill')!)![1]!
          const fill = document.getElementById(id) as unknown as SVGLinearGradientElement
          const box = fill.gradientUnits.baseVal === SVGUnitTypes.SVG_UNIT_TYPE_USERSPACEONUSE
            ? { x: 0, y: 0, width: 1, height: 1 }
            : element.getBBox()
          const toDrawing = (element.closest('g.layer') as SVGGElement).getScreenCTM()!.inverse()
          const matrix = toDrawing.multiply(element.getScreenCTM()!)
          const number = (name: string, missing: string) => {
            const value = fill.getAttribute(name) ?? missing
            return Number.parseFloat(value) / (value.endsWith('%') ? 100 : 1)
          }
          return [['x1', '0', 'y1'], ['x2', '1', 'y2']].map(([x, missing, y]): [number, number] => {
            const inBox = new DOMPoint(number(x!, missing!), number(y!, '0'))
              .matrixTransform(new DOMMatrix(fill.getAttribute('gradientTransform') ?? 'none'))
            const point = new DOMPoint(box.x + box.width * inBox.x, box.y + box.height * inBox.y)
              .matrixTransform(matrix)
            return [point.x, point.y]
          })
        })
      }]
      const expectGradient = async (expected: Outline[], label: string) => {
        expect(distance(await gradientLine(), expected), label).toBeLessThan(1)
      }

      for (const transform of ['', 'rotate(30 150 130)']) {
        await load(page, `<defs>${gradient}<stop offset="0" stop-color="#f00"/><stop offset="1" stop-color="#00f"/>
          </linearGradient></defs>${SHAPES['absolute path']!.replace('#ff0000', `url(#lg)" transform="${transform}`)}`)
        const start = await outlines(page)
        const center = await visualCenter(page)
        const startLine = await gradientLine()
        for (const axis of ['h', 'v'] as const) {
          const flipped = mirror(start, axis, center)
          const flippedLine = mirror(startLine, axis, center)
          await select(page)
          await flip(page, axis)
          await expectDrawn(page, flipped, `flip ${axis}`)
          await expectGradient(flippedLine, `gradient, flip ${axis}`)
          // Reading the source drops unused gradients from <defs>; undo needs the old one back.
          await page.evaluate(() => { window.svgEditor.svgCanvas.getSvgString() })
          await undo(page)
          await expectDrawn(page, start, `undo flip ${axis}`)
          await expect(page.locator('#t')).toHaveAttribute('fill', 'url(#lg)')
          await expectGradient(startLine, `gradient, undo flip ${axis}`)
          await page.evaluate(() => { window.svgEditor.svgCanvas.getSvgString() })
          await redo(page)
          await expectDrawn(page, flipped, `redo flip ${axis}`)
          await expectGradient(flippedLine, `gradient, redo flip ${axis}`)
          await undo(page)
        }
      }
    })
  }

  test('arrow keys move a path by one pixel each', async ({ page }) => {
    await load(page, SHAPES['absolute path']!)
    const start = await outlines(page)
    await select(page)
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowRight')
    const zoom = await page.evaluate(() => window.svgEditor.svgCanvas.getZoom())
    await expectDrawn(page, shift(start, 3 / zoom, 0), 'three presses')
  })
})
