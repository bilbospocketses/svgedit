// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import type SvgCanvas from '../../packages/svgcanvas/svgcanvas.js'
import { NS } from '../../packages/svgcanvas/core/namespaces.js'
import { getHref, getUrlFromAttr } from '../../packages/svgcanvas/core/utilities.js'
import { createSvgCanvasFixture } from './helpers/createSvgCanvasFixture.js'
import { inHref, inUrl } from './helpers/referenceSpellings.js'

const REMOVABLE = 'linearGradient, radialGradient, filter, marker, svg, symbol'

let svgCanvas: SvgCanvas
let content: Element

/** Fill the canvas directly, so rows can hold markup the load-time sanitizer strips. */
const load = (markup: string): void => {
  const doc = new DOMParser().parseFromString(
    `<svg xmlns="${NS.SVG}" xmlns:xlink="${NS.XLINK}">${markup}</svg>`, 'image/svg+xml'
  )
  expect(doc.querySelector('parsererror')).toBeNull()
  content.replaceChildren(...[...doc.documentElement.childNodes].map((n) => document.importNode(n, true)))
}

const removeUnused = (): number => {
  let total = 0
  let removed: number
  while ((removed = svgCanvas.removeUnusedDefElems()) > 0) total += removed
  return total
}

const idsIn = (root: Element): string[] =>
  [...root.querySelectorAll('[id]')].filter((el) => el.matches(REMOVABLE)).map((el) => el.id)

beforeEach(() => {
  svgCanvas = createSvgCanvasFixture()
  content = svgCanvas.getSvgContent()
})

const lin = (id: string, attrs = ''): string => `<linearGradient id="${id}" ${attrs}/>`

/** Name, `<defs>` markup, drawing markup, ids that must survive. */
type Row = [name: string, defs: string, drawing: string, kept: string[]]

describe('removeUnusedDefElems keeps what the multi-pass scan kept', () => {
  const rows: Row[] = [
    ['fill', lin('a') + lin('x'), '<rect fill="url(#a)"/>', ['a']],
    ['stroke', '<radialGradient id="a"/>' + lin('x'), '<rect stroke="url(#a)"/>', ['a']],
    ['filter', '<filter id="a"/><filter id="x"/>', '<rect filter="url(#a)"/>', ['a']],
    ['marker-start, -mid and -end', '<marker id="a"/><marker id="b"/><marker id="c"/><marker id="x"/>',
      '<path marker-start="url(#a)" marker-mid="url(#b)" marker-end="url(#c)"/>', ['a', 'b', 'c']],
    ['a double-quoted url', lin('a'), '<rect fill="url(&quot;#a&quot;)"/>', ['a']],
    ['a single-quoted url', lin('a'), '<rect fill="url(\'#a\')"/>', ['a']],
    ['a url with a fallback color', lin('a'), '<rect fill="url(#a) red"/>', ['a']],
    ['use with href', '<symbol id="a"/><symbol id="x"/>', '<use href="#a"/>', ['a']],
    ['use with xlink:href', '<symbol id="a"/><svg id="b"/>', '<use xlink:href="#a"/><use xlink:href="#b"/>', ['a', 'b']],
    ['a gradient that inherits through href', lin('a') + lin('b', 'href="#a"') + lin('x'),
      '<rect fill="url(#b)"/>', ['a', 'b']],
    ['a gradient that inherits through xlink:href', lin('a') + lin('b', 'xlink:href="#a"'),
      '<rect fill="url(#b)"/>', ['a', 'b']],
    ['a chain nothing uses', lin('a') + lin('b', 'href="#a"') + lin('c', 'href="#b"'), '<rect/>', []],
    ['a chain in the reverse order', lin('c', 'href="#b"') + lin('b', 'href="#a"') + lin('a'), '<rect/>', []],
    ['a def shared by a used and an unused def', lin('a') + lin('b', 'href="#a"') + lin('x', 'href="#a"'),
      '<rect fill="url(#b)"/>', ['a', 'b']],
    ['a cycle nothing uses', lin('a', 'href="#b"') + lin('b', 'href="#a"'), '<rect/>', ['a', 'b']],
    ['a def that refers to itself', lin('a', 'href="#a"'), '<rect/>', ['a']],
    ['a chain that hangs off a cycle', lin('a', 'href="#b"') + lin('b', 'href="#a"') + lin('c', 'href="#a"'),
      '<rect/>', ['a', 'b']],
    ['a symbol whose content uses itself', '<symbol id="a"><use href="#a"/></symbol>', '<rect/>', ['a']],
    ['defs used inside a used symbol', lin('a') + '<symbol id="s"><rect fill="url(#a)"/></symbol>',
      '<use href="#s"/>', ['a', 's']],
    ['defs used inside an unused symbol', lin('a') + '<symbol id="s"><rect fill="url(#a)"/></symbol>', '<rect/>', []],
    ['an unused symbol that holds the gradient it uses',
      '<symbol id="s">' + lin('a') + '<rect fill="url(#a)"/></symbol>', '<rect/>', []],
    ['an unused gradient inside a used symbol',
      '<symbol id="s">' + lin('x') + '<rect/></symbol>', '<use href="#s"/>', ['s']],
    ['two unused symbols that use what the other holds',
      '<symbol id="s">' + lin('a') + '<rect fill="url(#b)"/></symbol><symbol id="t">' + lin('b') + '<rect fill="url(#a)"/></symbol>',
      '<rect/>', []],
    ['defs used by a pattern, clipPath or mask, which are never removed',
      lin('a') + '<filter id="b"/>' + lin('c') +
      '<pattern id="p"><rect fill="url(#a)"/></pattern><clipPath id="q"><rect filter="url(#b)"/></clipPath><mask id="r"><rect fill="url(#c)"/></mask>',
      '<rect/>', ['a', 'b', 'c']],
    ['a gradient outside defs', lin('x'), '<g>' + lin('a') + '</g>', ['a']],
    ['defs in nested and later defs elements', '<symbol id="s"><defs>' + lin('a') + lin('x') + '</defs><rect fill="url(#a)"/></symbol>',
      '<use href="#s"/><defs>' + lin('y') + lin('b') + '</defs><rect fill="url(#b)"/>', ['s', 'a', 'b']],
    ['every def that carries a used id', lin('a') + lin('a'), '<rect fill="url(#a)"/>', ['a', 'a']],
    ['an HTML link is not a use', lin('x'),
      `<foreignObject><a xmlns="${NS.HTML}" href="#x">x</a></foreignObject>`, []],
    ['a clip-path or mask that names no def', lin('x'), '<rect clip-path="url(#none)" mask="url(#none)"/>', []],
    ['an svg directly in defs, and one nested in an unused symbol',
      '<svg id="x"><svg id="y"/></svg><symbol id="s"><svg id="z"/></symbol>', '<rect/>', []]
  ]

  it.each(rows)('%s', (_name, defs, drawing, kept) => {
    load(`<defs>${defs}</defs>${drawing}`)
    removeUnused()
    expect(idsIn(content)).toEqual(kept)
  })

  it('removes a def with no id', () => {
    load('<defs><linearGradient/></defs><rect/>')
    expect(removeUnused()).toBe(1)
    expect(content.querySelector('linearGradient')).toBeNull()
  })

  it('leaves a drawing without defs alone', () => {
    load('<rect fill="url(#a)"/>')
    expect(removeUnused()).toBe(0)
  })

  it('remembers each removed def, so undoing a delete after a save brings its gradient back', () => {
    svgCanvas.setSvgString(
      `<svg xmlns="${NS.SVG}" width="100" height="100"><defs><linearGradient id="a" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#f00"/></linearGradient></defs>` +
      '<g><title>Layer 1</title><rect id="r" width="10" height="10" fill="url(#a)"/></g></svg>'
    )
    svgCanvas.selectOnly([svgCanvas.getElement('r')!])
    svgCanvas.deleteSelectedElements()
    expect(svgCanvas.getSvgString()).not.toContain('linearGradient')
    svgCanvas.undoMgr.undo()
    expect(svgCanvas.getSvgString()).toContain('linearGradient id="a"')
  })
})

describe('removeUnusedDefElems keeps defs the multi-pass scan lost', () => {
  const rows: Row[] = [
    ['inline style', lin('a') + '<filter id="b"/>' + lin('x'),
      '<rect style="fill:url(#a);filter:url(\'#b\')"/>', ['a', 'b']],
    ['the marker shorthand in an inline style', '<marker id="a"/>', '<path style="marker:url(#a)"/>', ['a']],
    ['<style> text', lin('a') + '<filter id="b"/><marker id="c"/>' + lin('x'),
      '<style>.p { fill: url(#a); filter: url( "#b" ) } path { marker: url(#c) }</style><path class="p"/>', ['a', 'b', 'c']],
    ['<style> text inside defs', '<style>.p { fill: url(#a) }</style>' + lin('a'), '<path class="p"/>', ['a']],
    ['a chain whose head only <style> uses', lin('a') + lin('b', 'href="#a"'),
      '<style>.p { fill: url(#b) }</style><path class="p"/>', ['a', 'b']],
    ['spaces inside url()', lin('a'), '<rect fill="url( #a )"/>', ['a']],
    ['an animation that switches between gradients', lin('a') + lin('b'),
      '<rect><animate attributeName="fill" values="url(#a);url(#b)"/></rect>', ['a', 'b']],
    ['a style on HTML content', '<filter id="a"/>',
      `<foreignObject><p xmlns="${NS.HTML}" style="filter:url(#a)">x</p></foreignObject>`, ['a']],
    ['a used gradient inside an unused symbol', '<symbol id="s">' + lin('a') + lin('x') + '</symbol>',
      '<rect fill="url(#a)"/>', ['s', 'a']],
    ['a used shape inside an unused symbol, and what that symbol uses',
      lin('a') + '<symbol id="s"><path id="p" fill="url(#a)"/></symbol>', '<use href="#p"/>', ['a', 's']],
    ['what a self-referring def inside that symbol uses',
      '<symbol id="t"><path id="q"/></symbol>' +
      '<symbol id="s"><path id="p"/><symbol id="c"><use href="#c"/><use href="#q"/></symbol></symbol>',
      '<use href="#p"/>', ['t', 's', 'c']],
    ['an svg nested in a used symbol or svg, but not an unused one in its own defs',
      '<symbol id="s"><g><svg id="a"><defs><svg id="x"/></defs></svg></g></symbol><svg id="t"><svg id="b"/></svg>',
      '<use href="#s"/><use href="#t"/>', ['s', 'a', 't', 'b']],
    ['an svg nested in a group, pattern or mask, which are never removed',
      '<g id="g"><svg id="a"/></g><pattern id="p"><svg id="b"/></pattern><mask id="m"><svg id="c"/></mask>',
      '<use href="#g"/><rect fill="url(#p)" mask="url(#m)"/>', ['a', 'b', 'c']]
  ]

  it.each(rows)('%s', (_name, defs, drawing, kept) => {
    load(`<defs>${defs}</defs>${drawing}`)
    removeUnused()
    expect(idsIn(content)).toEqual(kept)
  })

  it('a filter on the drawing itself survives a load and save', () => {
    svgCanvas.setSvgString(
      `<svg xmlns="${NS.SVG}" width="100" height="100" filter="url(#a)"><defs><filter id="a"><feGaussianBlur stdDeviation="2"/></filter></defs>` +
      '<g><title>Layer 1</title><rect width="10" height="10"/></g></svg>'
    )
    const saved = svgCanvas.getSvgString()
    expect(saved).toContain('filter="url(#a)"')
    expect(saved).toContain('<filter id="a"')
  })

  it('an imported file keeps its nested svg through a save, and so does a second import of it', () => {
    const file = `<svg xmlns="${NS.SVG}" width="100" height="100"><g><rect width="5" height="5" fill="#00ff00"/>` +
      '<svg viewBox="0 0 10 10" width="10" height="10"><rect width="10" height="10" fill="#ff0000"/></svg></g></svg>'
    const artwork = (use: Element | null): (string | null)[] => {
      const symbol = svgCanvas.getElement(getHref(use!)!.slice(1))!
      return ['g > rect', 'g > svg > rect'].map((shape) => symbol.querySelector(shape)?.getAttribute('fill') ?? null)
    }
    const first = svgCanvas.importSvgString(file)
    const saved = new DOMParser().parseFromString(svgCanvas.getSvgString(), 'image/svg+xml')
    expect(saved.querySelector('symbol svg > rect')?.getAttribute('fill')).toBe('#ff0000')
    expect(artwork(first)).toEqual(['#00ff00', '#ff0000'])

    const second = svgCanvas.importSvgString(file)
    svgCanvas.getSvgString()
    expect(second).not.toBe(first)
    expect(artwork(second)).toEqual(['#00ff00', '#ff0000'])
  })

  it('importing a file again after its first copy was deleted and saved away brings all of it', () => {
    const file = `<svg xmlns="${NS.SVG}" width="100" height="100"><svg width="10" height="10"><rect width="10" height="10" fill="#ff0000"/></svg></svg>`
    svgCanvas.selectOnly([svgCanvas.importSvgString(file)!])
    svgCanvas.deleteSelectedElements()
    svgCanvas.getSvgString()
    expect(content.querySelector('symbol')).toBeNull()
    const again = svgCanvas.importSvgString(file)
    svgCanvas.getSvgString()
    expect(svgCanvas.getElement(getHref(again!)!.slice(1))!.querySelector('svg > rect')?.getAttribute('fill')).toBe('#ff0000')
  })
})

describe('removeUnusedDefElems reads references the way browsers do', () => {
  /** Load a def with the id, its only user, and a def nothing uses. Return the ids left after a save. */
  const keptWith = (id: string, use: (shape: Element) => void): string[] => {
    load(`<defs>${lin('')}${lin('unused')}</defs><rect/><style/>`)
    content.querySelector('linearGradient')!.id = id
    use(content.querySelector('rect')!)
    removeUnused()
    return idsIn(content)
  }

  it.each(inUrl)('id %j from url(%s)', (id, ref) => {
    expect(keptWith(id, (rect) => { rect.setAttribute('fill', `url(${ref})`) }), 'fill').toEqual([id])
    expect(keptWith(id, (rect) => { rect.setAttribute('style', `stroke:red;fill:url( ${ref} ) none`) }), 'inline style').toEqual([id])
    expect(keptWith(id, () => { content.querySelector('style')!.textContent = `rect{fill:url(${ref})}` }), '<style>').toEqual([id])
  })

  it.each(inHref)('id %j from href %j', (id, ref) => {
    expect(keptWith(id, (rect) => { rect.setAttribute('href', ref) }), 'href').toEqual([id])
    expect(keptWith(id, (rect) => { rect.setAttributeNS(NS.XLINK, 'xlink:href', ref) }), 'xlink:href').toEqual([id])
  })

  it('keeps both defs when the raw and the decoded reading name one each', () => {
    load(`<defs>${lin('a%20b')}${lin('unused')}<linearGradient id="a b"/></defs><rect fill="url(#a%20b)"/>`)
    removeUnused()
    expect(idsIn(content)).toEqual(['a%20b', 'a b'])
  })

  it('still removes a def whose id a reference only resembles', () => {
    load(`<defs>${lin('a')}${lin('b')}${lin('ab%')}</defs><rect fill="url(#a%20b)"/><use href="#a\\62"/>`)
    expect(removeUnused()).toBe(3)
  })
})

/** The multi-pass scan, one pass per call, as it was before it became a single scan. */
const oldPass = (root: Element): string[] => {
  const uses: string[] = []
  for (const el of root.getElementsByTagNameNS(NS.SVG, '*')) {
    for (const attr of ['fill', 'stroke', 'filter', 'marker-start', 'marker-mid', 'marker-end']) {
      const ref = getUrlFromAttr(el.getAttribute(attr))
      if (ref) uses.push(ref.slice(1))
    }
    const href = getHref(el)
    if (href?.startsWith('#')) uses.push(href.slice(1))
  }
  const removed: string[] = []
  Array.prototype.forEach.call(root.getElementsByTagNameNS(NS.SVG, 'defs'), (def: Element) => {
    for (const el of [...def.querySelectorAll(REMOVABLE)].reverse()) {
      if (uses.includes(el.id)) continue
      removed.push(el.id)
      el.remove()
    }
  })
  return removed
}

describe('removeUnusedDefElems against the multi-pass scan on generated drawings', () => {
  /** Small seeded generator (mulberry32), so a failing drawing can be rebuilt from its seed. */
  const random = (seed: number) => (n: number): number => {
    seed = (seed + 0x6D2B79F5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) % n
  }

  const drawing = (seed: number): string => {
    const pick = random(seed)
    const ids = 3 + pick(8)
    let next = 0
    const ref = (): string => `n${pick(ids + 1)}`
    const shape = (): string => pick(2) ? `<rect fill="url(#${ref()})"/>` : `<use href="#${ref()}"/>`
    const def = (depth: number): string => {
      // One id in twelve repeats, as pasted or merged files do.
      const id = pick(12) ? `n${next++}` : ref()
      switch (pick(5)) {
        case 0: return `<linearGradient id="${id}"/>`
        case 1: return `<radialGradient id="${id}" href="#${ref()}"/>`
        case 2: return `<pattern id="${id}">${shape()}</pattern>`
        default: {
          const inner = depth < 2 ? Array.from({ length: pick(3) }, () => def(depth + 1)).join('') : ''
          return `<symbol id="${id}">${inner}${pick(3) ? shape() : ''}</symbol>`
        }
      }
    }
    let defs = ''
    while (next < ids) defs += def(0)
    return `<defs>${defs}</defs>${Array.from({ length: pick(3) }, shape).join('')}`
  }

  /** What each reference left in `root` points at, as positions in the original drawing. */
  const targets = (root: Element): (string | null)[] => {
    const first = new Map<string, string | null>()
    for (const el of root.querySelectorAll('[id]')) {
      if (!first.has(el.id)) first.set(el.id, el.getAttribute('data-n'))
    }
    return [...root.querySelectorAll('[fill], [href]')].map((el) => {
      const id = getHref(el)?.slice(1) ?? getUrlFromAttr(el.getAttribute('fill'))?.slice(1) ?? ''
      return `${el.getAttribute('data-n')}->${first.get(id) ?? 'nothing'}`
    })
  }

  it('keeps the same defs, or more only where the old scan broke a live reference', () => {
    let same = 0
    let repaired = 0
    for (let seed = 1; seed <= 3000; seed++) {
      load(drawing(seed))
      content.querySelectorAll('*').forEach((el, i) => { el.setAttribute('data-n', String(i)) })
      const before = new Set(targets(content))
      const old = content.cloneNode(true) as Element
      const oldRemoved: string[] = []
      for (let pass = oldPass(old); pass.length; pass = oldPass(old)) oldRemoved.push(...pass)

      const total = removeUnused()
      const positions = (root: Element) => [...root.querySelectorAll('*')].map((el) => el.getAttribute('data-n'))
      const kept = new Set(positions(content))

      expect(positions(old).filter((n) => !kept.has(n)), `seed ${seed} lost a def`).toEqual([])
      expect(targets(content).filter((t) => !before.has(t)), `seed ${seed} broke a reference`).toEqual([])
      if (targets(old).every((t) => before.has(t))) {
        expect(positions(content), `seed ${seed} kept a different set`).toEqual(positions(old))
        expect(total, `seed ${seed} counted differently`).toBe(oldRemoved.length)
        same++
      } else {
        repaired++
      }
    }
    // Both kinds of drawing must really occur, or the comparison above proves nothing.
    expect(same).toBeGreaterThan(1000)
    expect(repaired).toBeGreaterThan(50)
  })
})

describe('saving scans the drawing once', () => {
  /** How often saving reads the attributes of a plain shape next to a chain of unused gradients. */
  const readsWithChain = (length: number): number => {
    let defs = lin('c0')
    for (let i = 1; i < length; i++) defs += lin(`c${i}`, `href="#c${i - 1}"`)
    load(`<defs>${defs}</defs><g><title>Layer 1</title><rect id="probe" width="1" height="1"/></g>`)
    const probe = content.querySelector('#probe')!
    let reads = 0
    const { getAttribute } = probe
    probe.getAttribute = (name) => { reads++; return getAttribute.call(probe, name) }
    const attributes = Object.getOwnPropertyDescriptor(Element.prototype, 'attributes')!.get!
    Object.defineProperty(probe, 'attributes', { get () { reads++; return attributes.call(this) as NamedNodeMap } })
    svgCanvas.svgCanvasToString()
    expect(idsIn(content)).toEqual([])
    return reads
  }

  it('however long the chain of unused defs is', () => {
    expect(readsWithChain(40)).toBe(readsWithChain(1))
  })

  it('and one call removes the whole chain', () => {
    load(`<defs>${lin('a')}${lin('b', 'href="#a"')}${lin('c', 'href="#b"')}</defs>`)
    expect(svgCanvas.removeUnusedDefElems()).toBe(3)
    expect(svgCanvas.removeUnusedDefElems()).toBe(0)
  })
})
