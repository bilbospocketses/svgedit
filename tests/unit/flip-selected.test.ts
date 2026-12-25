import { getMatrix, getTransformList } from '../../packages/svgcanvas/core/math.js'
import { createSvgCanvasFixture } from './helpers/createSvgCanvasFixture'

describe('flipSelectedElements', () => {
  let svgCanvas: ReturnType<typeof createSvgCanvasFixture>

  beforeEach(() => {
    svgCanvas = createSvgCanvasFixture()
  })

  afterEach(() => {
    document.body.textContent = ''
  })

  it('flips a simple line horizontally and records history', () => {
    const line = svgCanvas.addSVGElementsFromJson({
      element: 'line',
      attr: {
        id: 'line-basic',
        x1: 10,
        y1: 20,
        x2: 30,
        y2: 20,
        stroke: '#000'
      }
    })

    svgCanvas.selectOnly([line], true)
    const undoSize = svgCanvas.undoMgr.getUndoStackSize()

    svgCanvas.flipSelectedElements(-1, 1)

    expect(Number(line.getAttribute('x1'))).toBe(30)
    expect(Number(line.getAttribute('x2'))).toBe(10)
    expect(line.hasAttribute('transform')).toBe(false)
    expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(undoSize + 1)
  })

  it('flips around the visual center when a transform exists and can be undone', () => {
    const line = svgCanvas.addSVGElementsFromJson({
      element: 'line',
      attr: {
        id: 'line-transformed',
        x1: 10,
        y1: 0,
        x2: 30,
        y2: 0,
        stroke: '#000',
        transform: 'translate(100,0)'
      }
    })

    svgCanvas.selectOnly([line], true)
    svgCanvas.flipSelectedElements(-1, 1)

    expect(Number(line.getAttribute('x1'))).toBe(130)
    expect(Number(line.getAttribute('x2'))).toBe(110)
    expect(line.hasAttribute('transform')).toBe(false)

    svgCanvas.undoMgr.undo()

    expect(Number(line.getAttribute('x1'))).toBe(10)
    expect(Number(line.getAttribute('x2'))).toBe(30)
    expect(line.getAttribute('transform')).toMatch(/translate\(100[ ,]0\)/)
  })

  // A sloped line, so a flip on the wrong axis shows.
  const slopedLine = (): Element => svgCanvas.addSVGElementsFromJson({
    element: 'line',
    attr: { id: 'line-sloped', x1: 10, y1: 20, x2: 30, y2: 60, stroke: '#000' }
  })
  const ends = (line: Element): number[] =>
    ['x1', 'y1', 'x2', 'y2'].map(name => Number(line.getAttribute(name)))

  it('a horizontal flip leaves y alone', () => {
    const line = slopedLine()
    svgCanvas.selectOnly([line], true)
    svgCanvas.flipSelectedElements(-1, 1)
    expect(ends(line)).toEqual([30, 20, 10, 60])
  })

  it('a vertical flip leaves x alone', () => {
    const line = slopedLine()
    svgCanvas.selectOnly([line], true)
    svgCanvas.flipSelectedElements(1, -1)
    expect(ends(line)).toEqual([10, 60, 30, 20])
  })

  const add = (element: string, attr: Record<string, string | number>): Element =>
    svgCanvas.addSVGElementsFromJson({ element, attr: { id: 'shape', fill: '#f00', stroke: '#000', ...attr } })
  const flip = (elem: Element, scaleX: number, scaleY: number): void => {
    svgCanvas.selectOnly([elem], true)
    svgCanvas.flipSelectedElements(scaleX, scaleY)
  }

  it('a path keeps both flips and returns after the same flip twice', () => {
    const path = add('path', { d: 'M100,100 L200,100 L100,160 Z' })
    flip(path, -1, 1)
    expect(path.getAttribute('d')).toBe('M200,100 L100,100 L200,160 z')
    flip(path, 1, -1)
    expect(path.getAttribute('d')).toBe('M200,160 L100,160 L200,100 z')
    flip(path, 1, -1)
    flip(path, -1, 1)
    expect(path.getAttribute('d')).toBe('M100,100 L200,100 L100,160 z')
    expect(path.hasAttribute('transform')).toBe(false)
  })

  it('a rotated shape gets mirrored geometry and the opposite rotation', () => {
    const line = add('line', { x1: 10, y1: 20, x2: 30, y2: 60, transform: 'rotate(30 20 40)' })
    flip(line, -1, 1)
    expect(ends(line)).toEqual([30, 20, 10, 60])
    const list = getTransformList(line)!
    expect(list.numberOfItems).toBe(1)
    expect(list.getItem(0)).toMatchObject({ type: SVGTransform.SVG_TRANSFORM_ROTATE, angle: -30, cx: 20, cy: 40 })
    svgCanvas.undoMgr.undo()
    expect(ends(line)).toEqual([10, 20, 30, 60])
    expect(line.getAttribute('transform')).toBe('rotate(30 20 40)')
  })

  it('a dragged shape, which holds its move in a matrix, flips in place', () => {
    const line = add('line', { x1: 10, y1: 20, x2: 30, y2: 60, transform: 'matrix(1 0 0 1 50 0)' })
    flip(line, -1, 1)
    expect(ends(line)).toEqual([80, 20, 60, 60])
    expect(line.hasAttribute('transform')).toBe(false)
  })

  it('a group mirrors through a matrix, which a second flip turns back', () => {
    const group = add('g', { transform: 'translate(200 150)' })
    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
    for (const [name, value] of Object.entries({ x: 100, y: 100, width: 40, height: 20 })) {
      rect.setAttribute(name, String(value))
    }
    group.append(rect)
    flip(group, 1, -1)
    expect(getMatrix(group)).toMatchObject({ a: 1, b: 0, c: 0, d: -1, e: 200, f: 370 })
    flip(group, 1, -1)
    expect(getMatrix(group)).toMatchObject({ a: 1, b: 0, c: 0, d: 1, e: 200, f: 150 })
    expect(getTransformList(group)!.numberOfItems).toBe(1)
    expect(rect.getAttribute('y')).toBe('100')
  })

  it('undo and redo keep the gradient of a flipped shape, also after a save', () => {
    const rect = add('rect', { x: 10, y: 10, width: 40, height: 20 })
    const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs')
    const gradient = document.createElementNS('http://www.w3.org/2000/svg', 'linearGradient')
    gradient.id = 'lg'
    defs.append(gradient)
    svgCanvas.getSvgContent().prepend(defs)
    rect.setAttribute('fill', 'url(#lg)')

    flip(rect, -1, 1)
    const mirrored = rect.getAttribute('fill')
    expect(mirrored).not.toBe('url(#lg)')
    svgCanvas.getSvgString()
    expect(document.getElementById('lg')).toBeNull()

    svgCanvas.undoMgr.undo()
    expect(rect.getAttribute('fill')).toBe('url(#lg)')
    expect(document.getElementById('lg')).toBe(gradient)

    svgCanvas.getSvgString()
    svgCanvas.undoMgr.redo()
    expect(rect.getAttribute('fill')).toBe(mirrored)
    expect(document.getElementById(mirrored!.slice(5, -1))).not.toBeNull()
  })

  it('a clipped shape keeps its geometry, so the clip path flips with it', () => {
    const rect = add('rect', { x: 10, y: 10, width: 40, height: 20, 'clip-path': 'url(#clip)' })
    flip(rect, -1, 1)
    expect(rect.getAttribute('x')).toBe('10')
    expect(getMatrix(rect)).toMatchObject({ a: -1, b: 0, c: 0, d: 1, e: 60, f: 0 })
  })

  for (const [property, value, element] of [
    ['clip-path', 'url(#clip)', 'rect'],
    ['mask', 'url(#mask)', 'rect'],
    ['filter', 'url(#shadow)', 'rect'],
    ['marker-start', 'url(#arrow)', 'line'],
    ['marker-mid', 'url(#arrow)', 'line'],
    ['marker-end', 'url(#arrow)', 'line'],
    ['stroke-dasharray', '9,4', 'line'],
    ['fill', 'url(#lg)', 'rect']
  ] as const) {
    const inherits = !['clip-path', 'mask', 'filter'].includes(property)
    for (const source of ['attribute', 'style', ...(inherits ? ['group'] : [])]) {
      // A gradient the shape itself names is mirrored instead.
      if (property === 'fill' && source === 'attribute') continue

      it(`a shape with ${property} from ${source} keeps its geometry and flips through a matrix`, () => {
        const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs')
        const gradient = document.createElementNS('http://www.w3.org/2000/svg', 'linearGradient')
        gradient.id = 'lg'
        defs.append(gradient)
        svgCanvas.getSvgContent().prepend(defs)

        const size = element === 'rect'
          ? { x: 10, y: 10, width: 40, height: 20 }
          : { x1: 10, y1: 10, x2: 50, y2: 30 }
        const shape = add(element, size)
        if (property === 'fill') shape.removeAttribute('fill')
        if (source === 'group') {
          const group = add('g', { id: 'around', [property]: value })
          group.append(shape)
        } else if (source === 'style') {
          (shape as SVGElement).style.setProperty(property, value)
        } else {
          shape.setAttribute(property, value)
        }
        const attributes = (): string[] => [...shape.attributes].map(({ name, value }) => `${name}=${value}`).sort()
        const start = attributes()

        flip(shape, -1, 1)
        expect(attributes()).toEqual(start)
        expect(getMatrix(shape)).toMatchObject({ a: -1, b: 0, c: 0, d: 1, e: 60, f: 0 })
        flip(shape, -1, 1)
        expect(attributes()).toEqual(start)
        expect(getTransformList(shape)!.numberOfItems).toBe(0)
        svgCanvas.undoMgr.undo()
        svgCanvas.undoMgr.undo()
        expect(attributes()).toEqual(start)
      })
    }
  }

  // Browsers read each of these as url(#paint).
  for (const fill of ['URL(#paint)', 'u\\72l(#paint)', " url( '#paint' )"]) {
    const addPaint = (tag: string): Element => {
      const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs')
      const paint = document.createElementNS('http://www.w3.org/2000/svg', tag)
      paint.id = 'paint'
      defs.append(paint)
      svgCanvas.getSvgContent().prepend(defs)
      return add('rect', { x: 10, y: 10, width: 40, height: 20, fill })
    }

    it(`a gradient named by ${fill} mirrors with the shape`, () => {
      const rect = addPaint('linearGradient')
      flip(rect, -1, 1)
      expect(getTransformList(rect)!.numberOfItems).toBe(0)
      expect(rect.getAttribute('fill')).toMatch(/^url\(#svg_\d+\)$/)
      const mirrored = document.getElementById(rect.getAttribute('fill')!.slice(5, -1))!
      expect(['x1', 'x2'].map(name => mirrored.getAttribute(name))).toEqual(['100%', '0%'])
    })

    it(`a pattern named by ${fill} flips through a matrix`, () => {
      const rect = addPaint('pattern')
      flip(rect, -1, 1)
      expect(rect.getAttribute('fill')).toBe(fill)
      expect(getMatrix(rect)).toMatchObject({ a: -1, b: 0, c: 0, d: 1, e: 60, f: 0 })
    })
  }

  it('markers on a shape that draws none, and dashes without a stroke, do not matter', () => {
    const rect = add('rect', { x: 10, y: 10, width: 40, height: 20, 'marker-start': 'url(#arrow)' })
    flip(rect, -1, 1)
    expect(getTransformList(rect)!.numberOfItems).toBe(0)
    const line = add('line', { id: 'line', x1: 10, y1: 20, x2: 30, y2: 60, stroke: 'none', 'stroke-dasharray': '9,4' })
    flip(line, -1, 1)
    expect(ends(line)).toEqual([30, 20, 10, 60])
  })

  it('undoing a flip leaves the lines of a multi-line text where they are', () => {
    const text = add('text', { x: 10, y: 30 })
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'tspan')
    line.setAttribute('x', '10')
    line.setAttribute('y', '50')
    line.textContent = 'second line'
    text.append(line)
    flip(text, -1, 1)
    svgCanvas.undoMgr.undo()
    expect([line.getAttribute('x'), line.getAttribute('y')]).toEqual(['10', '50'])
  })

  it('undoing an arrow-key move keeps the rotation', () => {
    const rect = add('rect', { x: 10, y: 10, width: 40, height: 20, transform: 'rotate(30 30 20)' })
    svgCanvas.selectOnly([rect], true)
    svgCanvas.moveSelectedElements(5, 0)
    expect(rect.getAttribute('x')).toBe('15')
    svgCanvas.undoMgr.undo()
    expect(rect.getAttribute('x')).toBe('10')
    expect(rect.getAttribute('transform')).toBe('rotate(30 30 20)')
  })
})
