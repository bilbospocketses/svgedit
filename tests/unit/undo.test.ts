import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import { BatchCommand, ChangeElementCommand, InsertElementCommand, type Command } from '../../packages/svgcanvas/core/history.js'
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

  /** A canvas with one shape, 5 wide, and an extension that answers each step. */
  const withShape = (answer: (step: BatchCommand, shape: Element) => void) => {
    const svgCanvas = createSvgCanvasFixture()
    const shape = svgCanvas.addSVGElementsFromJson({ element: 'rect', attr: { width: 5 } })
    const told: Command[] = []
    svgCanvas.extensions.test = {
      beforeUndoStep: ({ cmd, step }: { cmd: Command, step: BatchCommand }) => {
        told.push(cmd)
        answer(step, shape)
      }
    }
    /** Makes the shape 7 wide. */
    const widen = (): ChangeElementCommand => {
      const width = shape.getAttribute('width')
      shape.setAttribute('width', '7')
      return new ChangeElementCommand(shape, { width }, 'wider')
    }
    return { svgCanvas, shape, told, widen, steps: () => svgCanvas.undoMgr.undoStack }
  }
  const setHeight = (step: BatchCommand, shape: Element) => {
    const height = shape.getAttribute('height')
    shape.setAttribute('height', '9')
    step.addSubCommand(new ChangeElementCommand(shape, { height }))
  }

  it('takes a single command as well, and records it bare when nothing is added', () => {
    const { svgCanvas, told, widen, steps } = withShape(step => { expect(step.stack).toHaveLength(1) })
    const cmd = widen()
    svgCanvas.addCommandToHistory(cmd)
    expect(told).toEqual([cmd])
    expect(steps()).toEqual([cmd])
    expect(steps()[0]).toBe(cmd)
  })

  it('lets an extension add to a single command, under its name', () => {
    const { svgCanvas, shape, widen, steps } = withShape(setHeight)
    svgCanvas.addCommandToHistory(widen())
    const size = () => [shape.getAttribute('width'), shape.getAttribute('height')]
    expect([steps().length, svgCanvas.undoMgr.getNextUndoCommandText()]).toEqual([1, 'Change rect wider'])
    svgCanvas.undoMgr.undo()
    expect(size()).toEqual(['5', null])
    svgCanvas.undoMgr.redo()
    expect(size()).toEqual(['7', '9'])
  })

  it('leaves no step, and nothing to undo or redo, when what is added cancels the change out', () => {
    let isHeld = false
    const { svgCanvas, shape, widen, steps } = withShape((step) => {
      if (!isHeld) return
      shape.setAttribute('width', '5')
      step.addSubCommand(new ChangeElementCommand(shape, { width: '7' }))
    })
    svgCanvas.addCommandToHistory(widen())
    svgCanvas.undoMgr.undo()
    isHeld = true
    const batch = new BatchCommand()
    batch.addSubCommand(widen())
    svgCanvas.addCommandToHistory(batch)
    // Redo is still there, as nothing has happened.
    expect([batch.isEmpty(), svgCanvas.undoMgr.getUndoStackSize(), steps().length]).toEqual([true, 0, 1])
  })

  it('stays a step when its values are equal and no extension adds to it', () => {
    const { svgCanvas, shape, steps } = withShape(() => { /* adds nothing */ })
    const same = () => new ChangeElementCommand(shape, { width: '5' })
    const batch = new BatchCommand()
    batch.addSubCommand(same())
    svgCanvas.addCommandToHistory(batch)
    svgCanvas.addCommandToHistory(same())
    expect([steps().length, steps()[0], batch.stack.length]).toEqual([2, batch, 1])
  })

  it('tells `changed` of a move and a turn without a step, as the caller records or previews them', () => {
    const { svgCanvas, shape, told } = withShape(() => { /* adds nothing */ })
    let changed = 0
    svgCanvas.bind('changed', () => { changed++ })
    svgCanvas.selectOnly([shape])
    expect(svgCanvas.moveSelectedElements(4, 3, false)).toBeInstanceOf(BatchCommand)
    expect([changed, told.length]).toEqual([1, 0])
    svgCanvas.setRotationAngle(30, true)
    expect([changed, told.length, svgCanvas.getRotationAngle(shape)]).toEqual([1, 0, 30])
    // jsdom writes no transform list into the attribute, so no step is offered here. It is told of all the same.
    svgCanvas.setRotationAngle(60)
    expect(changed).toBe(2)
  })

  it('makes a step of an empty batch only when something is added to it', () => {
    let isAdding = false
    const { svgCanvas, shape, steps } = withShape((step, shape) => { if (isAdding) setHeight(step, shape) })
    svgCanvas.addCommandToHistory(new BatchCommand())
    expect(steps()).toHaveLength(0)
    isAdding = true
    svgCanvas.addCommandToHistory(new BatchCommand())
    expect(steps()).toHaveLength(1)
    svgCanvas.undoMgr.undo()
    expect(shape.getAttribute('height')).toBeNull()
  })

  it('is told of a change that ends as it began, but not inside of another one', () => {
    const { svgCanvas, shape, told } = withShape(() => { /* adds nothing */ })
    let ended = 0
    svgCanvas.extensions.test!.noUndoStep = () => { ended++ }
    const { undoMgr } = svgCanvas
    undoMgr.beginUndoableChange('width', [shape])
    undoMgr.beginUndoableChange('height', [shape])
    undoMgr.finishUndoableChange()
    expect(ended).toBe(0)
    undoMgr.finishUndoableChange()
    expect([ended, told.length]).toEqual([1, 0])
    undoMgr.beginUndoableChange('width', [shape])
    shape.setAttribute('width', '7')
    expect(undoMgr.finishUndoableChange().isEmpty()).toBe(false)
    expect(ended).toBe(1)
  })

  for (const [name, answer, height] of [
    ['before it adds anything', () => { throw new Error('of the test') }, null],
    ['after it has added a change', (step, shape) => { setHeight(step, shape); throw new Error('of the test') }, '9']
  ] as [string, (step: BatchCommand, shape: Element) => void, string | null][]) {
    it.each(['a single command', 'a batch'])(`keeps the step of a tool, %s, when an extension throws ${name}`, (kind) => {
      const { svgCanvas, shape, told, widen, steps } = withShape(answer)
      const report = vi.spyOn(console, 'error').mockImplementation(() => { /* counted below */ })
      const batch = new BatchCommand()
      const size = () => [shape.getAttribute('width'), shape.getAttribute('height')]
      try {
        const cmd = widen()
        batch.addSubCommand(cmd)
        svgCanvas.addCommandToHistory(kind === 'a batch' ? batch : cmd)
        expect([steps().length, told.length]).toEqual([1, 1])
        expect(size()).toEqual(['7', height])
        svgCanvas.undoMgr.undo()
        expect(size()).toEqual(['5', null])
        svgCanvas.undoMgr.redo()
        expect(size()).toEqual(['7', height])
        expect(report.mock.calls.filter(([said]) => said instanceof Error).map(([said]) => (said as Error).message)).toEqual(['of the test'])
      } finally { report.mockRestore() }
    })
  }

  it('keeps what only a later letter takes along, when each letter is a single command', () => {
    let isAdding = false
    const { svgCanvas, shape, steps } = withShape((step, shape) => { if (isAdding) setHeight(step, shape) })
    const text = svgCanvas.addSVGElementsFromJson({ element: 'text', attr: {} })
    text.textContent = 'a'
    const type = (letters: string) => {
      const old = text.textContent
      text.textContent = letters
      svgCanvas.addCommandToHistory(new ChangeElementCommand(text, { '#text': old }))
    }
    const state = () => [text.textContent, shape.getAttribute('height')]
    type('ab')
    isAdding = true
    type('abc')
    expect([steps().length, ...state()]).toEqual([1, 'abc', '9'])
    svgCanvas.undoMgr.undo()
    expect(state()).toEqual(['a', null])
    svgCanvas.undoMgr.redo()
    expect(state()).toEqual(['abc', '9'])
  })
})

// The page address gives text.
describe('the number of undo steps that are kept', () => {
  it.each([
    [undefined, 100], [null, 100], [50, 50], ['50', 50], [0, 0], ['0', 0], [-1, 100], ['-1', 100], ['abc', 100], ['', 100],
    [1.5, 100], ['1.5', 100], [Infinity, 100], ['Infinity', 100], ['1e99', 110]
  ])('with maxUndoHistory %j is %i', (maxUndoHistory, steps) => {
    const { undoMgr } = createSvgCanvasFixture({ maxUndoHistory })
    for (let i = 0; i < 110; i++) {
      undoMgr.addCommandToHistory(new InsertElementCommand(document.createElementNS(NS.SVG, 'rect')))
    }
    expect(undoMgr.getUndoStackSize()).toBe(steps)
  })
})
