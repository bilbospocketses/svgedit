// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import type SvgCanvas from '../../packages/svgcanvas/svgcanvas.js'
import { NS } from '../../packages/svgcanvas/core/namespaces.js'
import { renameUrlIds, splitDeclarations } from '../../packages/svgcanvas/core/used-ids.js'
import { createSvgCanvasFixture } from './helpers/createSvgCanvasFixture.js'
import { inXml, isCssBlank, XML_BLANKS } from './helpers/referenceSpellings.js'

// A style may name something in its own drawing, as an attribute may. Nothing else changes.

const GRADIENTS = ['g', 'h'].map((id) =>
  `<linearGradient id="${id}" data-note="${id}"><stop offset="0" stop-color="#00aa00"/></linearGradient>`).join('')
const ATTRS = ['clip-path', 'fill', 'filter', 'marker-end', 'marker-mid', 'marker-start', 'mask', 'stroke']
const FILE = 'http://example.invalid/a.svg#x'
const inMarkup = (value: string): string => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;')

describe.each(['opening', 'importing'])('%s a drawing with references in its styles', (way) => {
  let svgCanvas: SvgCanvas

  beforeEach(() => { svgCanvas = createSvgCanvasFixture() })

  const load = (shapes: string, css = ''): void => {
    const file = `<svg xmlns="${NS.SVG}" width="100" height="100"><defs>${GRADIENTS}</defs>` +
      (css && `<style>${inMarkup(css)}</style>`) + `<g class="layer"><title>Layer 1</title>${shapes}</g></svg>`
    if (way === 'opening') expect(svgCanvas.setSvgString(file)).toBe(true)
    else expect(svgCanvas.importSvgString(file)).not.toBeNull()
  }
  const noted = (note: string): Element => svgCanvas.getSvgContent().querySelector(`[data-note="${note}"]`)!
  /** The id the gradient has now. An import gives every element a new one. */
  const now = (id: string): string => noted(id).id
  const css = (): string | null => svgCanvas.getSvgContent().querySelector('style')!.textContent

  it.each<[value: string, read: (g: string, h: string) => string]>([
    ['url(#g)', (g) => `url(#${g})`],
    ['url(#g) red', (g) => `url(#${g}) red`],
    ['url("#g")', (g) => `url(#${g})`],
    [" url( '#g' ) red", (g) => `url(#${g}) red`],
    ['u\\72l(#g)', (g) => `url(#${g})`],
    ['url(#h)', (_g, h) => `url(#${h})`]
  ])('keeps %s in a style attribute', (value, read) => {
    for (const attr of ATTRS) {
      svgCanvas = createSvgCanvasFixture()
      load(`<path data-note="r" d="M0,0L9,9" style="opacity:0.5;${attr}:${inMarkup(value)};stroke-width:2"/>`)
      expect(noted('r').getAttribute(attr), attr).toBe(way === 'opening' ? value.trim() : read(now('g'), now('h')))
      expect(['opacity', 'stroke-width'].map((name) => noted('r').getAttribute(name))).toEqual(['0.5', '2'])
    }
  })

  it.each<[css: string, kept: (g: string, h: string) => string]>([
    ['.a{fill:url(#g)}', (g) => `.a{fill:url(#${g})}`],
    ['.a{fill:url("#g")}', (g) => `.a{fill:url("#${g}")}`],
    [".a{fill:url( '#g' ) red}", (g) => `.a{fill:url( '#${g}' ) red}`],
    ['.a{fill:url(#g);stroke:url(#h) blue}', (g, h) => `.a{fill:url(#${g});stroke:url(#${h}) blue}`],
    ['.a{fill:url(#g)}\n.b{fill:#00ff00}', (g) => `.a{fill:url(#${g})}\n.b{fill:#00ff00}`],
    ['.b{fill:#00ff00} @media screen{.a{fill:url(#g)}}', (g) => `.b{fill:#00ff00} @media screen{.a{fill:url(#${g})}}`]
  ])('keeps every rule of %j', (text, kept) => {
    load('<rect class="a" width="9" height="9"/><rect class="b" width="9" height="9"/>', text)
    expect(css()).toBe(kept(now('g'), now('h')))
  })

  it('changes only the references in a rule, not a selector or a color that looks like an id', () => {
    load('<rect id="abc" width="9" height="9"/>', 'rect, #abc{fill:url(#g);stroke:#abc}')
    expect(css()).toBe(`rect, #abc{fill:url(#${now('g')});stroke:#abc}`)
  })

  it('a quoted reference that holds a semicolon stays whole', () => {
    load('<linearGradient id="a;b" data-note="ab"/><rect data-note="r" width="9" height="9" style="fill:url(&quot;#a;b&quot;) red;opacity:0.5"/>')
    expect(noted('r').getAttribute('fill')).toBe(way === 'opening' ? 'url("#a;b") red' : `url(#${now('ab')}) red`)
    expect(noted('r').getAttribute('opacity')).toBe('0.5')
  })

  // In each of these something other than a plain reference to the drawing is written, or may be read.
  const REFUSED = [
    `url(${FILE})`, `url("${FILE}")`, `url(#g) url(${FILE})`, `url(${FILE}) url(#g)`, `/**/url(#g)`, `/*url(#*/url(${FILE})`,
    `url(#g) /*url("#*/url(${FILE})`, `var(--a, 'url("#') url(${FILE})`, `"url('#g" url(${FILE})`, `url (#g)`, `url\\28 #g)`,
    `url(#g) u\\72l(${FILE})`, `image-set(url(#g) 1x)`, `url(#g) image-set("${FILE}" 1x)`, `url(#g) im\\61ge-set("${FILE}" 1x)`,
    'url(#g) expression(1)', 'url(#javascript:1)', 'url()', 'url(g)', "url('a.svg#g')", 'url(//example.invalid/#g)'
  ]

  it.each(REFUSED)('drops a style attribute with anything but a reference to the drawing, form %#', (value) => {
    for (const attr of ATTRS) {
      svgCanvas = createSvgCanvasFixture()
      load(`<path data-note="r" d="M0,0L9,9" style="opacity:0.5;${attr}:${inMarkup(value)}"/>`)
      expect(noted('r').hasAttribute(attr), attr).toBe(false)
      expect(noted('r').getAttribute('opacity'), attr).toBe('0.5')
    }
  })

  it.each([
    ...REFUSED.map((value) => `.a{fill:${value}}`),
    ...[`url(${FILE})`, `"${FILE}"`, 'url(#g)'].map((file) => `@import ${file};.a{fill:url(#g)}`),
    '@\\69mport "a.css";.a{fill:url(#g)}',
    `.a{fill:url(#g)} .b{fill:url(${FILE})}`, `.b{fill:url(${FILE})} .a{fill:url(#g)}`,
    `.a{fill:url(#g)} /* x */ .b{fill:red}`, `.a{content:"url(#g} .b{fill:url(${FILE})}`, `.a{content:'} .b{fill:url(${FILE})} .a{fill:url(#g)}`,
    `.a{fill:url(#g} .b{fill:url(${FILE})}`, `.a{fill:url("#g} .b{fill:url(${FILE})}`, `.a{fill:url("#g\n)} .b{fill:url(${FILE})}`,
    `@font-face{font-family:x;src:url(${FILE})} .a{fill:url(#g)}`
  ])('empties a <style> with anything but references to the drawing, form %#', (text) => {
    load('<rect class="a" width="9" height="9"/>', text)
    expect(css() ?? '').toBe('')
  })

  it.each(XML_BLANKS.map((char) => [char.charCodeAt(0).toString(16).padStart(4, '0'), char] as const))('reads U+%s in a reference as CSS does', (_name, char) => {
    for (const value of [`url(${inXml(char)}#g)`, `url(\\20${inXml(char)}#g)`]) {
      for (const [holder, shape] of [
        ['an attribute', `<rect data-note="r" class="a" width="9" height="9" mask="${value}"/>`],
        ['a style', `<rect data-note="r" class="a" width="9" height="9" style="mask:${value}"/>`],
        ['a <style>', `<style>.a{mask:${value}}</style><rect data-note="r" class="a" width="9" height="9"/>`]
      ] as const) {
        svgCanvas = createSvgCanvasFixture()
        load(shape)
        const kept = holder === 'a <style>' ? css() : noted('r').getAttribute('mask')
        if (isCssBlank(char)) expect(kept, `${holder}: ${value}`).toMatch(new RegExp(`#${now('g')}\\)`))
        else expect(kept ?? '', `${holder}: ${value}`).toBe('')
      }
    }
  })

  it('reads a property in capitals like one in small letters, and refuses the same values in it', () => {
    load('<path data-note="r" d="M0,0L9,9" style="FILL:#00aa00;Stroke-Width:3;Marker-End:url(#g)"/>' +
      `<path data-note="s" d="M0,0L9,9" style="FILL:url(${FILE});Mask:url(${FILE});OPACITY:0.5"/>`)
    expect(['fill', 'stroke-width', 'marker-end'].map((name) => noted('r').getAttribute(name))).toEqual(['#00aa00', '3', `url(#${now('g')})`])
    expect(['fill', 'mask', 'opacity'].map((name) => noted('s').getAttribute(name))).toEqual([null, null, '0.5'])
  })

  it.each([
    ['fill:#ff0000;fill:#00aa00', '#00aa00'],
    ['fill:#ff0000;opacity:1;FILL:#00aa00', '#00aa00'],
    [`fill:#00aa00;fill:url(${FILE})`, '#00aa00']
  ])('takes the last of two equal properties that it can keep: %s', (style, fill) => {
    load(`<rect data-note="r" width="9" height="9" fill="#0000ff" style="${style}"/>`)
    expect(noted('r').getAttribute('fill')).toBe(fill)
  })

  it('takes no reference in a property that has none as an attribute', () => {
    load('<text data-note="r" style="font-family:url(#g);font-size:9px;opacity:url(#g);cursor:url(#g)">x</text>')
    expect([...noted('r').attributes].filter(({ value }) => value.includes('url'))).toEqual([])
    expect(noted('r').getAttribute('font-size')).toBe('9px')
  })

  it('opens a <style> with a font of many megabytes in it', () => {
    load('<rect class="a" data-note="r" width="9" height="9"/>', `@font-face{font-family:x;src:url(data:font/woff2;base64,${'QUJD'.repeat(4_000_000)})}`)
    expect(noted('r')).not.toBeNull()
    expect(css() ?? '').toBe('')
  })

  it.each([
    ['a rule', '<rect class="a" width="9" height="9"/>', '.a{fill:url(#g)}'],
    ['a style attribute', '<rect width="9" height="9" style="fill:url(#g)"/>', '']
  ])('saving keeps the gradient only %s names, and the file opens again the same', (_name, shape, text) => {
    load(shape, text)
    const saved = svgCanvas.getSvgString()
    expect(['g', 'h'].map((id) => noted(id) !== null)).toEqual([true, false])
    const id = now('g')
    const paint = (): string => {
      const content = svgCanvas.getSvgContent()
      return `${content.querySelector('style')?.textContent ?? ''}${content.querySelector('rect')!.getAttribute('fill') ?? ''}`
    }
    expect(paint()).toContain(`url(#${id})`)
    const before = paint()

    svgCanvas = createSvgCanvasFixture()
    expect(svgCanvas.setSvgString(saved)).toBe(true)
    expect(now('g')).toBe(id)
    expect(paint()).toBe(before)
    svgCanvas.getSvgString()
    expect(noted('g')?.id, 'after a second save').toBe(id)
  })
})

describe('a gradient in drawing units', () => {
  const open = (css: string): Element => {
    const svgCanvas = createSvgCanvasFixture()
    expect(svgCanvas.setSvgString(`<svg xmlns="${NS.SVG}" width="100" height="100"><defs>` +
      `<linearGradient id="g" gradientUnits="userSpaceOnUse" x1="0" x2="50"/></defs><style>${css}</style>` +
      '<g class="layer"><title>Layer 1</title><rect width="10" height="10" fill="url(#g)"/><rect class="a" x="40" width="10" height="10"/></g></svg>')).toBe(true)
    return svgCanvas.getElement('g')!
  }

  it('stays as it is when a rule paints with it too, because the rule may paint any shape', () => {
    const gradient = open('.a{fill:url(#g)}')
    expect(['gradientUnits', 'x1', 'x2'].map((name) => gradient.getAttribute(name))).toEqual(['userSpaceOnUse', '0', '50'])
  })

  describe('that an attribute names too', () => {
    const STOPS = '<stop id="first" offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#00aa00"/>'
    const load = (gradients: string, shapes: string, css = '.a{fill:url(#g)}'): SvgCanvas => {
      const svgCanvas = createSvgCanvasFixture()
      expect(svgCanvas.setSvgString(`<svg xmlns="${NS.SVG}" width="100" height="100"><defs>${gradients}</defs><style>${css}</style>` +
        `<g class="layer"><title>Layer 1</title>${shapes}</g></svg>`)).toBe(true)
      return svgCanvas
    }
    const box = (id: string, x: number, paint: string): string => `<rect id="${id}" x="${x}" width="20" height="10" ${paint}/>`
    const paintOf = (svgCanvas: SvgCanvas, id: string, attr = 'fill'): Element => svgCanvas.getRefElem(svgCanvas.getElement(id)!.getAttribute(attr))!
    const numbers = (grad: Element, names: string[]): (string | null)[] => names.map((name) => grad.getAttribute(name))

    it('gives each shape a copy for its own box, for fill and stroke alike, with no id twice', () => {
      const svgCanvas = load(`<linearGradient id="g" gradientUnits="userSpaceOnUse" x1="0" x2="40">${STOPS}</linearGradient>`,
        box('r', 0, 'fill="url(#g)" stroke="url(#g)"') + box('s', 20, 'stroke="url(#g) red"'))
      const [fill, stroke, other] = [paintOf(svgCanvas, 'r'), paintOf(svgCanvas, 'r', 'stroke'), paintOf(svgCanvas, 's', 'stroke')]
      expect(fill).toBe(stroke)
      expect([fill, other].map((grad) => numbers(grad, ['x1', 'x2', 'gradientUnits']))).toEqual([['0', '2', null], ['-1', '1', null]])
      expect(numbers(svgCanvas.getElement('g')!, ['x1', 'x2', 'gradientUnits'])).toEqual(['0', '40', 'userSpaceOnUse'])
      const ids = [...svgCanvas.getSvgContent().querySelectorAll('[id]')].map(({ id }) => id)
      expect(new Set(ids).size).toBe(ids.length)
    })

    it.each([['also names it', '.a{fill:url(#g)}'], ['names it not', '.a{fill:red}']])('converts the numbers of a round one without a focus when a rule %s', (_name, css) => {
      const svgCanvas = load(`<radialGradient id="g" gradientUnits="userSpaceOnUse" cx="10" cy="5" r="10">${STOPS}</radialGradient>`, box('r', 0, 'fill="url(#g)"'), css)
      expect(numbers(paintOf(svgCanvas, 'r'), ['cx', 'cy', 'r', 'fx', 'fy', 'gradientUnits'])).toEqual(['0.5', '0.5', '0.5', '0.5', '0.5', null])
    })

    it('takes over what it has from other gradients, which stay in drawing units', () => {
      const svgCanvas = load(
        `<linearGradient id="base" gradientUnits="userSpaceOnUse" x1="10" x2="30" spreadMethod="reflect">${STOPS}</linearGradient>` +
        '<linearGradient id="g" href="#base" gradientUnits="userSpaceOnUse"/><linearGradient id="h" href="#g" gradientUnits="userSpaceOnUse" x1="0"/>',
        box('r', 20, 'fill="url(#g)"') + box('s', 20, 'fill="url(#h)"'))
      for (const [id, x1, x2] of [['r', '-0.5', '0.5'], ['s', '-1', '0.5']] as const) {
        const grad = paintOf(svgCanvas, id)
        expect(numbers(grad, ['x1', 'x2', 'spreadMethod', 'href', 'gradientUnits']), id).toEqual([x1, x2, 'reflect', null, null])
        expect(grad.children, id).toHaveLength(2)
      }
      expect(['g', 'base'].map((id) => svgCanvas.getElement(id)!.getAttribute('gradientUnits'))).toEqual(['userSpaceOnUse', 'userSpaceOnUse'])
    })

    it.each([
      ['a flat line', 'x1="0" x2="40"', '<line id="r" x1="0" y1="5" x2="20" y2="5" stroke="url(#g)"/>'],
      ['a group', 'x1="0" x2="40"', `<g id="r" fill="url(#g)">${box('s', 0, '')}</g>`],
      ['a percentage', 'x1="0%" x2="40%"', box('r', 0, 'fill="url(#g)"')],
      ['a gradient without its end', 'x1="0"', box('r', 0, 'fill="url(#g)"')]
    ])('leaves %s as the file has it', (_name, attrs, shape) => {
      const svgCanvas = load(`<linearGradient id="g" gradientUnits="userSpaceOnUse" ${attrs}>${STOPS}</linearGradient>`, shape)
      expect([paintOf(svgCanvas, 'r'), paintOf(svgCanvas, 'r', 'stroke')]).toContain(svgCanvas.getElement('g'))
      expect(svgCanvas.getSvgContent().querySelectorAll('linearGradient')).toHaveLength(1)
    })
  })

  it('is converted for its shape when no rule names it', () => {
    expect(open('.a{fill:red}').hasAttribute('gradientUnits')).toBe(false)
  })
})

describe('splitDeclarations', () => {
  it.each<[style: string, parts: string[]]>([
    ['fill:red;stroke:blue;', ['fill:red', 'stroke:blue', '']],
    ['fill:url("#a;b");stroke:url(#c;d)', ['fill:url("#a;b")', 'stroke:url(#c;d)']],
    ["font-family:'a;b';x:1", ["font-family:'a;b'", 'x:1']],
    ['a:"x\\";y";b:c\\;d;e:f', ['a:"x\\";y"', 'b:c\\;d', 'e:f']],
    ['/* it\'s; */fill:red;stroke:blue', ['/* it\'s; */fill:red', 'stroke:blue']],
    ["font-family:it's;fill:red", ["font-family:it's", 'fill:red']]
  ])('splits %j', (style, parts) => { expect(splitDeclarations(style)).toEqual(parts) })
})

describe('renameUrlIds', () => {
  it.each([true, false])('writes an id with special characters so that it ends nothing around it, plain %s', (plain) => {
    expect(renameUrlIds('url(#a) red', () => 'x"),y (z', plain)).toBe('url(#x%22%29%2Cy%20%28z) red')
  })
})
