import { describe, expect, it } from 'vitest'

const SVG_NS = 'http://www.w3.org/2000/svg'

// The suite's own SVGMatrix stand-in (setup-vitest.ts). A flip negates one axis only.
describe('SVGMatrix polyfill flips', () => {
  const matrix = (): DOMMatrix => {
    const svg = document.createElementNS(SVG_NS, 'svg')
    return svg.createSVGMatrix().translate(10, 20)
  }

  it('flipX negates the x axis and leaves y alone', () => {
    expect(matrix().flipX()).toMatchObject({ a: -1, b: 0, c: 0, d: 1, e: 10, f: 20 })
  })

  it('flipY negates the y axis and leaves x alone', () => {
    expect(matrix().flipY()).toMatchObject({ a: 1, b: 0, c: 0, d: -1, e: 10, f: 20 })
  })

  // Browsers' SVGMatrix.scale() takes one factor; a second argument is ignored.
  // The stand-in must do the same, or it hides code that relies on the second one.
  it('scale applies its one factor to both axes', () => {
    expect(matrix().scale(-1, 1)).toMatchObject({ a: -1, b: 0, c: 0, d: -1, e: 10, f: 20 })
  })
})
