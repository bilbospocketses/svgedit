// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import SvgCanvas from '../../packages/svgcanvas/svgcanvas.js'
import { NS } from '../../packages/svgcanvas/core/namespaces.js'
import { createSvgCanvasFixture } from './helpers/createSvgCanvasFixture.js'
import { inUrl } from './helpers/referenceSpellings.js'

let svgCanvas: SvgCanvas
let rect: Element

const gradient = (attrs: Record<string, string>, colors = ['#ff0000', '#0000ff']): Element => {
  const grad = document.createElementNS(NS.SVG, attrs.r ? 'radialGradient' : 'linearGradient')
  for (const [name, value] of Object.entries(attrs)) grad.setAttribute(name, value)
  colors.forEach((color, i) => {
    const stop = document.createElementNS(NS.SVG, 'stop')
    stop.setAttribute('offset', String(i))
    stop.setAttribute('stop-color', color)
    stop.setAttribute('stop-opacity', '1')
    grad.append(stop)
  })
  return grad
}

const apply = (grad: Element): void => {
  const type = grad.tagName as 'linearGradient' | 'radialGradient'
  svgCanvas.setPaint('fill', new SvgCanvas.Paint({ alpha: 100, [type]: grad }))
}

const inDefs = (): Element[] =>
  [...svgCanvas.getSvgContent().querySelectorAll('defs linearGradient, defs radialGradient')]

const line = { x1: '0', y1: '0', x2: '1', y2: '0' }
const circle = { cx: '0.5', cy: '0.5', r: '0.5', fx: '0.5', fy: '0.5' }

beforeEach(() => {
  svgCanvas = createSvgCanvasFixture()
  rect = svgCanvas.addSVGElementsFromJson({ element: 'rect', attr: { id: 'r', x: 0, y: 0, width: 10, height: 10 } })
  svgCanvas.selectOnly([rect])
})

describe('applying a gradient looks for a matching one', () => {
  it.each([['linear', line], ['radial', circle]])('reuses a %s gradient with the same shape and stops', (_name, attrs) => {
    apply(gradient(attrs))
    apply(gradient(attrs))
    expect(inDefs()).toHaveLength(1)
    expect(rect.getAttribute('fill')).toBe(`url(#${inDefs()[0]!.id})`)
  })

  it('adds a gradient whose line or stops differ', () => {
    apply(gradient(line))
    apply(gradient({ ...line, x1: '0.5' }))
    apply(gradient(line, ['#ff0000', '#00ff00']))
    expect(inDefs()).toHaveLength(3)
  })

  /** Put a gradient in <defs> as a loaded drawing would, then apply another and return what the shape uses. */
  const applyOver = (stored: Element, applied: Element): Element => {
    apply(gradient(line, ['#010101', '#020202']))
    stored.id = 'stored'
    inDefs()[0]!.replaceWith(stored)
    apply(applied)
    return inDefs().find((grad) => rect.getAttribute('fill') === `url(#${grad.id})`)!
  }
  const styled = (style: string): Element => {
    const grad = gradient(line)
    const stop = grad.querySelector('stop')!
    stop.setAttribute('style', style)
    return grad
  }
  const squeezed = 'translate(0.1,0) scale(0.8,1)'

  it.each<[string, () => Element, () => Element]>([
    ['spread method', () => gradient(line), () => gradient({ ...line, spreadMethod: 'reflect' })],
    ['spread method, back to the default', () => gradient({ ...line, spreadMethod: 'reflect' }), () => gradient(line)],
    ['angle', () => gradient(circle), () => gradient({ ...circle, gradientTransform: 'rotate(30,0.5,0.5)' })],
    ['ellipticity', () => gradient(circle), () => gradient({ ...circle, gradientTransform: squeezed })],
    ['focal radius', () => gradient(circle), () => gradient({ ...circle, fr: '0.2' })],
    ['units', () => gradient(line), () => gradient({ ...line, gradientUnits: 'userSpaceOnUse' })],
    ['stop color', () => gradient(line), () => gradient(line, ['#ff0000', '#0000fe'])],
    ['stop color in an inline style', () => gradient(line), () => styled('stop-color: #00ff00')],
    ['stop opacity in an inline style', () => gradient(line), () => styled('stop-opacity:0.5')],
    ['template through href', () => gradient({ ...line, href: '#other' }), () => gradient(line)],
    ['template through xlink:href', () => {
      const grad = gradient(line)
      grad.setAttributeNS(NS.XLINK, 'xlink:href', '#other')
      return grad
    }, () => gradient(line)],
    ['percentage in drawing units', () => gradient({ ...line, x2: '100%', gradientUnits: 'userSpaceOnUse' }),
      () => gradient({ ...line, gradientUnits: 'userSpaceOnUse' })]
  ])('applies a different %s', (_name, stored, applied) => {
    expect(applyOver(stored(), applied()).id).not.toBe('stored')
  })

  it.each<[string, () => Element, () => Element]>([
    ['the same spread method and transform',
      () => gradient({ ...circle, spreadMethod: 'repeat', gradientTransform: squeezed }),
      () => gradient({ ...circle, spreadMethod: 'repeat', gradientTransform: squeezed })],
    ['linear defaults left out', () => gradient({}),
      () => gradient({ ...line, spreadMethod: 'pad', gradientUnits: 'objectBoundingBox' })],
    ['radial defaults left out', () => gradient({ r: '50%' }), () => gradient({ ...circle, fr: '0', spreadMethod: 'pad' })],
    ['a focus that follows the center', () => gradient({ cx: '0.3', cy: '0.4', r: '0.5' }),
      () => gradient({ cx: '30%', cy: '40%', r: '0.5', fx: '0.3', fy: '0.4' })],
    ['a stop color in an inline style', () => styled('stop-color: #FF0000; stop-opacity: 1'), () => gradient(line)]
  ])('reuses a gradient with %s', (_name, stored, applied) => {
    expect(applyOver(stored(), applied()).id).toBe('stored')
    expect(inDefs()).toHaveLength(1)
  })

  it.each([...new Set(inUrl.map(([id]) => id))])('writes a reference browsers can read when it reuses id %j', (id) => {
    applyOver(gradient(line), gradient({ ...line, x1: '0.5' }))
    const stored = inDefs()[0]!
    stored.id = id
    apply(gradient(line))
    const fill = rect.getAttribute('fill')!
    expect(svgCanvas.getRefElem(fill)).toBe(stored)
    // An unquoted url() cannot hold these as they are, and a bare % could start an encoding.
    expect(fill.slice('url(#'.length, -1).replace(/%[\dA-F]{2}/g, '')).not.toMatch(/[\s"'()\\%#]/)
  })

  // The search is linear on purpose. An index keyed on a gradient's content would read every
  // one of these attributes too, because undo, import and extensions edit gradients in place.
  it('reads each stored gradient a few times, once per apply', () => {
    const readsPerStored = (count: number, make: (i: number) => Element): number => {
      apply(gradient(line, ['#010101', '#020202']))
      const stored = Array.from({ length: count }, (_, i) => {
        const grad = make(i)
        grad.id = `g${i}`
        return grad
      })
      inDefs()[0]!.parentElement!.replaceChildren(...stored)
      const spies = [vi.spyOn(Element.prototype, 'getAttribute'), vi.spyOn(Element.prototype, 'attributes', 'get')]
      apply(gradient(line))
      const reads = spies.flatMap((spy) => spy.mock.contexts as unknown[])
        .filter((el) => stored.some((grad) => grad.contains(el as Element))).length
      vi.restoreAllMocks()
      return reads / count
    }
    const otherLine = (i: number) => gradient({ ...line, x1: String((i + 1) / 1000) })
    const otherStops = (i: number) => gradient(line, ['#ff0000', '#' + (i + 1).toString(16).padStart(6, '0')])
    for (const count of [10, 100]) {
      expect(readsPerStored(count, otherLine)).toBe(1)
      expect(readsPerStored(count, otherStops)).toBe(3)
    }
  })
})
