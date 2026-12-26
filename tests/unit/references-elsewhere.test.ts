// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type SvgCanvas from '../../packages/svgcanvas/svgcanvas.js'
import Paint from '../../packages/svgcanvas/core/paint.js'
import { NS } from '../../packages/svgcanvas/core/namespaces.js'
import { updateClipPath } from '../../packages/svgcanvas/core/recalculate.js'
import { createSvgCanvasFixture } from './helpers/createSvgCanvasFixture.js'
import { inHref, inUrl } from './helpers/referenceSpellings.js'

const editor = vi.hoisted(() => ({ svgCanvas: null as unknown }))
vi.mock('../../src/editor/svgEditorInstance.js', () => ({ getSvgEditor: () => editor }))

// Everything that follows a reference must reach the def a browser draws with.
describe('following a reference that is escaped or percent-encoded', () => {
  let svgCanvas: SvgCanvas

  beforeEach(() => {
    svgCanvas = createSvgCanvasFixture()
    editor.svgCanvas = svgCanvas
    sessionStorage.clear()
  })
  afterEach(() => { vi.restoreAllMocks() })

  const load = (defs: string, shapes: string): void => {
    expect(svgCanvas.setSvgString(
      `<svg xmlns="${NS.SVG}" width="100" height="100"><defs>${defs}</defs><g class="layer"><title>Layer 1</title>${shapes}</g></svg>`
    )).toBe(true)
  }
  const byId = (id: string): Element => svgCanvas.getElement(id)!
  const STOPS = '<stop offset="0" stop-color="#00aa00"/><stop offset="1" stop-color="#0000ff"/>'

  it.each(inUrl)('getRefElem finds id %j from url(%s)', (id, ref) => {
    const def = document.createElementNS(NS.SVG, 'filter')
    def.id = id
    svgCanvas.getSvgContent().append(def)
    expect(svgCanvas.getRefElem(`url(${ref})`)).toBe(def)
  })

  it('getRefElem prefers the decoded id, and finds nothing for a missing one', () => {
    load('<filter id="a%20b"/><filter id="a b"/>', '')
    expect(svgCanvas.getRefElem('url(#a%20b)')).toBe(byId('a b'))
    expect(svgCanvas.getRefElem('url(#gone)')).toBeNull()
    expect(svgCanvas.getRefElem('#a b')).toBeNull()
    expect(svgCanvas.getRefElem(null)).toBeNull()
  })

  it.each(inHref)('a gradient takes the stops of its template, id %j from href %j', (id, ref) => {
    const svg = document.createElementNS(NS.SVG, 'svg')
    svg.innerHTML = `<linearGradient>${STOPS}</linearGradient><linearGradient/>`
    const [template, grad] = [...svg.children] as SVGLinearGradientElement[]
    template!.id = id
    grad!.setAttribute('href', ref)
    document.body.append(svg)
    expect(new Paint({ linearGradient: grad! }).linearGradient!.querySelectorAll('stop')).toHaveLength(2)
  })

  it.each(inHref)('a use knows the symbol it draws, id %j from href %j', (id, ref) => {
    load('<symbol id="s"/>', '<use id="u" href="#s"/>')
    const symbol = byId('s')
    symbol.id = id
    const use = byId('u')
    use.setAttribute('href', ref)
    const data = svgCanvas.getDataStorage()
    data.remove(use, 'symbol')
    svgCanvas.setUseData(svgCanvas.getSvgContent())
    expect(data.get(use, 'symbol')).toBe(symbol)
  })

  it('ungrouping a use keeps the symbol while another use still draws it', () => {
    load('<symbol id="a b"><rect id="in" width="5" height="5"/></symbol>', '<use id="u" href="#a b"/><use id="v" href="#a%20b"/>')
    svgCanvas.selectOnly([byId('u')])
    svgCanvas.ungroupSelectedElement()
    expect(byId('u')).toBeNull()
    expect(byId('a b')).not.toBeNull()
  })

  it('ungrouping finds the symbol, and what the copy refers to stays right', () => {
    load(`<symbol id="a b"><linearGradient id="g h">${STOPS}</linearGradient><rect id="in" width="5" height="5" fill="url(#g%20h)"/></symbol>`, '<use id="u" href="#a%20b"/>')
    const use = byId('u')
    svgCanvas.getDataStorage().remove(use, 'symbol')
    svgCanvas.selectOnly([use])
    svgCanvas.ungroupSelectedElement()
    const rect = svgCanvas.getSvgContent().querySelector('.layer rect')!
    expect(svgCanvas.getRefElem(rect.getAttribute('fill'))?.closest('.layer')).not.toBeNull()
  })

  it('moving one of two shapes that share a clip path leaves the other alone', () => {
    load('<clipPath id="ab"><rect x="0" y="0" width="5" height="5"/></clipPath>',
      '<rect id="r" width="5" height="5" clip-path="url(#ab)"/><rect id="t" width="5" height="5" clip-path="url(#%61b)"/>')
    const before = byId('ab').outerHTML
    updateClipPath('url(#ab)', 3, 4, byId('r'))
    expect(byId('ab').outerHTML).toBe(before)
    expect(svgCanvas.getRefElem(byId('r').getAttribute('clip-path'))).not.toBe(byId('ab'))
  })

  it('a gradient in drawing units is converted for the shapes that use it', () => {
    load(`<linearGradient id="g h" gradientUnits="userSpaceOnUse" x1="0" x2="10">${STOPS}</linearGradient>` +
      `<linearGradient id="base" gradientUnits="userSpaceOnUse" x1="0" x2="10">${STOPS}</linearGradient><linearGradient id="top" href="#%62ase" gradientUnits="userSpaceOnUse"/>`,
    '<rect width="10" height="10" fill="url(#g%20h)"/><rect width="10" height="10" stroke="url(#g\\ h)"/><rect width="10" height="10" fill="url(#top)"/>')
    const used = [...svgCanvas.getSvgContent().querySelectorAll('rect')]
      .map((rect) => svgCanvas.getRefElem(rect.getAttribute('fill') ?? rect.getAttribute('stroke'))!)
    expect(used.map((grad) => grad.hasAttribute('gradientUnits'))).toEqual([false, false, false])
    expect(used[1]).not.toBe(used[0])
    expect(byId('base').hasAttribute('gradientUnits')).toBe(false)
  })

  it.each(['URL(#g)', 'u\\72l(#g)', " url( '#g' )"])('a gradient named by %s stays in place when a move goes into the shape', (fill) => {
    load(`<linearGradient id="g">${STOPS}</linearGradient>`, '<rect id="r" x="0" y="0" width="10" height="10"/>')
    byId('r').setAttribute('fill', fill)
    svgCanvas.reorientGrads(byId('r'), Object.assign(svgCanvas.getSvgRoot().createSVGMatrix(), { e: 5 }))
    const moved = svgCanvas.getRefElem(byId('r').getAttribute('fill'))!
    expect(moved).not.toBe(byId('g'))
    expect(['x1', 'x2'].map((name) => moved.getAttribute(name))).toEqual(['0.5', '1.5'])
  })

  it.each(['url(#a%20b)', 'url(#a\\ b)', "url('#a b') red"])('paste points the copy at the copied def, from %s', (fill) => {
    load('', `<g id="grp"><linearGradient id="a b">${STOPS}</linearGradient><rect id="r" width="5" height="5" fill="${fill}" style="stroke: url(#a%20b)"/><use id="u" href="#%72"/></g>`)
    byId('r').setAttribute('style', 'stroke: url(#a%20b)')
    svgCanvas.selectOnly([byId('grp')])
    svgCanvas.copySelectedElements()
    svgCanvas.pasteElements('in_place')
    const [grad, rect, use] = [...svgCanvas.getSelectedElements()[0]!.children]
    expect(grad!.id).not.toBe('a b')
    expect(rect!.getAttribute('fill')).toContain(`#${grad!.id}`)
    expect(rect!.getAttribute('style')).toContain(`url(#${grad!.id})`)
    expect(use!.getAttribute('href')).toBe(`#${rect!.id}`)
  })

  it('blur writes a reference browsers can read for a shape whose id needs encoding', () => {
    load('', '<rect id="a b" width="5" height="5"/><rect id="c)d" width="5" height="5"/>')
    svgCanvas.selectOnly([byId('a b')])
    svgCanvas.setBlur(3, true)
    expect(byId('a b').getAttribute('filter')).toBe('url(#a%20b_blur)')
    expect(svgCanvas.getRefElem('url(#a%20b_blur)')).toBe(byId('a b_blur'))

    svgCanvas.selectOnly([byId('c)d')])
    svgCanvas.setFilter(null)
    svgCanvas.setBlurNoUndo(3)
    expect(byId('c)d').getAttribute('filter')).toBe('url(#c%29d_blur)')
  })

  it('ungrouping a blurred group gives each shape a reference browsers can read', () => {
    load('<filter id="f"><feGaussianBlur stdDeviation="2"/></filter>',
      '<g id="grp" filter="url(#f)"><rect id="a b" width="5" height="5"/><rect id="c d" width="5" height="5"/></g>')
    svgCanvas.selectOnly([byId('grp')])
    svgCanvas.ungroupSelectedElement()
    const filters = [byId('a b'), byId('c d')].map((shape) => shape.getAttribute('filter')).filter(Boolean)
    expect(filters.length).toBeGreaterThan(0)
    for (const filter of filters) expect(filter).toMatch(/^url\(#[\w%]+\)$/)
  })

  it('paste leaves a reference named like an object member alone', () => {
    load('', '<rect id="r" width="5" height="5" fill="url(#constructor)"/>')
    svgCanvas.selectOnly([byId('r')])
    svgCanvas.copySelectedElements()
    svgCanvas.pasteElements('in_place')
    expect(svgCanvas.getSelectedElements()[0]!.getAttribute('fill')).toBe('url(#constructor)')
  })

  it.each(["url('#mkr_end_r')", 'url(#mkr%5Fend%5Fr)'])('the marker list shows and recolors the marker of %s', async (ref) => {
    load('<marker id="mkr_end_r"><path stroke="#000000" fill="#000000"/></marker>', '<path id="r" d="M0,0L9,9" stroke="#ff0000"/>')
    byId('mkr_end_r').setAttribute('se_type', 'box')
    byId('r').setAttribute('marker-end', ref)
    const markers = (await import('../../src/editor/extensions/ext-markers/ext-markers.js')).default
    const panel = document.createElement('div')
    panel.id = 'tools_top'
    document.body.append(panel)
    const extension = markers.init()
    extension.callback()
    extension.selectedChanged({ elems: [byId('r')], selectedElement: byId('r'), multiselected: false })
    expect(document.getElementById('end_marker_list_opts')!.getAttribute('value')).toBe('box')
    extension.elementChanged({ elems: [byId('r')] })
    expect(byId('mkr_end_r').firstElementChild!.getAttribute('stroke')).toBe('#ff0000')
    expect(byId('r').getAttribute('marker-end')).toBe(ref)
  })

  it('a line whose id no marker can be named after still colors the marker it has', async () => {
    load('<marker id="mkr_end_x"><path stroke="#000000" fill="#000000"/></marker>', '<path id="a b" d="M0,0L9,9" stroke="#ff0000" marker-end="url(#mkr_end_x)"/>')
    byId('mkr_end_x').setAttribute('se_type', 'box')
    const markers = (await import('../../src/editor/extensions/ext-markers/ext-markers.js')).default
    markers.init().elementChanged({ elems: [byId('a b')] })
    expect(byId('mkr_end_x').firstElementChild!.getAttribute('stroke')).toBe('#ff0000')
  })

  it.each([
    ['url(#arrow)', 'box'], ['url(#arrow)', 'nomarker'], ["url('#arrow')", 'box'], ["url('#arrow')", 'nomarker']
  ])('a line with the marker %s that gets %s instead leaves the old one to the other lines, and undo gives it back', async (ref, choice) => {
    load('<marker id="arrow"><path d="M0,0L9,9"/></marker>',
      `<path id="r" d="M0,0L9,9" stroke="#ff0000" marker-end="${ref}"/><path id="other" d="M0,9L9,0" stroke="#ff0000" marker-end="${ref}"/>`)
    const markers = (await import('../../src/editor/extensions/ext-markers/ext-markers.js')).default
    const panel = document.createElement('div')
    panel.id = 'tools_top'
    document.body.append(panel)
    markers.init().callback()
    svgCanvas.selectOnly([byId('r')])
    document.getElementById('end_marker_list_opts')!.dispatchEvent(new CustomEvent('change', { detail: { value: choice } }))
    expect(byId('r').getAttribute('marker-end')).toBe(choice === 'box' ? 'url(#mkr_end_r)' : null)
    expect(byId('arrow')).not.toBeNull()
    expect(svgCanvas.getRefElem(byId('other').getAttribute('marker-end'))).toBe(byId('arrow'))

    svgCanvas.undoMgr.undo()
    expect(byId('r').getAttribute('marker-end')).toBe(ref)
    expect(byId('mkr_end_r')).toBeNull()
    svgCanvas.undoMgr.redo()
    expect(byId('r').getAttribute('marker-end')).toBe(choice === 'box' ? 'url(#mkr_end_r)' : null)
    expect(byId('mkr_end_r')?.getAttribute('se_type')).toBe(choice === 'box' ? 'box' : undefined)
  })
})
