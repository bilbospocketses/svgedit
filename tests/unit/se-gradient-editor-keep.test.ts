// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import '../../src/editor/components/jgraduate/se-gradient-editor.js'

// Editing a loaded gradient changes only what the user edited. Everything else stays as loaded,
// including what the editor has no control for.

const SVG_NS = 'http://www.w3.org/2000/svg'

const parse = (markup: string): Element =>
  document.importNode(
    new DOMParser().parseFromString(`<svg xmlns="${SVG_NS}">${markup}</svg>`, 'image/svg+xml').documentElement.firstElementChild!,
    true
  )

const LINEAR = '<linearGradient x1="10%" y1="0" x2="90%" y2="0" gradientTransform="matrix(0,1,-1,0,1,0)" data-note="kept">' +
  '<title>Sunset</title>' +
  '<stop offset="25%" stop-color="red" class="first"/>' +
  '<stop offset="0.5" style="stop-color:#00ff00;stop-opacity:0.5;color:blue"/>' +
  '<stop offset="1" stop-color="#0000ff"/></linearGradient>'
const RADIAL_MATRIX = '<radialGradient cx="0.5" cy="0.5" r="0.5" fr="0.1" gradientTransform="matrix(0,1,-1,0,1,0)">' +
  '<stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#0000ff"/></radialGradient>'
const RADIAL_OWN = RADIAL_MATRIX.replace('matrix(0,1,-1,0,1,0)', 'rotate(30 0.5 0.5) translate(0.1 0) scale(0.8 1)')

const mount = async (markup: string): Promise<any> => {
  const grad = parse(markup)
  const el = document.createElement('se-gradient-editor') as any
  el.paint = { type: grad.tagName, alpha: 100, [grad.tagName]: grad }
  document.body.append(el)
  await el.updateComplete
  return el
}
const result = (el: any): Element => {
  const paint = el._buildPaint()
  return paint[paint.type]
}
/** The loaded markup with some text swapped, as a parsed and serialized gradient. */
const expected = (markup: string, ...swaps: [string, string][]): string => {
  for (const [from, to] of swaps) {
    expect(markup).toContain(from)
    markup = markup.replace(from, to)
  }
  return parse(markup).outerHTML
}
const stopId = (el: any, i: number): string => el._stops[i].id
const moveStop = (el: any, i: number, offset: number): void =>
  el._onStopMove({ detail: { id: stopId(el, i), offset } })
const colorStop = (el: any, i: number, hex: string, a = 255): void => {
  el._selectedStopId = stopId(el, i)
  el._onStopColorCommit({ detail: { color: { hex, a } } })
}

afterEach(() => { document.body.textContent = '' })

describe('se-gradient-editor edits a linear gradient in place', () => {
  it('without an edit', async () => {
    expect(result(await mount(LINEAR)).outerHTML).toBe(expected(LINEAR))
  })

  it('spread method', async () => {
    const el = await mount(LINEAR)
    el._spreadMethod = 'reflect'
    expect(result(el).outerHTML).toBe(expected(LINEAR, ['data-note="kept"', 'data-note="kept" spreadMethod="reflect"']))
  })

  it('one coordinate, keeping the transform', async () => {
    const el = await mount(LINEAR)
    el._coords = { ...el._coords, x2: 0.7 }
    expect(result(el).outerHTML).toBe(expected(LINEAR, ['x2="90%"', 'x2="0.7"']))
  })

  it('one stop offset', async () => {
    const el = await mount(LINEAR)
    moveStop(el, 0, 0.3)
    expect(result(el).outerHTML).toBe(expected(LINEAR, ['offset="25%"', 'offset="0.3"']))
  })

  it('one stop color, replacing the inline style that would win over it', async () => {
    const el = await mount(LINEAR)
    colorStop(el, 1, '123456', 127.5)
    expect(result(el).outerHTML).toBe(expected(LINEAR,
      ['style="stop-color:#00ff00;stop-opacity:0.5;color:blue"', 'style="stop-opacity:0.5;color:blue" stop-color="#123456"']))
  })

  it('a removed stop', async () => {
    const el = await mount(LINEAR)
    el._onStopDelete({ detail: { id: stopId(el, 2) } })
    expect(result(el).outerHTML).toBe(expected(LINEAR, ['<stop offset="1" stop-color="#0000ff"/>', '']))
  })

  it('stops dragged past each other', async () => {
    const el = await mount(LINEAR)
    moveStop(el, 0, 0.75)
    const stops = [...result(el).querySelectorAll('stop')]
    expect(stops.map((s) => s.getAttribute('offset'))).toEqual(['0.5', '0.75', '1'])
    expect(stops[1]!.getAttribute('stop-color')).toBe('red')
    expect(stops[1]!.getAttribute('class')).toBe('first')
    expect(result(el).firstElementChild!.outerHTML).toBe(parse(LINEAR).firstElementChild!.outerHTML)
  })
})

describe('se-gradient-editor reads a loaded gradient', () => {
  it('percentages as fractions', async () => {
    const el = await mount(LINEAR)
    expect([el._coords.x1, el._coords.x2]).toEqual([0.1, 0.9])
    expect(el._stops.map((s: any) => s.offset)).toEqual([0.25, 0.5, 1])
  })

  it('stop colors and opacity from an inline style', async () => {
    const el = await mount(LINEAR)
    expect(el._stops[1]).toMatchObject({ color: '#00ff00', opacity: 0.5 })
  })

  it('a single stop, without adding a second one to the drawing', async () => {
    const markup = '<linearGradient><stop offset="0" stop-color="#ff0000"/></linearGradient>'
    const el = await mount(markup)
    expect(el._stops.map((s: any) => s.color)).toEqual(['#ff0000', '#ff0000'])
    el._spreadMethod = 'repeat'
    expect(result(el).outerHTML).toBe(expected(markup, ['<linearGradient>', '<linearGradient spreadMethod="repeat">']))
  })
})

describe('se-gradient-editor edits a radial gradient in place', () => {
  it('radius, keeping the focal radius and the transform', async () => {
    const el = await mount(RADIAL_MATRIX)
    el._radius = 80
    expect(result(el).outerHTML).toBe(expected(RADIAL_MATRIX, ['r="0.5"', 'r="0.4"']))
  })

  it('center, keeping a transform the editor did not make', async () => {
    const el = await mount(RADIAL_MATRIX)
    el._coords = { ...el._coords, cx: 0.25 }
    expect(result(el).outerHTML).toBe(expected(RADIAL_MATRIX, ['cx="0.5"', 'cx="0.25"']))
  })

  it('angle, which replaces a transform the editor did not make', async () => {
    const el = await mount(RADIAL_MATRIX)
    el._angle = 45
    expect(result(el).outerHTML).toBe(expected(RADIAL_MATRIX, ['matrix(0,1,-1,0,1,0)', 'rotate(45,0.5,0.5)']))
  })

  it('center, moving a transform of its own along', async () => {
    const el = await mount(RADIAL_OWN)
    el._coords = { ...el._coords, cx: 0.25 }
    expect(result(el).getAttribute('gradientTransform')).toMatch(/^rotate\(30,0\.25,0\.5\) translate\(0\.0[45]\d*,0\) scale\(0\.8,1\)$/)
  })

  it('spread method, leaving a transform of its own as written', async () => {
    const el = await mount(RADIAL_OWN)
    el._spreadMethod = 'reflect'
    expect(result(el).getAttribute('gradientTransform')).toBe('rotate(30 0.5 0.5) translate(0.1 0) scale(0.8 1)')
  })

  it('angle and ellipticity back to zero, which removes the transform', async () => {
    const el = await mount(RADIAL_OWN)
    el._angle = 0
    el._ellipticity = 0
    expect(result(el).hasAttribute('gradientTransform')).toBe(false)
  })

  it('focus: kept, moved, and matched to the center', async () => {
    const markup = RADIAL_MATRIX.replace('fr=', 'fx="0.2" fr=')
    const el = await mount(markup)
    expect(el._showFocus).toBe(true)
    el._coords = { ...el._coords, fy: 0.3 }
    expect([result(el).getAttribute('fx'), result(el).getAttribute('fy')]).toEqual(['0.2', '0.3'])
    el._showFocus = false
    expect([result(el).hasAttribute('fx'), result(el).hasAttribute('fy')]).toEqual([false, false])
  })

  it('center, when the focus was written as the same point, keeps them together', async () => {
    const el = await mount(RADIAL_MATRIX.replace('fr=', 'fx="0.5" fy="0.5" fr='))
    el._coords = { ...el._coords, cx: 0.25 }
    expect(result(el).hasAttribute('fx')).toBe(false)
  })
})

describe('se-gradient-editor with coordinates in drawing units', () => {
  const markup = '<linearGradient gradientUnits="userSpaceOnUse" x1="100" y1="0" x2="300" y2="0">' +
    '<stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#0000ff"/></linearGradient>'

  it('keeps the units and coordinates when a stop changes', async () => {
    const el = await mount(markup)
    moveStop(el, 0, 0.2)
    expect(result(el).outerHTML).toBe(expected(markup, ['offset="0"', 'offset="0.2"']))
  })

  it('switches to fractions, as its markers show, when a coordinate changes', async () => {
    const el = await mount(markup)
    el._coords = { ...el._coords, x1: 0.2, x2: 0.8 }
    const grad = result(el)
    expect(grad.hasAttribute('gradientUnits')).toBe(false)
    expect(['x1', 'y1', 'x2', 'y2'].map((name) => grad.getAttribute(name))).toEqual(['0.2', '0', '0.8', '0'])
  })
})

it('se-gradient-editor keeps the stops as loaded when the gradient turns radial', async () => {
  const el = await mount(LINEAR)
  el._setType('radialGradient')
  const grad = result(el)
  expect(grad.tagName).toBe('radialGradient')
  expect(grad.hasAttribute('gradientTransform')).toBe(false)
  expect([...grad.querySelectorAll('stop')].map((s) => s.outerHTML)).toEqual([...parse(LINEAR).querySelectorAll('stop')].map((s) => s.outerHTML))
})

it.each([['linear', LINEAR], ['radial', RADIAL_OWN]])('se-gradient-editor previews the %s gradient that OK applies', async (_name, markup) => {
  const el = await mount(markup)
  el._spreadMethod = 'reflect'
  moveStop(el, 0, 0.1)
  await new Promise(requestAnimationFrame)
  await el.updateComplete
  const preview = el.shadowRoot.querySelector('.grad-container defs').firstElementChild.cloneNode(true) as Element
  expect(preview.id).not.toBe('')
  preview.removeAttribute('id')
  expect(preview.outerHTML).toBe(result(el).outerHTML)
})
