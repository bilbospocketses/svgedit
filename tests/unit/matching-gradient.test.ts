// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import SvgCanvas from '../../packages/svgcanvas/svgcanvas.js'
import { NS } from '../../packages/svgcanvas/core/namespaces.js'
import { createSvgCanvasFixture } from './helpers/createSvgCanvasFixture.js'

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
      const spy = vi.spyOn(Element.prototype, 'getAttribute')
      apply(gradient(line))
      const reads = spy.mock.contexts.filter((el) => stored.some((grad) => grad.contains(el as Element))).length
      spy.mockRestore()
      return reads / count
    }
    const otherLine = (i: number) => gradient({ ...line, x1: String((i + 1) / 1000) })
    const otherStops = (i: number) => gradient(line, ['#ff0000', '#' + (i + 1).toString(16).padStart(6, '0')])
    for (const count of [10, 100]) {
      expect(readsPerStored(count, otherLine)).toBe(1)
      expect(readsPerStored(count, otherStops)).toBe(7)
    }
  })
})
