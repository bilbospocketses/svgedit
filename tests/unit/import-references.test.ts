// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import type SvgCanvas from '../../packages/svgcanvas/svgcanvas.js'
import { NS } from '../../packages/svgcanvas/core/namespaces.js'
import { createSvgCanvasFixture } from './helpers/createSvgCanvasFixture.js'
import { inHref, inUrl } from './helpers/referenceSpellings.js'

// Importing gives every element a new id, so each reference has to follow its def.

type Attrs = Record<string, string>

const el = (tag: string, attrs: Attrs, ...children: Element[]): Element => {
  const elem = document.createElementNS(NS.SVG, tag)
  for (const [name, value] of Object.entries(attrs)) {
    if (name === 'xlink:href') elem.setAttributeNS(NS.XLINK, name, value)
    else elem.setAttribute(name, value)
  }
  elem.append(...children)
  return elem
}

describe('references after an import', () => {
  let svgCanvas: SvgCanvas

  beforeEach(() => { svgCanvas = createSvgCanvasFixture() })

  /** Imports the elements as a file. `data-note` marks an element, because ids change. */
  const importFile = (...children: Element[]): void => {
    const file = el('svg', { width: '100', height: '100' }, ...children)
    expect(svgCanvas.importSvgString(new XMLSerializer().serializeToString(file))).not.toBeNull()
  }
  const noted = (note: string): Element => svgCanvas.getSvgContent().querySelector(`[data-note="${note}"]`)!
  const def = (tag: string, id: string, note = 'def'): Element => el(tag, { id, 'data-note': note })

  const urlOf = (note: string, id = noted(note).id): string => `url(#${id})`

  it.each(inUrl)('id %j from fill="url(%s)"', (id, ref) => {
    importFile(el('defs', {}, def('linearGradient', id)), el('rect', { 'data-note': 'user', fill: `url(${ref})` }))
    expect(noted('def').id).toMatch(/^svg_\d+$/)
    expect(noted('user').getAttribute('fill')).toBe(urlOf('def'))
  })

  it.each(inHref)('id %j from href %j', (id, ref) => {
    importFile(
      el('defs', {}, def('linearGradient', id), el('linearGradient', { 'data-note': 'gradient', href: ref })),
      el('use', { 'data-note': 'use', href: ref }), el('use', { 'data-note': 'xlink', 'xlink:href': ref })
    )
    for (const user of ['gradient', 'use', 'xlink']) {
      expect(noted(user)?.getAttribute('href'), user).toBe(`#${noted('def').id}`)
    }
  })

  it.each(['url(#a%20b)', 'url(#a\\ b)', "url('#a b')"])('%s in every attribute that takes one', (url) => {
    const uses: [tag: string, attr: string, def: string][] = [
      ['rect', 'fill', 'linearGradient'], ['rect', 'stroke', 'radialGradient'], ['rect', 'filter', 'filter'],
      ['rect', 'clip-path', 'clipPath'], ['rect', 'mask', 'mask'],
      ['path', 'marker-start', 'marker'], ['path', 'marker-mid', 'marker'], ['path', 'marker-end', 'marker']
    ]
    for (const [tag, attr, target] of uses) {
      svgCanvas = createSvgCanvasFixture()
      importFile(el('defs', {}, def(target, 'a b')), el(tag, { 'data-note': 'user', [attr]: url }))
      expect(noted('user').getAttribute(attr), attr).toBe(urlOf('def'))
    }
  })

  it('takes the decoded id when a file has both, as browsers do', () => {
    importFile(
      el('defs', {}, def('linearGradient', 'a%20b', 'raw'), def('linearGradient', 'a b', 'decoded')),
      el('rect', { 'data-note': 'user', fill: 'url(#a%20b)' }), el('use', { 'data-note': 'use', href: '#a%20b' })
    )
    expect(noted('user').getAttribute('fill')).toBe(urlOf('decoded'))
    expect(noted('use').getAttribute('href')).toBe(`#${noted('decoded').id}`)
  })

  it('takes the first of two elements with one id, as browsers do, and gives both a new id', () => {
    importFile(
      el('defs', {}, def('linearGradient', 'same', 'first'), def('linearGradient', 'same', 'second')),
      el('rect', { 'data-note': 'user', fill: 'url(#same)' })
    )
    expect(noted('user').getAttribute('fill')).toBe(urlOf('first'))
    expect(new Set([noted('first').id, noted('second').id, 'same']).size).toBe(3)
  })

  it('leaves a reference to nothing in the file as it is', () => {
    importFile(el('rect', { 'data-note': 'user', id: 'constructor', fill: 'url(#gone)', stroke: 'url(#toString)' }))
    expect(noted('user').getAttribute('fill')).toBe('url(#gone)')
    expect(noted('user').getAttribute('stroke')).toBe('url(#toString)')
  })

  it('still drops a reference to another file, however it is written', () => {
    importFile(
      el('rect', { 'data-note': 'user', fill: 'url(http://x.test/a.svg#a)', stroke: 'url(\\68ttp://x.test/a.svg#a)', filter: "url('a.svg#a')" }),
      el('use', { 'data-note': 'use', href: 'a.svg#a' }), el('use', { 'data-note': 'use', href: '\u00a0#a' })
    )
    for (const attr of ['fill', 'stroke', 'filter']) expect(noted('user').hasAttribute(attr), attr).toBe(false)
    expect(noted('use')).toBeNull()
  })

  it('renames inside a style attribute and leaves the rest of it alone', () => {
    const group = el('g', {}, el('linearGradient', { id: 'a b' }), el('rect', { style: "stroke:red;fill:url('#a%20b') blue" }))
    svgCanvas.uniquifyElems(group)
    expect(group.lastElementChild!.getAttribute('style')).toBe(`stroke:red;fill:url('#${group.firstElementChild!.id}') blue`)
  })

  it('renames every reference in a list and keeps what is around them', () => {
    const values: [attr: string, value: string, renamed: (a: string, b: string) => string][] = [
      ['filter', 'url(#a) url(#b)', (a, b) => `${a} ${b}`],
      ['filter', 'url("#b") url( \'#a\' )', (a, b) => `${b} ${a}`],
      ['filter', 'blur(2px) url(#a)', (a) => `blur(2px) ${a}`],
      ['filter', 'url(#a) blur(2px) url(#gone)', (a) => `${a} blur(2px) url(#gone)`],
      ['fill', 'url(#a) red', (a) => `${a} red`],
      ['fill', 'url(#a', (a) => a]
    ]
    for (const [attr, value, renamed] of values) {
      svgCanvas = createSvgCanvasFixture()
      importFile(el('defs', {}, def('filter', 'a', 'a'), def('filter', 'b', 'b')), el('rect', { 'data-note': 'user', [attr]: value }))
      expect(noted('user').getAttribute(attr), value).toBe(renamed(urlOf('a'), urlOf('b')))
    }
  })
})
