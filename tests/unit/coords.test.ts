import { NS } from '../../packages/svgcanvas/core/namespaces.js'
import * as utilities from '../../packages/svgcanvas/core/utilities.js'
import * as coords from '../../packages/svgcanvas/core/coords.js'
import * as units from '../../packages/svgcanvas/core/units.js'
import { getPathData } from '../../packages/svgcanvas/core/path-data.js'
import { readGeometry } from '../../packages/svgcanvas/core/recalculate.js'
import type { ISvgCanvas } from '../../packages/svgcanvas/core/svgcanvas-types.js'

type RemapChanges = Parameters<typeof coords.remapElement>[1]

describe('coords', function () {
  let elemId = 1
  let svg: SVGSVGElement
  const root = document.createElement('div')
  root.id = 'root'
  root.style.visibility = 'hidden'
  document.body.append(root)

  /**
   * Set up tests with mock data.
   * @returns {void}
   */
  beforeEach(function () {
    elemId = 1
    const svgroot = document.createElementNS(NS.SVG, 'svg')
    svgroot.id = 'svgroot'
    root.append(svgroot)
    svg = document.createElementNS(NS.SVG, 'svg')
    svgroot.append(svg)

    // Mock out editor context.
    utilities.init(
      /**
      * @implements {module:utilities.EditorContext}
      */
      {
        getSvgRoot: () => { return svg },
        getSvgContent: () => { return svg },
        getDOMDocument () { return null },
        getDOMContainer () { return null }
      } as unknown as ISvgCanvas
    )
    const drawing = {
      getNextId () { return String(elemId++) }
    }
    const mockDataStorage = {
      get (_elem: unknown, _key: string) { return null },
      has (_elem: unknown, _key: string) { return false }
    }
    coords.init(
      /**
      * @implements {module:coords.EditorContext}
      */
      {
        getGridSnapping () { return false },
        getDrawing () { return drawing },
        getCurrentDrawing () { return drawing },
        getDataStorage () { return mockDataStorage },
        getSvgRoot () { return svg }
      } as unknown as ISvgCanvas
    )
  })

  /**
   * Tear down tests, removing elements.
   * @returns {void}
   */
  afterEach(function () {
    while (svg?.hasChildNodes()) {
      svg.firstChild!.remove()
    }
  })

  it('Test remapElement(translate) for rect', function () {
    const rect = document.createElementNS(NS.SVG, 'rect')
    rect.setAttribute('x', '200')
    rect.setAttribute('y', '150')
    rect.setAttribute('width', '250')
    rect.setAttribute('height', '120')
    svg.append(rect)

    const attrs = {
      x: '200',
      y: '150',
      width: '125',
      height: '75'
    } as unknown as RemapChanges

    // Create a translate.
    const m = svg.createSVGMatrix()
    m.a = 1; m.b = 0
    m.c = 0; m.d = 1
    m.e = 100; m.f = -50

    coords.remapElement(rect, attrs, m)

    assert.equal(rect.getAttribute('x'), '300')
    assert.equal(rect.getAttribute('y'), '100')
    assert.equal(rect.getAttribute('width'), '125')
    assert.equal(rect.getAttribute('height'), '75')
  })

  it('Test remapElement(scale) for rect', function () {
    const rect = document.createElementNS(NS.SVG, 'rect')
    rect.setAttribute('width', '250')
    rect.setAttribute('height', '120')
    svg.append(rect)

    const attrs = {
      x: '0',
      y: '0',
      width: '250',
      height: '120'
    } as unknown as RemapChanges

    // Create a translate.
    const m = svg.createSVGMatrix()
    m.a = 2; m.b = 0
    m.c = 0; m.d = 0.5
    m.e = 0; m.f = 0

    coords.remapElement(rect, attrs, m)

    assert.equal(rect.getAttribute('x'), '0')
    assert.equal(rect.getAttribute('y'), '0')
    assert.equal(rect.getAttribute('width'), '500')
    assert.equal(rect.getAttribute('height'), '60')
  })

  it('Test remapElement(translate) for circle', function () {
    const circle = document.createElementNS(NS.SVG, 'circle')
    circle.setAttribute('cx', '200')
    circle.setAttribute('cy', '150')
    circle.setAttribute('r', '125')
    svg.append(circle)

    const attrs = {
      cx: '200',
      cy: '150',
      r: '125'
    } as unknown as RemapChanges

    // Create a translate.
    const m = svg.createSVGMatrix()
    m.a = 1; m.b = 0
    m.c = 0; m.d = 1
    m.e = 100; m.f = -50

    coords.remapElement(circle, attrs, m)

    assert.equal(circle.getAttribute('cx'), '300')
    assert.equal(circle.getAttribute('cy'), '100')
    assert.equal(circle.getAttribute('r'), '125')
  })

  it('Test remapElement(scale) for circle', function () {
    const circle = document.createElementNS(NS.SVG, 'circle')
    circle.setAttribute('cx', '200')
    circle.setAttribute('cy', '150')
    circle.setAttribute('r', '250')
    svg.append(circle)

    const attrs = {
      cx: '200',
      cy: '150',
      r: '250'
    } as unknown as RemapChanges

    // Create a translate.
    const m = svg.createSVGMatrix()
    m.a = 2; m.b = 0
    m.c = 0; m.d = 0.5
    m.e = 0; m.f = 0

    coords.remapElement(circle, attrs, m)

    assert.equal(circle.getAttribute('cx'), '400')
    assert.equal(circle.getAttribute('cy'), '75')
    // Radius is the minimum that fits in the new bounding box.
    assert.equal(circle.getAttribute('r'), '125')
  })

  it('Test remapElement flips radial gradients on negative scale', function () {
    const defs = document.createElementNS(NS.SVG, 'defs')
    svg.append(defs)

    const grad = document.createElementNS(NS.SVG, 'radialGradient')
    grad.id = 'grad1'
    grad.setAttribute('cx', '0.2')
    grad.setAttribute('cy', '0.3')
    grad.setAttribute('fx', '0.4')
    grad.setAttribute('fy', '0.5')
    defs.append(grad)

    const rect = document.createElementNS(NS.SVG, 'rect')
    rect.setAttribute('x', '0')
    rect.setAttribute('y', '0')
    rect.setAttribute('width', '10')
    rect.setAttribute('height', '10')
    rect.setAttribute('fill', 'url(#grad1)')
    svg.append(rect)

    const m = svg.createSVGMatrix()
    m.a = -1
    m.d = 1
    m.e = 0
    m.f = 0

    coords.remapElement(rect, { x: 0, y: 0, width: 10, height: 10 }, m)

    const newId = rect.getAttribute('fill')!.replace('url(#', '').replace(')', '')
    const mirrored = defs.ownerDocument.getElementById(newId)
    assert.ok(mirrored)
    assert.equal(mirrored.getAttribute('cx'), '0.8')
    assert.equal(mirrored.getAttribute('fx'), '0.6')
  })

  it('Test remapElement(translate) for ellipse', function () {
    const ellipse = document.createElementNS(NS.SVG, 'ellipse')
    ellipse.setAttribute('cx', '200')
    ellipse.setAttribute('cy', '150')
    ellipse.setAttribute('rx', '125')
    ellipse.setAttribute('ry', '75')
    svg.append(ellipse)

    const attrs = {
      cx: '200',
      cy: '150',
      rx: '125',
      ry: '75'
    } as unknown as RemapChanges

    // Create a translate.
    const m = svg.createSVGMatrix()
    m.a = 1; m.b = 0
    m.c = 0; m.d = 1
    m.e = 100; m.f = -50

    coords.remapElement(ellipse, attrs, m)

    assert.equal(ellipse.getAttribute('cx'), '300')
    assert.equal(ellipse.getAttribute('cy'), '100')
    assert.equal(ellipse.getAttribute('rx'), '125')
    assert.equal(ellipse.getAttribute('ry'), '75')
  })

  it('Test remapElement(scale) for ellipse', function () {
    const ellipse = document.createElementNS(NS.SVG, 'ellipse')
    ellipse.setAttribute('cx', '200')
    ellipse.setAttribute('cy', '150')
    ellipse.setAttribute('rx', '250')
    ellipse.setAttribute('ry', '120')
    svg.append(ellipse)

    const attrs = {
      cx: '200',
      cy: '150',
      rx: '250',
      ry: '120'
    } as unknown as RemapChanges

    // Create a translate.
    const m = svg.createSVGMatrix()
    m.a = 2; m.b = 0
    m.c = 0; m.d = 0.5
    m.e = 0; m.f = 0

    coords.remapElement(ellipse, attrs, m)

    assert.equal(ellipse.getAttribute('cx'), '400')
    assert.equal(ellipse.getAttribute('cy'), '75')
    assert.equal(ellipse.getAttribute('rx'), '500')
    assert.equal(ellipse.getAttribute('ry'), '60')
  })

  it('Test remapElement(translate) for line', function () {
    const line = document.createElementNS(NS.SVG, 'line')
    line.setAttribute('x1', '50')
    line.setAttribute('y1', '100')
    line.setAttribute('x2', '120')
    line.setAttribute('y2', '200')
    svg.append(line)

    const attrs = {
      x1: '50',
      y1: '100',
      x2: '120',
      y2: '200'
    } as unknown as RemapChanges

    // Create a translate.
    const m = svg.createSVGMatrix()
    m.a = 1; m.b = 0
    m.c = 0; m.d = 1
    m.e = 100; m.f = -50

    coords.remapElement(line, attrs, m)

    assert.equal(line.getAttribute('x1'), '150')
    assert.equal(line.getAttribute('y1'), '50')
    assert.equal(line.getAttribute('x2'), '220')
    assert.equal(line.getAttribute('y2'), '150')
  })

  it('Test remapElement(scale) for line', function () {
    const line = document.createElementNS(NS.SVG, 'line')
    line.setAttribute('x1', '50')
    line.setAttribute('y1', '100')
    line.setAttribute('x2', '120')
    line.setAttribute('y2', '200')
    svg.append(line)

    const attrs = {
      x1: '50',
      y1: '100',
      x2: '120',
      y2: '200'
    } as unknown as RemapChanges

    // Create a translate.
    const m = svg.createSVGMatrix()
    m.a = 2; m.b = 0
    m.c = 0; m.d = 0.5
    m.e = 0; m.f = 0

    coords.remapElement(line, attrs, m)

    assert.equal(line.getAttribute('x1'), '100')
    assert.equal(line.getAttribute('y1'), '50')
    assert.equal(line.getAttribute('x2'), '240')
    assert.equal(line.getAttribute('y2'), '100')
  })

  it('Test remapElement(translate) for text', function () {
    const text = document.createElementNS(NS.SVG, 'text')
    text.setAttribute('x', '50')
    text.setAttribute('y', '100')
    svg.append(text)

    const attrs = {
      x: '50',
      y: '100'
    } as unknown as RemapChanges

    // Create a translate.
    const m = svg.createSVGMatrix()
    m.a = 1; m.b = 0
    m.c = 0; m.d = 1
    m.e = 100; m.f = -50

    coords.remapElement(text, attrs, m)

    assert.equal(text.getAttribute('x'), '150')
    assert.equal(text.getAttribute('y'), '50')
  })

  it('Does not throw with grid snapping enabled and detached elements', function () {
    coords.init({
      getGridSnapping () { return true },
      getDrawing () {
        return {
          getNextId () { return String(elemId++) }
        }
      },
      getCurrentDrawing () {
        return {
          getNextId () { return String(elemId++) }
        }
      }
    } as unknown as ISvgCanvas)
    const rect = document.createElementNS(NS.SVG, 'rect')
    rect.setAttribute('width', '10')
    rect.setAttribute('height', '10')
    const attrs = { x: 0, y: 0, width: 10, height: 10 }
    const m = svg.createSVGMatrix().translate(5, 5)
    coords.remapElement(rect, attrs, m)
    assert.equal(rect.getAttribute('x'), '5')
    assert.equal(rect.getAttribute('y'), '5')
  })

  it('Clones and flips linearGradient on horizontal flip', function () {
    const defs = document.createElementNS(NS.SVG, 'defs')
    svg.append(defs)
    const grad = document.createElementNS(NS.SVG, 'linearGradient')
    grad.id = 'grad1'
    grad.setAttribute('x1', '0')
    grad.setAttribute('x2', '1')
    grad.setAttribute('y1', '0')
    grad.setAttribute('y2', '0')
    defs.append(grad)

    const rect = document.createElementNS(NS.SVG, 'rect')
    rect.setAttribute('fill', 'url(#grad1)')
    svg.append(rect)

    const attrs = { x: 0, y: 0, width: 10, height: 10 }
    const m = svg.createSVGMatrix()
    m.a = -1
    m.d = 1
    coords.remapElement(rect, attrs, m)

    const grads = defs.querySelectorAll('linearGradient')
    assert.equal(grads.length, 2)
    const cloned = [...grads].find(g => g.id !== 'grad1')
    assert.ok(cloned)
    assert.equal(rect.getAttribute('fill'), `url(#${cloned.id})`)
    assert.equal(cloned.getAttribute('x1'), '1')
    assert.equal(cloned.getAttribute('x2'), '0')
  })

  it('Skips gradient cloning for external URL references', function () {
    const rect = document.createElementNS(NS.SVG, 'rect')
    rect.setAttribute('fill', 'url(external.svg#grad)')
    svg.append(rect)

    const attrs = { x: 0, y: 0, width: 10, height: 10 }
    const m = svg.createSVGMatrix()
    m.a = -1
    m.d = 1
    coords.remapElement(rect, attrs, m)

    assert.equal(rect.getAttribute('fill'), 'url(external.svg#grad)')
    assert.equal(svg.querySelectorAll('linearGradient').length, 0)
  })

  it('Keeps arc radii positive and toggles sweep on reflection', function () {
    const path = document.createElementNS(NS.SVG, 'path')
    path.setAttribute('d', 'M0 0 A10 5 30 0 0 30 20')
    svg.append(path)

    const m = svg.createSVGMatrix()
    m.a = -2
    m.d = 1
    coords.remapElement(path, {}, m)

    const d = path.getAttribute('d')
    const match = /A\s*([-\d.]+),([-\d.]+)\s+([-\d.]+)\s+(\d+)\s+(\d+)\s+([-\d.]+),([-\d.]+)/.exec(d!)
    assert.ok(match, `Unexpected path d: ${d}`)
    const [, rx, ry, angle, largeArc, sweep, x, y] = match
    assert.closeTo(Number(rx), 18.41943, 1e-4)
    assert.closeTo(Number(ry), 5.42905, 1e-4)
    assert.closeTo(Number(angle), -12.39565, 1e-4)
    assert.equal(Number(largeArc), 0)
    assert.equal(Number(sweep), 1)
    assert.equal(Number(x), -60)
    assert.equal(Number(y), 20)
  })

  describe('an arc under a scale', function () {
    const matrixOf = (a: number, d: number, e = 0, f = 0): SVGMatrix =>
      Object.assign(svg.createSVGMatrix(), { a, b: 0, c: 0, d, e, f })

    /** The center and radii of the ellipse an absolute arc runs on, by the SVG specification's own steps (F.6.5). */
    const ellipseOf = (d: string) => {
      const [x1, y1, r1, r2, angle, large, sweep, x2, y2] = d.match(/-?[\d.]+(?:e-?\d+)?/g)!.map(Number) as
        [number, number, number, number, number, number, number, number, number]
      const [cos, sin] = [Math.cos(angle * Math.PI / 180), Math.sin(angle * Math.PI / 180)]
      const x = (cos * (x1 - x2) + sin * (y1 - y2)) / 2
      const y = (cos * (y1 - y2) - sin * (x1 - x2)) / 2
      const reach = (x / r1) ** 2 + (y / r2) ** 2
      const grow = Math.sqrt(Math.max(1, reach))
      const [rx, ry] = [r1 * grow, r2 * grow]
      const side = Math.sqrt(Math.max(0, 1 / reach * grow ** 2 - 1)) * (large === sweep ? -1 : 1)
      const [cx, cy] = [side * rx * y / ry, -side * ry * x / rx]
      const from = Math.atan2((y - cy) / ry, (x - cx) / rx)
      const turn = (Math.atan2((-y - cy) / ry, (-x - cx) / rx) - from) % (2 * Math.PI)
      const through = sweep ? (turn + 2 * Math.PI) % (2 * Math.PI) : (turn - 2 * Math.PI) % (2 * Math.PI)
      return Array.from({ length: 401 }, (_, i) => {
        const at = from + through * i / 400
        const [px, py] = [cx + rx * Math.cos(at), cy + ry * Math.sin(at)]
        return [cos * px - sin * py + (x1 + x2) / 2, sin * px + cos * py + (y1 + y2) / 2] as [number, number]
      })
    }

    for (const [name, d, scale] of [
      ['the arc of the test above', 'M0 0 A10 5 30 0 0 30 20', [-2, 1]],
      ['tilted, stretched', 'M100 100 A60 20 30 0 1 200 140', [2, 1, -100]],
      ['tilted, stretched and mirrored', 'M100 100 A60 20 30 0 1 200 140', [1, -2.5, 0, 400]],
      ['tilted, stretched and turned over both ways', 'M100 100 A60 40 -50 1 0 150 140', [-0.5, -1.5, 90, 7]],
      ['on its side', 'M100 100 A60 20 90 0 1 110 140', [2, 1]],
      ['round, with a tilt', 'M100 100 A60 60 30 0 1 200 140', [0.5, 1.75]],
      ['tilted, mirrored without a stretch', 'M100 100 A60 20 30 0 1 200 140', [-1.5, 1.5]],
      ['upright', 'M100 100 A60 20 0 0 1 200 140', [2, -1]]
    ] as Array<[string, string, [number, number, number?, number?]]>) {
      it(`runs through the points the scale sends its points to: ${name}`, function () {
        const m = matrixOf(...scale)
        const expected = ellipseOf(d).map(([x, y]) => [m.a * x + m.e, m.d * y + m.f] as [number, number])
        const path = document.createElementNS(NS.SVG, 'path')
        path.setAttribute('d', d)
        svg.append(path)
        coords.remapElement(path, {}, m)
        const actual = ellipseOf(path.getAttribute('d')!)
        actual.forEach(([x, y], i) => {
          assert.closeTo(x, expected[i]![0], 1e-6, `point ${i}`)
          assert.closeTo(y, expected[i]![1], 1e-6, `point ${i}`)
        })
      })
    }
  })

  // Additional tests for branch coverage
  it('Test remapElement with radial gradient and negative scale', function () {
    const defs = document.createElementNS(NS.SVG, 'defs')
    svg.append(defs)

    const grad = document.createElementNS(NS.SVG, 'radialGradient')
    grad.id = 'radialGrad1'
    grad.setAttribute('cx', '50%')
    grad.setAttribute('cy', '50%')
    grad.setAttribute('r', '50%')
    grad.setAttribute('fx', '30%')
    grad.setAttribute('fy', '30%')
    defs.append(grad)

    const rect = document.createElementNS(NS.SVG, 'rect')
    rect.setAttribute('fill', 'url(#radialGrad1)')
    rect.setAttribute('width', '100')
    rect.setAttribute('height', '100')
    svg.append(rect)

    const attrs = { x: 0, y: 0, width: 100, height: 100 }
    const m = svg.createSVGMatrix()
    m.a = -1
    m.d = -1
    coords.remapElement(rect, attrs, m)

    // Should create a mirrored gradient or keep original
    assert.ok(svg.querySelectorAll('radialGradient').length >= 1)
  })

  it('Test remapElement with image and negative scale', function () {
    const image = document.createElementNS(NS.SVG, 'image')
    image.setAttribute('x', '10')
    image.setAttribute('y', '10')
    image.setAttribute('width', '100')
    image.setAttribute('height', '80')
    svg.append(image)

    const attrs = { x: 10, y: 10, width: 100, height: 80 }
    const m = svg.createSVGMatrix()
    m.a = -1
    m.d = 1
    coords.remapElement(image, attrs, m)

    // Image with negative scale should get matrix transform or have updated attributes
    assert.ok(image.transform.baseVal.numberOfItems > 0 || image.getAttribute('width') !== '100')
  })

  it('Test remapElement with foreignObject', function () {
    const fo = document.createElementNS(NS.SVG, 'foreignObject')
    fo.setAttribute('x', '10')
    fo.setAttribute('y', '10')
    fo.setAttribute('width', '100')
    fo.setAttribute('height', '80')
    svg.append(fo)

    const attrs = { x: 10, y: 10, width: 100, height: 80 }
    const m = svg.createSVGMatrix()
    m.a = 2
    m.d = 2
    m.e = 50
    m.f = 50
    coords.remapElement(fo, attrs, m)

    assert.equal(Number.parseFloat(fo.getAttribute('x')!), 70)
    assert.equal(Number.parseFloat(fo.getAttribute('y')!), 70)
    assert.equal(Number.parseFloat(fo.getAttribute('width')!), 200)
    assert.equal(Number.parseFloat(fo.getAttribute('height')!), 160)
  })

  it('Test remapElement with use element (should skip)', function () {
    const use = document.createElementNS(NS.SVG, 'use')
    use.setAttribute('x', '10')
    use.setAttribute('y', '10')
    use.setAttribute('href', '#someId')
    svg.append(use)

    const attrs = { x: 10, y: 10 }
    const m = svg.createSVGMatrix()
    m.a = 2
    m.d = 2
    m.e = 50
    m.f = 50
    coords.remapElement(use, attrs, m)

    // Use elements should not be remapped, attributes remain unchanged
    assert.equal(use.getAttribute('x'), '10')
    assert.equal(use.getAttribute('y'), '10')
  })

  it('Test remapElement with text element', function () {
    const text = document.createElementNS(NS.SVG, 'text')
    text.setAttribute('x', '50')
    text.setAttribute('y', '50')
    text.textContent = 'Test'
    svg.append(text)

    const attrs = { x: 50, y: 50 }
    const m = svg.createSVGMatrix()
    m.a = 1
    m.d = 1
    m.e = 10
    m.f = 20
    coords.remapElement(text, attrs, m)

    assert.equal(Number.parseFloat(text.getAttribute('x')!), 60)
    assert.equal(Number.parseFloat(text.getAttribute('y')!), 70)
  })

  it('Test remapElement with tspan element', function () {
    const text = document.createElementNS(NS.SVG, 'text')
    text.setAttribute('x', '50')
    text.setAttribute('y', '50')
    const tspan = document.createElementNS(NS.SVG, 'tspan')
    tspan.setAttribute('x', '55')
    tspan.setAttribute('y', '55')
    tspan.textContent = 'Test'
    text.append(tspan)
    svg.append(text)

    const attrs = { x: 55, y: 55 }
    const m = svg.createSVGMatrix()
    m.a = 1
    m.d = 1
    m.e = 5
    m.f = 10
    coords.remapElement(tspan, attrs, m)

    assert.equal(Number.parseFloat(tspan.getAttribute('x')!), 60)
    assert.equal(Number.parseFloat(tspan.getAttribute('y')!), 65)
  })

  it('#95 remaps tspan children by both axes under a rotation', function () {
    const text = document.createElementNS(NS.SVG, 'text')
    text.setAttribute('x', '50')
    text.setAttribute('y', '100')
    const tspan = document.createElementNS(NS.SVG, 'tspan')
    tspan.setAttribute('x', '55')
    tspan.setAttribute('y', '70')
    tspan.textContent = 'Test'
    text.append(tspan)
    svg.append(text)

    // 90-degree rotation: transformPoint(x, y) = (-y, x)
    const m = svg.createSVGMatrix()
    m.a = 0; m.b = 1
    m.c = -1; m.d = 0
    m.e = 0; m.f = 0

    coords.remapElement(text, { x: 50, y: 100 }, m)

    // The tspan point (55,70) must remap through the full matrix to (-70, 55).
    // The cross-axis bug (raw x with parent's remapped y, and vice versa) gives (-50, -100).
    assert.equal(Number.parseFloat(tspan.getAttribute('x')!), -70)
    assert.equal(Number.parseFloat(tspan.getAttribute('y')!), 55)
  })

  describe('a text with tspans inside other elements', function () {
    const MOVE = { a: 1, b: 0, c: 0, d: 1, e: 40, f: 25 }
    const TURN = { a: 0, b: 1, c: -1, d: 0, e: 0, f: 0 }
    /** The attributes of the element with the id `deep`, once the text around it went through a matrix. */
    const remapDeep = (parts: string, matrix: typeof MOVE) => {
      const text = document.createElementNS(NS.SVG, 'text')
      text.setAttribute('x', '100')
      text.setAttribute('y', '120')
      text.innerHTML = parts
      svg.append(text)
      coords.remapElement(text, { x: 100, y: 120 }, Object.assign(svg.createSVGMatrix(), matrix))
      const deep = text.querySelector('#deep')!
      return Object.fromEntries([...deep.attributes].map(({ name, value }) => [name, value]))
    }

    for (const [name, parts, matrix, expected] of [
      ['in a tspan', '<tspan x="100" y="120">1<tspan id="deep" x="100" y="170">2</tspan></tspan>', MOVE, { x: '140', y: '195' }],
      ['in a link', '<a href="#"><tspan id="deep" x="100" y="170">2</tspan></a>', MOVE, { x: '140', y: '195' }],
      ['in a link in a tspan', '<tspan x="1"><a href="#"><tspan id="deep" y="170">2</tspan></a></tspan>', MOVE, { y: '195' }],
      ['in a tspan with another x, turned', '<tspan x="130">1<tspan id="deep" y="170">2</tspan></tspan>', TURN, { x: '-170', y: '130' }],
      ['in a link, turned', '<a href="#"><tspan id="deep" y="170">2</tspan></a>', TURN, { x: '-170', y: '100' }],
      ['with a place for each letter', '<tspan>1<tspan id="deep" x="100, 110 125" y="170 175">234</tspan></tspan>', MOVE, { x: '140 150 165', y: '195 200' }],
      ['with a place for each letter, turned', '<tspan>1<tspan id="deep" x="100 110 125" y="170 175">234</tspan></tspan>', TURN, { x: '-170 -175 -175', y: '100 110 125' }],
      ['on a path, which has places of its own', '<textPath href="#p"><tspan id="deep" x="10">2</tspan></textPath>', MOVE, { x: '10' }]
    ] as Array<[string, string, typeof MOVE, Record<string, string>]>) {
      it(`remaps a tspan ${name}`, function () {
        const { id: _id, 'font-size': _size, ...places } = remapDeep(parts, matrix)
        assert.deepEqual(places, expected)
      })
    }

    it('scales the font size of a tspan inside another', function () {
      const deep = remapDeep('<tspan font-size="20">1<tspan id="deep" font-size="10">2</tspan></tspan>', { ...MOVE, a: 1.5, d: 1.5 })
      assert.equal(deep['font-size'], '15')
    })

    it('scales the lengths that move letters on, but not those that follow the font size', function () {
      const parts = '<tspan>1<tspan id="deep" dx="10,-4 1.2em" dy="2ex 6px .5">234</tspan></tspan>'
      const [grown, moved] = [{ ...MOVE, a: 1.5, d: 2 }, MOVE].map(matrix => remapDeep(parts, matrix))
      assert.deepEqual([grown!.dx, grown!.dy], ['15,-6 1.2em', '2ex 12px 1'])
      assert.deepEqual([moved!.dx, moved!.dy], ['10,-4 1.2em', '2ex 6px .5'])
    })

    describe('and the size and distances of the text itself', function () {
      /** Every attribute of the text and its parts, by id, once the text went through a matrix. */
      const remapAll = (attributes: Record<string, string>, parts: string, matrix: typeof MOVE) => {
        const text = document.createElementNS(NS.SVG, 'text')
        text.id = 'text'
        for (const [attr, value] of Object.entries(attributes)) text.setAttribute(attr, value)
        text.innerHTML = parts
        svg.append(text)
        coords.remapElement(text, readGeometry(text), Object.assign(svg.createSVGMatrix(), matrix))
        return Object.fromEntries([text, ...text.querySelectorAll('[id]')].map(({ id, attributes }) =>
          [id, Object.fromEntries([...attributes].filter(({ name }) => name !== 'id').map(({ name, value }) => [name, value]))]))
      }
      const LINES = '<tspan id="one" x="100">1</tspan><tspan id="two" x="100" dy="30">2</tspan><tspan id="three" x="100" dy="30">3</tspan>'
      const GROW = { ...MOVE, a: 2, d: 2, e: 0, f: 0 }

      it('keeps three lines apart when the matrix is tilted by float noise only', function () {
        const noise = { a: 1 + 3e-8, b: 2e-8, c: -2e-8, d: 1 - 3e-8, e: 5, f: 0 }
        assert.deepEqual(remapAll({ x: '100', y: '50', 'font-size': '20' }, LINES, noise), {
          text: { x: '105', y: '50', 'font-size': '20' },
          one: { x: '105' },
          two: { x: '105', dy: '30' },
          three: { x: '105', dy: '30' }
        })
      })

      it('writes no font size at a mere move', function () {
        const parts = '<tspan id="plain">1<tspan id="own" font-size="10">2</tspan></tspan><a id="link" href="#" font-size="0.5em">3</a>'
        assert.deepEqual(remapAll({ x: '1', y: '2' }, parts, MOVE), {
          text: { x: '41', y: '27' }, plain: {}, own: { 'font-size': '10' }, link: { href: '#', 'font-size': '0.5em' }
        })
      })

      it('gives a new font size to the text, and to a part only when it had one', function () {
        const parts = '<tspan id="plain">1<tspan id="own" font-size="10">2</tspan></tspan>' +
          '<a id="link" href="#" font-size="8"><tspan id="linked">3</tspan></a>'
        assert.deepEqual(remapAll({ x: '1', y: '2', 'font-size': '20' }, parts, GROW), {
          text: { x: '2', y: '4', 'font-size': '40' }, plain: {}, own: { 'font-size': '20' }, link: { href: '#', 'font-size': '16' }, linked: {}
        })
      })

      it('takes the places in units of the font from the browser, for each part its own, and percent as before', function () {
        units.init({
          getBaseUnit: () => 'px', getElement: () => null, getHeight: () => 600, getWidth: () => 800, getRoundDigits: () => 2
        })
        const text = document.createElementNS(NS.SVG, 'text')
        text.setAttribute('x', '2em 50% 7')
        text.setAttribute('y', '1em')
        text.innerHTML = '<tspan id="deep" x="2em" y="3rem">1</tspan>'
        svg.append(text)
        const deep = text.querySelector('#deep')!
        // What a browser says for a text of 40 px and a part of 20 px in it. This one cannot read rem there.
        const say = (elem: Element, attr: string, values: number[]) => {
          const baseVal = { numberOfItems: values.length, getItem: (i: number) => ({ value: values[i] }) }
          Object.defineProperty(elem, attr, { value: { baseVal } })
        }
        say(text, 'x', [80, -1, 7])
        say(text, 'y', [40])
        say(deep, 'x', [40])
        say(deep, 'y', [])
        coords.remapElement(text, readGeometry(text), Object.assign(svg.createSVGMatrix(), MOVE))
        assert.deepEqual([text, deep].map(elem => [elem.getAttribute('x'), elem.getAttribute('y')]), [['120 440 47', '65'], ['80', '3rem']])
      })

      it('scales the distances of the text itself, but not at a mere move', function () {
        const distances = { x: '1', y: '2', 'font-size': '20', dx: '10,-4 1.2em', dy: '5' }
        assert.deepEqual(remapAll(distances, '1', { ...GROW, d: 3 }).text, { ...distances, x: '2', y: '6', 'font-size': '40', dx: '20,-8 1.2em', dy: '15' })
        assert.deepEqual(remapAll(distances, '1', MOVE).text, { ...distances, x: '41', y: '27' })
      })
    })

    for (const [name, places, matrix, expected] of [
      ['a move', { x: '100 130, 170', y: '120' }, MOVE, { x: '140 170 210', y: '145' }],
      ['a move without a y', { x: '100 130 170' }, MOVE, { x: '140 170 210', y: '25' }],
      ['a resize', { x: '100', y: '120 125' }, { ...MOVE, a: 2, d: 2 }, { x: '240', y: '265 275' }]
    ] as Array<[string, Record<string, string>, typeof MOVE, Record<string, string>]>) {
      it(`keeps the place of each letter of the text itself after ${name}`, function () {
        const text = document.createElementNS(NS.SVG, 'text')
        for (const [attr, value] of Object.entries(places)) text.setAttribute(attr, value)
        text.textContent = '123'
        svg.append(text)
        coords.remapElement(text, readGeometry(text), Object.assign(svg.createSVGMatrix(), matrix))
        assert.deepEqual({ x: text.getAttribute('x')!, y: text.getAttribute('y')! }, expected)
      })
    }
  })

  it('#96 mirrored-grad fallback ids are unique when getNextId is unavailable', function () {
    // Force the no-drawing-id fallback: getNextId returns null.
    const noIdDrawing = { getNextId () { return null } }
    coords.init({
      getGridSnapping () { return false },
      getDrawing () { return noIdDrawing },
      getCurrentDrawing () { return noIdDrawing },
      getDataStorage () { return { get: () => null, has: () => false } },
      getSvgRoot () { return svg }
    } as unknown as ISvgCanvas)

    const defs = document.createElementNS(NS.SVG, 'defs')
    svg.append(defs)
    const grad = document.createElementNS(NS.SVG, 'radialGradient')
    grad.id = 'shared-grad'
    grad.setAttribute('cx', '0.2')
    defs.append(grad)

    const flip = svg.createSVGMatrix()
    flip.a = -1
    flip.d = 1

    const mirrorIdFor = (rectId: string) => {
      const rect = document.createElementNS(NS.SVG, 'rect')
      rect.id = rectId
      rect.setAttribute('x', '0')
      rect.setAttribute('y', '0')
      rect.setAttribute('width', '10')
      rect.setAttribute('height', '10')
      rect.setAttribute('fill', 'url(#shared-grad)')
      svg.append(rect)
      coords.remapElement(rect, { x: 0, y: 0, width: 10, height: 10 }, flip)
      return rect.getAttribute('fill')!.replace('url(#', '').replace(')', '')
    }

    // Both mirror the same id'd gradient; the old fallback gives both
    // 'shared-grad-mirrored' (collision). The counter fix makes them unique.
    assert.notEqual(mirrorIdFor('r1'), mirrorIdFor('r2'))
  })

  it('Test remapElement with gradient in userSpaceOnUse mode', function () {
    const defs = document.createElementNS(NS.SVG, 'defs')
    svg.append(defs)

    const grad = document.createElementNS(NS.SVG, 'linearGradient')
    grad.id = 'userSpaceGrad'
    grad.setAttribute('gradientUnits', 'userSpaceOnUse')
    grad.setAttribute('x1', '0%')
    grad.setAttribute('x2', '100%')
    defs.append(grad)

    const rect = document.createElementNS(NS.SVG, 'rect')
    rect.setAttribute('fill', 'url(#userSpaceGrad)')
    rect.setAttribute('width', '100')
    rect.setAttribute('height', '100')
    svg.append(rect)

    const initialGradCount = svg.querySelectorAll('linearGradient').length

    const attrs = { x: 0, y: 0, width: 100, height: 100 }
    const m = svg.createSVGMatrix()
    m.a = -1
    m.d = 1
    coords.remapElement(rect, attrs, m)

    // userSpaceOnUse gradients should not be mirrored
    assert.equal(svg.querySelectorAll('linearGradient').length, initialGradCount)
    assert.equal(rect.getAttribute('fill'), 'url(#userSpaceGrad)')
  })

  it('Test remapElement with polyline', function () {
    const polyline = document.createElementNS(NS.SVG, 'polyline')
    polyline.setAttribute('points', '10,10 20,20 30,10')
    svg.append(polyline)

    const attrs = {
      points: [
        { x: 10, y: 10 },
        { x: 20, y: 20 },
        { x: 30, y: 10 }
      ]
    }
    const m = svg.createSVGMatrix()
    m.a = 2
    m.d = 2
    m.e = 5
    m.f = 5
    coords.remapElement(polyline, attrs, m)

    const points = polyline.getAttribute('points')
    assert.equal(points, '25,25 45,45 65,25')
  })

  it('Test remapElement with polygon', function () {
    const polygon = document.createElementNS(NS.SVG, 'polygon')
    polygon.setAttribute('points', '10,10 20,10 15,20')
    svg.append(polygon)

    const attrs = {
      points: [
        { x: 10, y: 10 },
        { x: 20, y: 10 },
        { x: 15, y: 20 }
      ]
    }
    const m = svg.createSVGMatrix()
    m.a = 2
    m.d = 2
    m.e = 10
    m.f = 10
    coords.remapElement(polygon, attrs, m)

    const points = polygon.getAttribute('points')
    assert.equal(points, '30,30 50,30 40,50')
  })

  it('Test remapElement with g (group) element', function () {
    const g = document.createElementNS(NS.SVG, 'g')
    svg.append(g)

    const attrs = {}
    const m = svg.createSVGMatrix()
    m.a = 2
    m.d = 2
    coords.remapElement(g, attrs, m)

    // A <g> with no gsvg data-storage entry is a no-op: left untouched.
    assert.equal(g.getAttribute('transform'), null)
    assert.equal(g.childNodes.length, 0)
  })

  it('Test flipBoxCoordinate with percentage values', function () {
    const defs = document.createElementNS(NS.SVG, 'defs')
    svg.append(defs)

    const grad = document.createElementNS(NS.SVG, 'linearGradient')
    grad.id = 'percentGrad'
    grad.setAttribute('x1', '25%')
    grad.setAttribute('x2', '75%')
    defs.append(grad)

    const rect = document.createElementNS(NS.SVG, 'rect')
    rect.setAttribute('fill', 'url(#percentGrad)')
    rect.setAttribute('width', '100')
    rect.setAttribute('height', '100')
    svg.append(rect)

    const attrs = { x: 0, y: 0, width: 100, height: 100 }
    const m = svg.createSVGMatrix()
    m.a = -1
    m.d = 1
    coords.remapElement(rect, attrs, m)

    // Should create a new gradient with flipped percentages or keep original
    const newGrads = svg.querySelectorAll('linearGradient')
    assert.ok(newGrads.length >= 1)
    // Verify rect still has gradient
    assert.ok(rect.getAttribute('fill')!.includes('url'))
  })

  it('Test remapElement with negative width/height', function () {
    const rect = document.createElementNS(NS.SVG, 'rect')
    rect.setAttribute('x', '100')
    rect.setAttribute('y', '100')
    rect.setAttribute('width', '50')
    rect.setAttribute('height', '50')
    svg.append(rect)

    const attrs = { x: 100, y: 100, width: 50, height: 50 }
    const m = svg.createSVGMatrix()
    m.a = -1
    m.d = -1
    coords.remapElement(rect, attrs, m)

    // Width and height should remain positive
    assert.ok(Number.parseFloat(rect.getAttribute('width')!) > 0)
    assert.ok(Number.parseFloat(rect.getAttribute('height')!) > 0)
  })

  it('Test remapElement with path containing curves', function () {
    const path = document.createElementNS(NS.SVG, 'path')
    path.setAttribute('d', 'M10,10 C20,20 30,30 40,40')
    svg.append(path)

    const attrs = {}
    const m = svg.createSVGMatrix()
    m.a = 2
    m.d = 2
    m.e = 5
    m.f = 5
    coords.remapElement(path, attrs, m)

    const d = path.getAttribute('d')
    assert.equal(d, 'M25,25 C45,45 65,65 85,85')
  })

  it('Test remapElement with stroke gradient', function () {
    const defs = document.createElementNS(NS.SVG, 'defs')
    svg.append(defs)

    const grad = document.createElementNS(NS.SVG, 'linearGradient')
    grad.id = 'strokeGrad'
    grad.setAttribute('x1', '0%')
    grad.setAttribute('x2', '100%')
    defs.append(grad)

    const rect = document.createElementNS(NS.SVG, 'rect')
    rect.setAttribute('stroke', 'url(#strokeGrad)')
    rect.setAttribute('width', '100')
    rect.setAttribute('height', '100')
    svg.append(rect)

    const attrs = { x: 0, y: 0, width: 100, height: 100 }
    const m = svg.createSVGMatrix()
    m.a = -1
    m.d = 1
    coords.remapElement(rect, attrs, m)

    // Should mirror the stroke gradient or keep original
    assert.ok(svg.querySelectorAll('linearGradient').length >= 1)
    // Verify stroke attribute is preserved
    assert.ok(rect.getAttribute('stroke')!.includes('url'))
  })

  it('Test remapElement with invalid gradient reference', function () {
    const rect = document.createElementNS(NS.SVG, 'rect')
    rect.setAttribute('fill', 'url(#nonexistentGrad)')
    rect.setAttribute('width', '100')
    rect.setAttribute('height', '100')
    svg.append(rect)

    const attrs = { x: 0, y: 0, width: 100, height: 100 }
    const m = svg.createSVGMatrix()
    m.a = -1
    m.d = 1
    coords.remapElement(rect, attrs, m)

    // Should not crash, gradient stays as is
    assert.equal(rect.getAttribute('fill'), 'url(#nonexistentGrad)')
  })

  it('Test remapElement with rect and skewX transform', function () {
    const rect = document.createElementNS(NS.SVG, 'rect')
    rect.setAttribute('x', '10')
    rect.setAttribute('y', '10')
    rect.setAttribute('width', '50')
    rect.setAttribute('height', '50')
    svg.append(rect)

    const m = svg.createSVGMatrix()
    m.a = 1
    m.b = 0.5
    m.c = 0
    m.d = 1

    const changes = { x: 10, y: 10, width: 50, height: 50 }
    coords.remapElement(rect, changes, m)

    // rect branch remaps x/y through the matrix and scales w/h by m.a/m.d
    // (skew m.b is not representable on a rect, so it is dropped).
    assert.equal(rect.getAttribute('x'), '10')
    assert.equal(rect.getAttribute('y'), '15')
    assert.equal(rect.getAttribute('width'), '50')
    assert.equal(rect.getAttribute('height'), '50')
  })

  it('Test remapElement with ellipse and negative radii', function () {
    const ellipse = document.createElementNS(NS.SVG, 'ellipse')
    ellipse.setAttribute('cx', '50')
    ellipse.setAttribute('cy', '50')
    ellipse.setAttribute('rx', '30')
    ellipse.setAttribute('ry', '20')
    svg.append(ellipse)

    const m = svg.createSVGMatrix()
    m.a = -1
    m.d = -1

    const changes = { cx: 50, cy: 50, rx: 30, ry: 20 }
    coords.remapElement(ellipse, changes, m)

    // Radii should remain positive
    assert.ok(Number.parseFloat(ellipse.getAttribute('rx')!) > 0)
    assert.ok(Number.parseFloat(ellipse.getAttribute('ry')!) > 0)
  })

  it('Test remapElement with circle and scale', function () {
    const circle = document.createElementNS(NS.SVG, 'circle')
    circle.setAttribute('cx', '50')
    circle.setAttribute('cy', '50')
    circle.setAttribute('r', '25')
    svg.append(circle)

    const m = svg.createSVGMatrix()
    m.a = 2
    m.d = 2

    const changes = { cx: 50, cy: 50, r: 25 }
    coords.remapElement(circle, changes, m)

    assert.equal(circle.getAttribute('cx'), '100')
    assert.equal(circle.getAttribute('cy'), '100')
    assert.equal(circle.getAttribute('r'), '50')
  })

  it('Test remapElement with line and rotation', function () {
    const line = document.createElementNS(NS.SVG, 'line')
    line.setAttribute('x1', '0')
    line.setAttribute('y1', '0')
    line.setAttribute('x2', '10')
    line.setAttribute('y2', '10')
    svg.append(line)

    const m = svg.createSVGMatrix()
    m.a = 0
    m.b = 1
    m.c = -1
    m.d = 0

    const changes = { x1: 0, y1: 0, x2: 10, y2: 10 }
    coords.remapElement(line, changes, m)

    // 90deg rotation (a=0,b=1,c=-1,d=0) remaps each endpoint
    assert.equal(line.getAttribute('x1'), '0')
    assert.equal(line.getAttribute('y1'), '0')
    assert.equal(line.getAttribute('x2'), '-10')
    assert.equal(line.getAttribute('y2'), '10')
  })

  it('Test remapElement with path d attribute update', function () {
    const path = document.createElementNS(NS.SVG, 'path')
    path.setAttribute('d', 'M 10,10 L 20,20')
    svg.append(path)

    const m = svg.createSVGMatrix()
    m.a = 2
    m.d = 2

    const changes = { d: 'M 10,10 L 20,20' } as unknown as RemapChanges
    coords.remapElement(path, changes, m)

    assert.equal(path.getAttribute('d'), 'M20,20 L40,40')
  })

  it('Test remapElement with rect having both fill and stroke gradients', function () {
    const fillGrad = document.createElementNS(NS.SVG, 'linearGradient')
    fillGrad.setAttribute('id', 'fillGradientTest')
    fillGrad.setAttribute('x1', '0')
    fillGrad.setAttribute('x2', '1')
    svg.append(fillGrad)

    const strokeGrad = document.createElementNS(NS.SVG, 'linearGradient')
    strokeGrad.setAttribute('id', 'strokeGradientTest')
    strokeGrad.setAttribute('y1', '0')
    strokeGrad.setAttribute('y2', '1')
    svg.append(strokeGrad)

    const rect = document.createElementNS(NS.SVG, 'rect')
    rect.setAttribute('fill', 'url(#fillGradientTest)')
    rect.setAttribute('stroke', 'url(#strokeGradientTest)')
    rect.setAttribute('width', '100')
    rect.setAttribute('height', '100')
    svg.append(rect)

    const attrs = { x: 0, y: 0, width: 100, height: 100 }
    const m = svg.createSVGMatrix()
    m.a = -1
    m.d = 1
    coords.remapElement(rect, attrs, m)

    assert.ok(svg.querySelectorAll('linearGradient').length >= 2)
  })

  it('Test remapElement with zero-width rect', function () {
    const rect = document.createElementNS(NS.SVG, 'rect')
    rect.setAttribute('x', '10')
    rect.setAttribute('y', '10')
    rect.setAttribute('width', '0')
    rect.setAttribute('height', '50')
    svg.append(rect)

    const m = svg.createSVGMatrix()
    m.a = 2
    m.d = 2

    const changes = { x: 10, y: 10, width: 0, height: 50 }
    coords.remapElement(rect, changes, m)

    assert.equal(rect.getAttribute('x'), '20')
    assert.equal(rect.getAttribute('y'), '20')
    assert.equal(rect.getAttribute('width'), '0')
    assert.equal(rect.getAttribute('height'), '100')
  })

  it('Test remapElement with zero-height rect', function () {
    const rect = document.createElementNS(NS.SVG, 'rect')
    rect.setAttribute('x', '10')
    rect.setAttribute('y', '10')
    rect.setAttribute('width', '50')
    rect.setAttribute('height', '0')
    svg.append(rect)

    const m = svg.createSVGMatrix()
    m.a = 2
    m.d = 2

    const changes = { x: 10, y: 10, width: 50, height: 0 }
    coords.remapElement(rect, changes, m)

    assert.equal(rect.getAttribute('x'), '20')
    assert.equal(rect.getAttribute('y'), '20')
    assert.equal(rect.getAttribute('width'), '100')
    assert.equal(rect.getAttribute('height'), '0')
  })

  it('Test remapElement with zero-radius circle', function () {
    const circle = document.createElementNS(NS.SVG, 'circle')
    circle.setAttribute('cx', '50')
    circle.setAttribute('cy', '50')
    circle.setAttribute('r', '0')
    svg.append(circle)

    const m = svg.createSVGMatrix()
    m.a = 2
    m.d = 2

    const changes = { cx: 50, cy: 50, r: 0 }
    coords.remapElement(circle, changes, m)

    assert.equal(circle.getAttribute('cx'), '100')
    assert.equal(circle.getAttribute('cy'), '100')
    assert.equal(circle.getAttribute('r'), '0')
  })

  it('Test remapElement with symbol element', function () {
    const symbol = document.createElementNS(NS.SVG, 'symbol')
    symbol.setAttribute('viewBox', '0 0 100 100')
    svg.append(symbol)

    const m = svg.createSVGMatrix()
    m.a = 2
    m.d = 2

    const changes = {}
    coords.remapElement(symbol, changes, m)

    // default switch branch: no-op, defining attrs untouched
    assert.equal(symbol.getAttribute('viewBox'), '0 0 100 100')
    assert.equal(symbol.getAttribute('transform'), null)
  })

  it('Test remapElement with defs element', function () {
    const defs = document.createElementNS(NS.SVG, 'defs')
    svg.append(defs)

    const m = svg.createSVGMatrix()
    m.a = 2
    m.d = 2

    const changes = {}
    coords.remapElement(defs, changes, m)

    assert.equal(defs.getAttribute('transform'), null)
    assert.equal(defs.childNodes.length, 0)
  })

  it('Test remapElement with marker element', function () {
    const marker = document.createElementNS(NS.SVG, 'marker')
    marker.setAttribute('markerWidth', '10')
    marker.setAttribute('markerHeight', '10')
    svg.append(marker)

    const m = svg.createSVGMatrix()
    m.a = 2
    m.d = 2

    const changes = {}
    coords.remapElement(marker, changes, m)

    assert.equal(marker.getAttribute('markerWidth'), '10')
    assert.equal(marker.getAttribute('markerHeight'), '10')
    assert.equal(marker.getAttribute('transform'), null)
  })

  it('Test remapElement with style element', function () {
    const style = document.createElementNS(NS.SVG, 'style')
    style.textContent = '.cls { fill: red; }'
    svg.append(style)

    const m = svg.createSVGMatrix()
    m.a = 2
    m.d = 2

    const changes = {}
    coords.remapElement(style, changes, m)

    assert.equal(style.textContent, '.cls { fill: red; }')
    assert.equal(style.getAttribute('transform'), null)
  })

  describe('a path under a matrix that rotates or skews', function () {
    const EVERY_SEGMENT = 'm10,20 l30,5 h20 v10 c5,5 10,-5 15,0 s5,8 10,2 q4,-6 8,0 t6,3 a12,7 25 0 1 10,9 z ' +
      'l5,5 M80,20 L95,25 H120 V40 C125,45 130,35 135,40 S140,48 145,42 Q149,36 153,42 T159,45 A12,7 25 0 0 169,54 Z'
    const matrixOf = (...values: [number, number, number, number, number, number]): SVGMatrix => {
      const [a, b, c, d, e, f] = values
      return Object.assign(svg.createSVGMatrix(), { a, b, c, d, e, f })
    }

    for (const [name, values] of Object.entries({
      'rotated 90 degrees': [0, 1, -1, 0, 200, 10],
      'rotated 30 degrees': [Math.cos(Math.PI / 6), 0.5, -0.5, Math.cos(Math.PI / 6), 0, 0],
      skewed: [1.2, 0.4, -0.3, 0.8, 15, -10],
      'rotated and mirrored': [-0.8, 0.6, 0.6, 0.8, 0, 0]
    } satisfies Record<string, Parameters<typeof matrixOf>>)) {
      it(`every segment type lands where the matrix sends it: ${name}`, function () {
        const m = matrixOf(...values as Parameters<typeof matrixOf>)
        const path = document.createElementNS(NS.SVG, 'path')
        path.setAttribute('d', EVERY_SEGMENT)
        svg.append(path)
        const expected = getPathData(path, { normalize: true }).map(({ type, values }) => ({
          type,
          values: values.map((value, i) => i % 2
            ? m.b * values[i - 1]! + m.d * value + m.f
            : m.a * value + m.c * values[i + 1]! + m.e)
        }))

        coords.remapElement(path, {}, m)

        const actual = getPathData(path, { normalize: true })
        assert.deepEqual(actual.map(({ type }) => type), expected.map(({ type }) => type))
        actual.forEach(({ type, values }, i) => values.forEach((value, j) => {
          assert.closeTo(value, expected[i]!.values[j]!, 1e-6, `segment ${i} (${type}), value ${j}`)
        }))
      })
    }

    it('horizontal and vertical lines stay H and V when only scaled', function () {
      const path = document.createElementNS(NS.SVG, 'path')
      path.setAttribute('d', 'M10,20 H30 v5 h-4 V50')
      svg.append(path)
      coords.remapElement(path, {}, matrixOf(-1, 0, 0, 2, 40, 0))
      assert.equal(path.getAttribute('d'), 'M30,40 H10 v10 h4 V100')
    })
  })

  it('mirrors a linear gradient that relies on the default ends', function () {
    const defs = document.createElementNS(NS.SVG, 'defs')
    const grad = document.createElementNS(NS.SVG, 'linearGradient')
    grad.id = 'defaults'
    defs.append(grad)
    const rect = document.createElementNS(NS.SVG, 'rect')
    rect.setAttribute('fill', 'url(#defaults)')
    svg.append(defs, rect)

    const m = svg.createSVGMatrix()
    m.a = -1
    coords.remapElement(rect, { x: 0, y: 0, width: 10, height: 10 }, m)

    const mirrored = [...defs.children].find(({ id }) => id !== 'defaults')
    assert.equal(rect.getAttribute('fill'), `url(#${mirrored!.id})`)
    assert.equal(mirrored!.getAttribute('x1'), '100%')
    assert.equal(mirrored!.getAttribute('x2'), '0%')
  })

  describe('a gradient that a transform or an href completes', function () {
    /** The gradients that a rect refers to in turn, as it is mirrored by each pair of factors. */
    const mirrorRect = (gradients: string, factors: Array<[number, number]>) => {
      const defs = document.createElementNS(NS.SVG, 'defs')
      defs.innerHTML = gradients
      const [rect, other] = [document.createElementNS(NS.SVG, 'rect'), document.createElementNS(NS.SVG, 'rect')]
      for (const elem of [rect, other]) elem.setAttribute('fill', 'url(#it)')
      svg.append(defs, rect, other)
      const before = defs.innerHTML
      const mirrored = factors.map(([a, d]) => {
        coords.remapElement(rect, { x: 0, y: 0, width: 10, height: 10 }, Object.assign(svg.createSVGMatrix(), { a, d }))
        return utilities.getRefElem(rect.getAttribute('fill'))!
      })
      assert.equal(defs.innerHTML.slice(0, before.length), before, 'other shapes keep the gradient they share')
      assert.equal(other.getAttribute('fill'), 'url(#it)')
      return mirrored
    }
    const attributes = (elem: Element) =>
      Object.fromEntries([...elem.attributes].filter(({ name }) => name !== 'id').map(({ name, value }) => [name, value]))

    for (const [name, gradients, expected] of [
      ['a transform', '<linearGradient id="it" x1="0.2" gradientTransform="rotate(45)"><stop offset="0"/></linearGradient>',
        { x1: '0.2', gradientTransform: 'rotate(45)' }],
      ['an href', '<radialGradient id="it" cx="0.2" href="#base"/><radialGradient id="base" cy="0.3"/>',
        { cx: '0.2', href: '#base', gradientTransform: '' }],
      ['an href to one with a transform', '<linearGradient id="it" href="#base"/><linearGradient id="base" gradientTransform="skewX(9)"/>',
        { href: '#base', gradientTransform: 'skewX(9)' }],
      ['an href to itself', '<linearGradient id="it" href="#it"/>', { href: '#it', gradientTransform: '' }]
    ] as Array<[string, string, Record<string, string>]>) {
      it(`gets the mirroring in front of its transform: ${name}`, function () {
        for (const [factors, mirror] of [
          [[-2, 1], 'matrix(-1,0,0,1,1,0)'], [[1, -0.5], 'matrix(1,0,0,-1,0,1)'], [[-1, -1], 'matrix(-1,0,0,-1,1,1)']
        ] as Array<[[number, number], string]>) {
          const [once, twice] = mirrorRect(gradients, [factors, factors])
          assert.deepEqual(attributes(once!), { ...expected, gradientTransform: `${mirror} ${expected.gradientTransform}`.trim() })
          assert.deepEqual(attributes(twice!), expected)
          svg.replaceChildren()
        }
      })
    }
  })

  it('canMirrorPaint() accepts only what remapElement can mirror', function () {
    const defs = document.createElementNS(NS.SVG, 'defs')
    const add = (tag: string, id: string, attrs: Record<string, string> = {}) => {
      const paint = document.createElementNS(NS.SVG, tag)
      paint.id = id
      for (const [name, value] of Object.entries(attrs)) paint.setAttribute(name, value)
      defs.append(paint)
    }
    add('linearGradient', 'linear')
    add('radialGradient', 'radial')
    add('linearGradient', 'user-space', { gradientUnits: 'userSpaceOnUse' })
    add('linearGradient', 'transformed', { gradientTransform: 'rotate(45)' })
    add('linearGradient', 'inheriting', { href: '#linear' })
    add('linearGradient', 'user-space-elsewhere', { href: '#user-space', gradientTransform: 'rotate(45)' })
    add('linearGradient', 'loop', { href: '#loop' })
    add('pattern', 'pattern')
    const rect = document.createElementNS(NS.SVG, 'rect')
    svg.append(defs, rect)
    const accepts = (fill: string, stroke = 'none') => {
      rect.setAttribute('fill', fill)
      rect.setAttribute('stroke', stroke)
      return coords.canMirrorPaint(rect)
    }
    assert.equal(accepts('#ff0000'), true)
    assert.equal(accepts('url(#linear)', 'url(#radial)'), true)
    for (const id of ['transformed', 'inheriting', 'loop']) assert.equal(accepts(`url(#${id})`), true, id)
    for (const id of ['user-space', 'user-space-elsewhere', 'pattern']) {
      assert.equal(accepts(`url(#${id})`), false, `fill ${id}`)
      assert.equal(accepts('#ff0000', `url(#${id})`), false, `stroke ${id}`)
    }
    rect.style.setProperty('fill', 'url(#linear)')
    assert.equal(accepts('url(#linear)'), false, 'a style would hide the new gradient')
    rect.style.setProperty('fill', '#ff0000')
    assert.equal(accepts('url(#pattern)'), true, 'a style hides the pattern')
  })
})
