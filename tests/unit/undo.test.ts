import { beforeEach, afterEach, describe, expect, it } from 'vitest'
import { BatchCommand, InsertElementCommand, type Command } from '../../packages/svgcanvas/core/history.js'
import { NS } from '../../packages/svgcanvas/core/namespaces.js'
import { createSvgCanvasFixture } from './helpers/createSvgCanvasFixture'

/**
 * Characterizes how changeSelectedAttributeNoUndo takes the center of a rotation along
 * with the middle of the element, as undo and redo do with followMiddle of history.ts.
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

  it.each([
    // The middle goes from 20,50 to 50,50.
    ['in the middle', 'rotate(45 20 50)', 50, 50],
    ['elsewhere', 'rotate(45 30 10)', 60, 10]
  ])('relocates a rotation center %s by as much as the bbox center moves', (_name, transform, x, y) => {
    const svgContent = svgCanvas.getSvgContent()
    const rect = document.createElementNS(NS.SVG, 'rect')
    rect.setAttribute('x', '0')
    rect.setAttribute('y', '0')
    rect.setAttribute('width', '40')
    rect.setAttribute('height', '100')
    rect.setAttribute('transform', transform)
    svgContent.append(rect)

    svgCanvas.changeSelectedAttributeNoUndo('width', 100, [rect])

    const rotate = findRotate(rect)
    const expected = svgCanvas.getSvgRoot().createSVGTransform()
    expected.setRotate(45, x, y)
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

/** Moving a text also rewrites the x and y of its tspans. */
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

describe('undo and redo keep the current layer', () => {
  let svgCanvas: ReturnType<typeof createSvgCanvasFixture>

  beforeEach(() => {
    svgCanvas = createSvgCanvasFixture()
    svgCanvas.setSvgString(`<svg xmlns="${NS.SVG}" width="640" height="480">${['Bottom', 'Middle', 'Top'].map(name =>
      `<g class="layer"><title>${name}</title><rect id="in-${name}" width="10" height="10"/></g>`
    ).join('')}</svg>`)
  })

  afterEach(() => {
    document.body.textContent = ''
  })

  const drawing = () => svgCanvas.getCurrentDrawing()
  const layerNames = () => drawing().all_layers.map(layer => layer.getName())

  /** Checks that `group` is the layer that gets the next shape, and the only one that takes the pointer. */
  const expectCurrent = (group: Element, label: string) => {
    expect(drawing().getCurrentLayer(), label).toBe(group)
    const active = drawing().all_layers.filter(layer => layer.getGroup().style.pointerEvents === 'all')
    expect(active.map(layer => layer.getGroup()), label).toEqual([group])
    const shape = svgCanvas.addSVGElementsFromJson({ element: 'rect', attr: { id: 'next', width: 5, height: 5 } })
    expect(shape.parentNode, label).toBe(group)
    shape.remove()
  }

  /** Each change starts in `from` and ends in `to`, the layer the user then works in. */
  const CHANGES: Array<{ name: string, from: string, to: string, change: () => void }> = [
    { name: 'adding a document title', from: 'Bottom', to: 'Bottom', change: () => { svgCanvas.setDocumentTitle('Drawing') } },
    { name: 'a rename', from: 'Bottom', to: 'Renamed', change: () => { svgCanvas.renameCurrentLayer('Renamed') } },
    { name: 'a create', from: 'Top', to: 'Bottom', change: () => { svgCanvas.createLayer('New') } },
    { name: 'a delete', from: 'Middle', to: 'Bottom', change: () => { svgCanvas.deleteCurrentLayer() } },
    { name: 'a reorder', from: 'Bottom', to: 'Bottom', change: () => { svgCanvas.setCurrentLayerPosition(1) } },
    { name: 'a clone', from: 'Bottom', to: 'Bottom', change: () => { svgCanvas.cloneLayer('Copy') } },
    { name: 'a merge', from: 'Middle', to: 'Bottom', change: () => { svgCanvas.mergeLayer() } },
    { name: 'a merge of all layers', from: 'Middle', to: 'Bottom', change: () => { svgCanvas.mergeAllLayers() } }
  ]

  for (const hidden of [false, true]) {
    it.each(CHANGES)(`of $name${hidden ? ', with the top layer hidden' : ''}`, ({ from, to, change }) => {
      if (hidden) svgCanvas.setLayerVisibility('Top', false)
      svgCanvas.setCurrentLayer(from)
      const before = layerNames()
      const undoSize = svgCanvas.undoMgr.getUndoStackSize()
      change()
      expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(undoSize + 1)
      const after = layerNames()
      svgCanvas.setCurrentLayer(to)
      const group = drawing().getCurrentLayer()!

      for (let cycle = 1; cycle <= 2; cycle++) {
        svgCanvas.undoMgr.undo()
        expect(layerNames(), `undo ${cycle}`).toEqual(before)
        expectCurrent(group, `undo ${cycle}`)
        svgCanvas.undoMgr.redo()
        expect(layerNames(), `redo ${cycle}`).toEqual(after)
        expectCurrent(group, `redo ${cycle}`)
      }
    })
  }

  it('finds the layer by its group when two layers share a name', () => {
    drawing().getLayerByName('Top')!.querySelector('title')!.textContent = 'Bottom'
    svgCanvas.setCurrentLayer('Bottom')
    const group = drawing().getCurrentLayer()!
    svgCanvas.setDocumentTitle('Drawing')
    svgCanvas.undoMgr.undo()
    expectCurrent(group, 'undo')
  })

  it('picks the top layer when undoing a create or redoing a delete removes the current one', () => {
    const top = drawing().getLayerByName('Top')!
    svgCanvas.setCurrentLayer('Bottom')
    svgCanvas.createLayer('New')
    svgCanvas.undoMgr.undo()
    expectCurrent(top, 'undo create')

    svgCanvas.setCurrentLayer('Bottom')
    svgCanvas.deleteCurrentLayer()
    svgCanvas.undoMgr.undo()
    svgCanvas.setCurrentLayer('Bottom')
    svgCanvas.undoMgr.redo()
    expectCurrent(top, 'redo delete')
  })
})

describe('beforeUndoStep', () => {
  it('lets an extension add to a step before it is stored, so that one undo takes both back', () => {
    const svgCanvas = createSvgCanvasFixture()
    const add = (id: string): InsertElementCommand =>
      new InsertElementCommand(svgCanvas.addSVGElementsFromJson({ element: 'rect', attr: { id } }))
    const sizes: number[] = []
    svgCanvas.extensions.test = {
      beforeUndoStep: ({ cmd }: { cmd: Command }) => {
        sizes.push(svgCanvas.undoMgr.getUndoStackSize())
        ;(cmd as BatchCommand).addSubCommand(add('byExtension'))
      }
    }
    const step = new BatchCommand('Draw')
    step.addSubCommand(add('drawn'))
    svgCanvas.addCommandToHistory(step)
    const there = (): string[] => [...svgCanvas.getSvgContent().querySelectorAll('rect')].map(({ id }) => id)
    expect([sizes, svgCanvas.undoMgr.getUndoStackSize(), there()]).toEqual([[0], 1, ['drawn', 'byExtension']])
    svgCanvas.undoMgr.undo()
    expect(there()).toEqual([])
    svgCanvas.undoMgr.redo()
    expect(there()).toEqual(['drawn', 'byExtension'])
    expect(sizes).toHaveLength(1)
  })
})
