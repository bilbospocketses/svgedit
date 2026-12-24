import { beforeEach, afterEach, describe, expect, it } from 'vitest'
import { NS } from '../../packages/svgcanvas/core/namespaces.js'
import { createSvgCanvasFixture } from './helpers/createSvgCanvasFixture'

/**
 * Characterizes the rotation-center relocation that changeSelectedAttributeNoUndo
 * performs after a bbox-affecting attribute change on a rotated element. This is
 * the behaviour shared (and deduped) with history.ts's relocateRotationCenter.
 */
describe('changeSelectedAttributeNoUndo() rotation-center relocation', () => {
  let svgCanvas: ReturnType<typeof createSvgCanvasFixture>

  beforeEach(() => {
    svgCanvas = createSvgCanvasFixture()
  })

  afterEach(() => {
    document.body.textContent = ''
  })

  const findRotate = (el: SVGGraphicsElement) => {
    const tlist = el.transform.baseVal
    for (let i = 0; i < tlist.numberOfItems; i++) {
      if (tlist.getItem(i).type === 4) { return tlist.getItem(i) } // SVG_TRANSFORM_ROTATE
    }
    return null
  }

  it('relocates the rotation center to the new bbox center on a bbox-affecting attr change', () => {
    const svgContent = svgCanvas.getSvgContent()
    const rect = document.createElementNS(NS.SVG, 'rect')
    rect.setAttribute('x', '0')
    rect.setAttribute('y', '0')
    rect.setAttribute('width', '40')
    rect.setAttribute('height', '40')
    rect.setAttribute('transform', 'rotate(45 30 30)')
    // jsdom's getBBox is a zero stub; supply real geometry so the relocation has a
    // meaningful center (50,50).
    rect.getBBox = () => ({ x: 0, y: 0, width: 100, height: 100, top: 0, right: 100, bottom: 100, left: 0, toJSON: () => ({}) })
    svgContent.append(rect)

    svgCanvas.changeSelectedAttributeNoUndo('width', 100, [rect])

    const rotate = findRotate(rect)
    const expected = svgCanvas.getSvgRoot().createSVGTransform()
    expected.setRotate(45, 50, 50)
    expect(rotate).not.toBeNull()
    expect(rotate!.angle).toBe(45)
    expect(rotate!.matrix.e).toBeCloseTo(expected.matrix.e, 4)
    expect(rotate!.matrix.f).toBeCloseTo(expected.matrix.f, 4)
  })

  it('leaves the rotation transform untouched for a non-bbox-affecting attr', () => {
    const svgContent = svgCanvas.getSvgContent()
    const rect = document.createElementNS(NS.SVG, 'rect')
    rect.setAttribute('x', '0')
    rect.setAttribute('y', '0')
    rect.setAttribute('width', '40')
    rect.setAttribute('height', '40')
    rect.setAttribute('transform', 'rotate(45 30 30)')
    svgContent.append(rect)

    svgCanvas.changeSelectedAttributeNoUndo('fill', '#0f0', [rect])

    const rotate = findRotate(rect)
    const expected = svgCanvas.getSvgRoot().createSVGTransform()
    expected.setRotate(45, 30, 30)
    expect(rotate!.angle).toBe(45)
    expect(rotate!.matrix.e).toBeCloseTo(expected.matrix.e, 4)
    expect(rotate!.matrix.f).toBeCloseTo(expected.matrix.f, 4)
    expect(rect.getAttribute('fill')).toBe('#0f0')
  })
})

/** Moving a text also rewrites the x, y and font-size of its tspans. */
describe('undoing a move of a text with children', () => {
  const TEXTS: Record<string, string> = {
    'an inline tspan': '<text x="100" y="200">Hello <tspan fill="red">world</tspan></text>',
    'positioned tspans': '<text x="100" y="200" font-size="24"><tspan x="100" y="200">one</tspan><tspan x="100" y="230" font-size="12">two</tspan></text>',
    'a tspan with only x': '<text x="100" y="200" font-size="24">one<tspan x="100" dy="1.2em">two</tspan></text>',
    'a tspan with only y': '<text x="100" y="200" font-size="24">one<tspan y="230">two</tspan></text>',
    'a title': '<text x="100" y="200" font-size="24"><title>Tip</title>Hello</text>',
    'a link': '<text x="100" y="200" font-size="24">Hello <a href="#there">there</a></text>',
    'no position of its own': '<text font-size="24">Hello <tspan>world</tspan></text>',
    'a rotation': '<text x="100" y="200" font-size="24" transform="rotate(30 100 200)">one<tspan x="100" y="230">two</tspan></text>'
  }

  let svgCanvas: ReturnType<typeof createSvgCanvasFixture>

  beforeEach(() => {
    svgCanvas = createSvgCanvasFixture()
  })

  afterEach(() => {
    document.body.textContent = ''
  })

  const addText = (markup: string): Element => {
    const parsed = new DOMParser().parseFromString(`<svg xmlns="${NS.SVG}">${markup}</svg>`, 'image/svg+xml')
    const text = document.importNode(parsed.documentElement.firstElementChild!, true)
    svgCanvas.getCurrentDrawing().getCurrentLayer()!.append(text)
    return text
  }

  /** Every attribute of the text and of everything in it, whatever their order. */
  const attributes = (text: Element) => [text, ...text.querySelectorAll('*')].map(elem => ({
    tag: elem.tagName,
    ...Object.fromEntries([...elem.attributes].map(({ name, value }) => [name, value]))
  }))

  it.each(Object.entries(TEXTS))('restores every attribute: %s', (_name, markup) => {
    const text = addText(markup)
    const before = attributes(text)
    svgCanvas.selectOnly([text], true)
    svgCanvas.moveSelectedElements(50, 30)
    const moved = attributes(text)
    expect(moved).not.toEqual(before)

    for (let cycle = 1; cycle <= 3; cycle++) {
      svgCanvas.undoMgr.undo()
      expect(attributes(text), `undo ${cycle}`).toEqual(before)
      svgCanvas.undoMgr.redo()
      expect(attributes(text), `redo ${cycle}`).toEqual(moved)
    }
  })

  it('reports the text, not its tspans, as what undo and redo changed', () => {
    const text = addText(TEXTS['positioned tspans']!)
    svgCanvas.selectOnly([text], true)
    svgCanvas.moveSelectedElements(50, 30)
    const changed: Element[] = []
    svgCanvas.bind('changed', (_win: unknown, elems: Element[]) => { changed.push(...elems) })
    svgCanvas.undoMgr.undo()
    svgCanvas.undoMgr.redo()
    expect(new Set(changed)).toEqual(new Set([text]))
  })
})
