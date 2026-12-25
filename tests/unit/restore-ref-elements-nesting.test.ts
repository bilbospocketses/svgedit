import { afterEach, expect, it, vi } from 'vitest'
import { NS } from '../../packages/svgcanvas/core/namespaces.js'
import { createSvgCanvasFixture } from './helpers/createSvgCanvasFixture'

afterEach(() => {
  vi.restoreAllMocks()
  document.body.textContent = ''
})

it('restoreRefElements() reads each element of a deep drawing a few times, not once more per level', () => {
  const svgCanvas = createSvgCanvasFixture()
  const gradient = document.createElementNS(NS.SVG, 'linearGradient')
  gradient.id = 'dropped'
  svgCanvas.setRemovedElements('dropped', gradient)

  const outer = document.createElementNS(NS.SVG, 'g')
  let inner: Element = outer
  for (let level = 2; level <= 20; level++) {
    inner = inner.appendChild(document.createElementNS(NS.SVG, 'g'))
  }
  const rect = inner.appendChild(document.createElementNS(NS.SVG, 'rect'))
  rect.setAttribute('fill', 'url(#dropped)')
  svgCanvas.getCurrentDrawing().getCurrentLayer()!.append(outer)

  // Far above one pass over the 21 elements. Stops there: reading them once per path to them takes millions.
  const limit = 21 * 20
  let reads = 0
  const count = () => {
    if (++reads > limit) throw new Error(`more than ${limit} attribute reads for 21 elements`)
  }
  const { value: getAttribute } = Object.getOwnPropertyDescriptor(Element.prototype, 'getAttribute') as { value: Element['getAttribute'] }
  const { get: getAttributes } = Object.getOwnPropertyDescriptor(Element.prototype, 'attributes') as { get: () => NamedNodeMap }
  vi.spyOn(Element.prototype, 'getAttribute').mockImplementation(function (this: Element, name: string) {
    count()
    return getAttribute.call(this, name)
  })
  vi.spyOn(Element.prototype, 'attributes', 'get').mockImplementation(function (this: Element) {
    count()
    return getAttributes.call(this)
  })

  svgCanvas.restoreRefElements(outer)
  expect(reads).toBeGreaterThan(0)
  expect(svgCanvas.getSvgContent().contains(gradient)).toBe(true)
})
