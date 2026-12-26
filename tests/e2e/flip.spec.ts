import { test, expect } from './fixtures.js'
import { visitAndApproveStorage } from './helpers.js'
import {
  distance, drag, expectDrawn, flip, load, mirror, outlines, redo, select, shift, undo, visualCenter
} from './outlines.js'
import type { Axis, Outline, Point } from './outlines.js'
import type { Page } from '@playwright/test'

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

/** Things that look different when they do not flip along with a shape around 150,123. */
const EFFECTS = `
  <filter id="shadow" x="-50%" y="-50%" width="200%" height="200%"><feOffset dx="12" dy="6" result="o"/>
    <feMerge><feMergeNode in="o"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
  <filter id="region" filterUnits="userSpaceOnUse" x="80" y="80" width="90" height="50"><feOffset dx="0" dy="0"/></filter>
  <marker id="slash" markerWidth="5" markerHeight="5" refX="50" refY="50" viewBox="0 0 100 100" orient="auto">
    <path d="M30,100 L70,0" stroke-width="20" stroke="#aa00aa"/></marker>
  <clipPath id="clip"><path d="M90,90 L190,120 L110,160z"/></clipPath>
  <mask id="mask" maskUnits="userSpaceOnUse" x="0" y="0" width="640" height="480">
    <path d="M90,90 L190,120 L110,160z" fill="#ffffff"/></mask>
  <linearGradient id="gradient" x1="0" y1="0.2" x2="1" y2="0.7">
    <stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#00ff00"/></linearGradient>
  <pattern id="pattern" patternUnits="userSpaceOnUse" x="50" y="50" width="200" height="200">
    <path d="M50,50H150L50,96z" fill="#ff0000"/></pattern>`

/** Renders the drawing, mirrored first if asked to, and keeps its pixels in the page under a name. */
async function keepPixels (page: Page, name: string, flipped?: { axis: Axis, center: Point }) {
  await page.evaluate(async ({ name, flipped }) => {
    const svg = window.svgEditor.svgCanvas.getSvgContent().cloneNode(true) as SVGSVGElement
    for (const attribute of ['x', 'y']) svg.removeAttribute(attribute)
    for (const [attribute, value] of Object.entries({ width: '640', height: '480', viewBox: '0 0 640 480' })) {
      svg.setAttribute(attribute, value)
    }
    if (flipped) {
      const [x, y] = flipped.center
      const around = document.createElementNS('http://www.w3.org/2000/svg', 'g')
      around.setAttribute('transform', flipped.axis === 'h' ? `matrix(-1 0 0 1 ${2 * x} 0)` : `matrix(1 0 0 -1 0 ${2 * y})`)
      const layer = svg.querySelector('g.layer')!
      layer.replaceWith(around)
      around.append(layer)
    }
    const image = new Image()
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(svg))
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = 640
    canvas.height = 480
    const context = canvas.getContext('2d')!
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, 640, 480)
    context.drawImage(image, 0, 0)
    const kept = (window as unknown as { keptPixels?: Record<string, Uint8ClampedArray> })
    kept.keptPixels = { ...kept.keptPixels, [name]: context.getImageData(0, 0, 640, 480).data }
  }, { name, flipped })
}

/** How many pixels of the drawing have no pixel like them within one pixel of the same place in the kept one. */
async function pixelsOff (page: Page, name: string): Promise<number> {
  await keepPixels(page, 'now')
  return page.evaluate((name) => {
    const { keptPixels } = window as unknown as { keptPixels: Record<string, Uint8ClampedArray> }
    const count = (from: Uint8ClampedArray, to: Uint8ClampedArray) => {
      const alike = (a: number, b: number) => [0, 1, 2].every(i => Math.abs(from[a + i]! - to[b + i]!) <= 40)
      let off = 0
      for (let y = 1; y < 479; y++) {
        for (let x = 1; x < 639; x++) {
          const at = (y * 640 + x) * 4
          if (alike(at, at)) continue
          if (![-641, -640, -639, -1, 1, 639, 640, 641].some(step => alike(at, at + step * 4))) off++
        }
      }
      return off
    }
    return count(keptPixels.now!, keptPixels[name]!) + count(keptPixels[name]!, keptPixels.now!)
  }, name)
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

  for (const [name, { shape = 'rect', property, value }] of Object.entries<{
    shape?: 'rect' | 'line'
    property: string
    value: string
  }>({
    'a filter': { property: 'filter', value: 'url(#shadow)' },
    'a filter with its own region': { property: 'filter', value: 'url(#region)' },
    'a start marker': { shape: 'line', property: 'marker-start', value: 'url(#slash)' },
    'an end marker': { shape: 'line', property: 'marker-end', value: 'url(#slash)' },
    'a dash pattern': { property: 'stroke-dasharray', value: '30,7' },
    'a clip path': { property: 'clip-path', value: 'url(#clip)' },
    'a mask': { property: 'mask', value: 'url(#mask)' },
    'a gradient': { property: 'fill', value: 'url(#gradient)' },
    'a gradient named in capitals': { property: 'fill', value: 'URL(#gradient)' },
    'a pattern named in capitals': { property: 'fill', value: 'URL(#pattern)' }
  })) {
    test(`${name} flips with the shape, from an attribute, a style or a group`, async ({ page }) => {
      const inherited = ['marker-start', 'marker-end', 'stroke-dasharray', 'fill'].includes(property)
      for (const source of ['attribute', 'style', ...(inherited ? ['group'] : [])]) {
        for (const transform of ['', 'translate(40 30)', 'rotate(30 150 123)']) {
          const say = (label: string) => `${name}, ${source}, ${transform || 'no transform'}: ${label}`
          await load(page, `<defs>${EFFECTS}</defs><g id="around">${shape === 'rect'
            ? '<rect id="t" x="100" y="100" width="100" height="46" stroke="#0000ff" stroke-width="6"/>'
            : '<line id="t" x1="100" y1="100" x2="200" y2="146" stroke="#0000ff" stroke-width="6"/>'}</g>`)
          // Opening a drawing turns a style into attributes, so set it afterwards.
          await page.evaluate(({ property, value, source, transform }) => {
            const element = document.getElementById(source === 'group' ? 'around' : 't')!
            if (source === 'style') element.style.setProperty(property, value)
            else element.setAttribute(property, value)
            if (transform) document.getElementById('t')!.setAttribute('transform', transform)
          }, { property, value, source, transform })
          const attributes = () => page.locator('#t').evaluate(element =>
            [...element.attributes].map(({ name, value }) => `${name}=${value}`).sort())
          const start = await attributes()

          for (const axis of ['h', 'v'] as const) {
            await keepPixels(page, 'start')
            await keepPixels(page, 'mirrored', { axis, center: await visualCenter(page) })
            expect(await pixelsOff(page, 'mirrored'), say(`a flip ${axis} shows`)).toBeGreaterThan(400)
            await select(page)
            await flip(page, axis)
            expect(await pixelsOff(page, 'mirrored'), say(`flip ${axis}`)).toBeLessThan(60)
            await undo(page)
            expect(await attributes(), say(`undo flip ${axis}`)).toEqual(start)
            await redo(page)
            expect(await pixelsOff(page, 'mirrored'), say(`redo flip ${axis}`)).toBeLessThan(60)
            await select(page)
            await flip(page, axis)
            expect(await pixelsOff(page, 'start'), say(`flip ${axis} twice`)).toBeLessThan(60)
            await undo(page, 2)
          }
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
