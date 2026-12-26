// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import type SvgCanvas from '../../packages/svgcanvas/svgcanvas.js'
import { getTransformList, transformListToTransform, transformPoint } from '../../packages/svgcanvas/core/math.js'
import { NS } from '../../packages/svgcanvas/core/namespaces.js'
import { createSvgCanvasFixture } from './helpers/createSvgCanvasFixture.js'

let svgCanvas: SvgCanvas

const load = (body: string): Element => {
  expect(svgCanvas.setSvgString(`<svg xmlns="${NS.SVG}" width="640" height="480"><g class="layer"><title>Layer 1</title>${body}</g></svg>`)).toBe(true)
  svgCanvas.undoMgr.resetUndoStack()
  const shape = document.getElementById('t')!
  svgCanvas.selectOnly([shape])
  return shape
}

/** Where a point given in the shape's own coordinates is drawn. */
const drawnAt = (shape: Element, x: number, y: number) =>
  transformPoint(x, y, transformListToTransform(getTransformList(shape)).matrix)

const middleOf = (shape: Element) => {
  const [x, y, width, height] = ['x', 'y', 'width', 'height'].map(name => Number(shape.getAttribute(name))) as [number, number, number, number]
  return drawnAt(shape, x + width / 2, y + height / 2)
}

const RECT = (transform: string) => `<rect id="t" x="200" y="150" width="100" height="40" transform="${transform}"/>`

beforeEach(() => {
  svgCanvas = createSvgCanvasFixture()
})

describe('a shape turned about a point other than its middle', () => {
  it.each([['x', 210, 10, 0], ['y', 160, 0, 10], ['width', 110, 5, 0], ['height', 50, 0, 5]] as const)(
    'moves its middle by as much as a new %s moves it, and goes back', (attr, value, dx, dy) => {
      const shape = load(RECT('rotate(20 200 150)'))
      const start = middleOf(shape)
      svgCanvas.changeSelectedAttribute(attr, value)
      const now = middleOf(shape)
      expect(now.x - start.x).toBeCloseTo(dx, 3)
      expect(now.y - start.y).toBeCloseTo(dy, 3)
      expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(1)
      svgCanvas.undoMgr.undo()
      expect(middleOf(shape).x).toBeCloseTo(start.x, 3)
      expect(middleOf(shape).y).toBeCloseTo(start.y, 3)
      svgCanvas.undoMgr.redo()
      expect(middleOf(shape).x).toBeCloseTo(now.x, 3)
      expect(middleOf(shape).y).toBeCloseTo(now.y, 3)
    })

  it.each([['rotate(20 200 150)', 30], ['rotate(20 200 150)', 0], ['translate(10 5) rotate(20 250 170)', 30], ['translate(10 5) rotate(20 250 170)', 0]])(
    'keeps its middle when %s becomes %i degrees', (transform, angle) => {
      const shape = load(RECT(transform))
      const start = middleOf(shape)
      svgCanvas.setRotationAngle(angle)
      expect(middleOf(shape).x).toBeCloseTo(start.x, 3)
      expect(middleOf(shape).y).toBeCloseTo(start.y, 3)
      const { a, b } = transformListToTransform(getTransformList(shape)).matrix
      expect(Math.atan2(b, a) * 180 / Math.PI).toBeCloseTo(angle, 3)
    })
})

it('a shape turned about its middle still turns about its new middle after a new width', () => {
  const shape = load(RECT('rotate(20 250 170)'))
  svgCanvas.changeSelectedAttribute('width', 110)
  expect(middleOf(shape).x).toBeCloseTo(255, 3)
  expect(middleOf(shape).y).toBeCloseTo(170, 3)
})

describe('a move with snapping to the grid', () => {
  beforeEach(() => { svgCanvas.setConfig({ gridSnapping: true, snappingStep: 10 }) })

  it('takes the parts of a text along', () => {
    const text = load('<text id="t" x="203" y="154" font-size="24">One<tspan id="p" x="206" y="187">Two</tspan></text>')
    svgCanvas.moveSelectedElements(40, 20)
    expect(text.getAttribute('x')).toBe('240')
    expect(text.getAttribute('y')).toBe('170')
    const part = document.getElementById('p')!
    expect([part.getAttribute('x'), part.getAttribute('y')]).toEqual(['243', '203'])
  })

  it.each([
    ['<text id="t" x="200" y="150" font-size="24">One</text>', ['font-size']],
    ['<rect id="t" x="200" y="150" width="4" height="43"/>', ['width', 'height']],
    ['<circle id="t" cx="200" cy="150" r="4"/>', ['r']],
    ['<ellipse id="t" cx="200" cy="150" rx="37" ry="4"/>', ['rx', 'ry']]
  ])('keeps the size of %s', (markup, sizes) => {
    const shape = load(markup)
    const read = () => sizes.map(size => Number(shape.getAttribute(size)))
    const start = read()
    svgCanvas.moveSelectedElements(40, 20)
    expect(read()).toEqual(start)
  })

  it('leaves everything where it is without snapping', () => {
    svgCanvas.setConfig({ gridSnapping: false })
    const rect = load('<rect id="t" x="203" y="154" width="97" height="43"/>')
    svgCanvas.moveSelectedElements(40, 20)
    expect(['x', 'y', 'width', 'height'].map(name => rect.getAttribute(name))).toEqual(['243', '174', '97', '43'])
  })
})

it('clear() leaves the group that was being edited', () => {
  load('<g id="t"><rect id="a" width="5" height="5"/></g><rect id="b" width="5" height="5"/>')
  svgCanvas.setContext(document.getElementById('t'))
  svgCanvas.clear()
  expect(svgCanvas.getCurrentGroup()).toBeNull()
})

it('opening another drawing leaves the group that was being edited', () => {
  load('<g id="t"><rect id="a" width="5" height="5"/></g><rect id="b" width="5" height="5"/>')
  svgCanvas.setContext(document.getElementById('t'))
  load('<rect id="t" width="5" height="5"/>')
  expect(svgCanvas.getCurrentGroup()).toBeNull()
})
