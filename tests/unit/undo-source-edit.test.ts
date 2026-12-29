// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import type SvgCanvas from '../../packages/svgcanvas/svgcanvas.js'
import { NS } from '../../packages/svgcanvas/core/namespaces.js'
import { createSvgCanvasFixture } from './helpers/createSvgCanvasFixture.js'

// Changing the source puts another root in the canvas. Undo and redo bring back a root, so all
// the canvas keeps about a drawing has to come with it.
describe('undo and redo of a source edit', () => {
  let svgCanvas: SvgCanvas

  beforeEach(() => { svgCanvas = createSvgCanvasFixture() })

  const source = (shapes: string, size = 100, defs = '', layers = ['Layer 1']): string =>
    `<svg xmlns="${NS.SVG}" width="${size}" height="${size}"><defs>${defs}</defs>` +
    layers.map((name, i) => `<g class="layer"><title>${name}</title>${i ? '' : shapes}</g>`).join('') + '</svg>'
  const rect = (id: string, attrs = ''): string => `<rect id="${id}" width="9" height="9" ${attrs}/>`
  const open = (text: string): void => { expect(svgCanvas.setSvgString(text)).toBe(true) }
  const undo = (): void => { svgCanvas.undoMgr.undo() }
  const redo = (): void => { svgCanvas.undoMgr.redo() }
  /** The shapes on screen, and the ones a save writes. */
  const shapes = (): [string[], string[]] => {
    const read = (root: ParentNode): string[] => [...root.querySelectorAll('rect, path')].map((shape) => shape.id)
    const shown = svgCanvas.getSvgRoot().querySelectorAll('#svgcontent')
    expect(shown).toHaveLength(1)
    expect(shown[0]).toBe(svgCanvas.getSvgContent())
    expect(svgCanvas.getCurrentDrawing().getSvgElem()).toBe(svgCanvas.getSvgContent())
    return [read(shown[0]!), read(new DOMParser().parseFromString(svgCanvas.getSvgString(), 'image/svg+xml'))]
  }
  const draw = (): Element => {
    const layer = svgCanvas.getCurrentDrawing().getCurrentLayer()!
    const shape = svgCanvas.addSVGElementsFromJson({ element: 'rect', attr: { id: svgCanvas.getNextId(), width: 5, height: 5 } })
    expect(shape.parentNode).toBe(layer)
    svgCanvas.addCommandToHistory(new svgCanvas.history.InsertElementCommand(shape))
    return shape
  }

  it('a save writes what is on screen, after each undo and redo of two edits', () => {
    for (const id of ['a', 'b', 'c']) open(source(rect(id)))
    for (const [step, id] of [[undo, 'b'], [undo, 'a'], [redo, 'b'], [redo, 'c'], [undo, 'b']] as const) {
      step()
      expect(shapes()).toEqual([[id], [id]])
    }
  })

  it('keeps one undo step for one edit', () => {
    open(source(rect('a')))
    const steps = svgCanvas.undoMgr.getUndoStackSize()
    open(source(rect('b')))
    expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(steps + 1)
    expect(svgCanvas.undoMgr.getNextUndoCommandText()).toBe('Change Source')
  })

  it('a shape drawn after the undo is in the drawing on screen, is saved, and can be undone', () => {
    open(source(rect('svg_1')))
    open(source(rect('b')))
    undo()
    const drawn = draw()
    expect(drawn.id).toBe('svg_2')
    expect(shapes()).toEqual([['svg_1', 'svg_2'], ['svg_1', 'svg_2']])
    undo()
    expect(shapes()).toEqual([['svg_1'], ['svg_1']])
    redo()
    expect(shapes()).toEqual([['svg_1', 'svg_2'], ['svg_1', 'svg_2']])
  })

  it('gives out ids from where the drawing was', () => {
    open(source(''))
    expect([draw().id, draw().id]).toEqual(['svg_1', 'svg_2'])
    const [, last] = [...svgCanvas.getSvgContent().querySelectorAll('rect')]
    last!.remove()
    open(source(''))
    expect(svgCanvas.getNextId()).toBe('svg_1')
    undo()
    expect(svgCanvas.getNextId()).toBe('svg_3')
    redo()
    expect(svgCanvas.getNextId()).toBe('svg_2')
  })

  it('brings back the layers and the current one', () => {
    open(source(rect('a'), 100, '', ['One', 'Two', 'Three']))
    svgCanvas.setCurrentLayer('Two')
    open(source(rect('b'), 100, '', ['Other']))
    const drawing = (): unknown[] => {
      const current = svgCanvas.getCurrentDrawing()
      return [current.getNumLayers(), current.getCurrentLayerName(), current.getCurrentLayer()!.parentNode === svgCanvas.getSvgContent()]
    }
    undo()
    expect(drawing()).toEqual([3, 'Two', true])
    redo()
    expect(drawing()).toEqual([1, 'Other', true])
  })

  it('undoing a layer after undoing the edit still updates the layers', () => {
    open(source(rect('a')))
    svgCanvas.createLayer('Second')
    open(source(rect('b')))
    undo()
    expect(svgCanvas.getCurrentDrawing().getNumLayers()).toBe(2)
    undo()
    expect(svgCanvas.getCurrentDrawing().getNumLayers()).toBe(1)
  })

  it('brings back the canvas size, also at another zoom', () => {
    open(source(rect('a'), 100))
    svgCanvas.setResolution(120, 130)
    open(source(rect('b'), 200))
    const size = (): number[] => {
      const { w, h } = svgCanvas.getResolution()
      return [svgCanvas.contentW, svgCanvas.contentH, w, h]
    }
    undo()
    expect(size()).toEqual([120, 130, 120, 130])
    svgCanvas.setCurrentZoom(2)
    redo()
    expect(size()).toEqual([200, 200, 200, 200])
    undo()
    expect(size()).toEqual([120, 130, 120, 130])
  })

  const GRADIENT = '<linearGradient id="g"><stop offset="0" stop-color="#00aa00"/></linearGradient>'
  const gradients = (): number => svgCanvas.getSvgContent().querySelectorAll('linearGradient').length

  it('a gradient that a further undo restores lands in the drawing on screen', () => {
    open(source(rect('a', 'fill="url(#g)"'), 100, GRADIENT))
    svgCanvas.selectOnly([svgCanvas.getElement('a')!])
    svgCanvas.deleteSelectedElements()
    svgCanvas.getSvgString()
    expect(gradients()).toBe(0)
    open(source(rect('b')))
    undo()
    undo()
    expect(shapes()).toEqual([['a'], ['a']])
    expect(gradients()).toBe(1)
    expect(svgCanvas.getRefElem('url(#g)')?.tagName).toBe('linearGradient')
  })

  it('a paste restores a dropped gradient in the edited drawing and leaves the other drawing its own', () => {
    sessionStorage.clear()
    open(source(rect('a', 'fill="url(#g)"'), 100, GRADIENT))
    svgCanvas.selectOnly([svgCanvas.getElement('a')!])
    svgCanvas.cutSelectedElements()
    svgCanvas.getSvgString()
    open(source(rect('b')))
    svgCanvas.pasteElements('in_place')
    expect(gradients()).toBe(1)
    undo()
    undo()
    expect(gradients()).toBe(0)
    undo()
    expect(shapes()[0]).toEqual(['a'])
    expect(gradients()).toBe(1)
    for (let i = 0; i < 3; i++) redo()
    expect(shapes()[0]).toHaveLength(2)
    expect(gradients()).toBe(1)
  })

  it.each(['g', '__proto__'])('a def named %s that a save drops comes back with its shape, in the edited drawing and in the first', (id) => {
    const named = (): number => [...svgCanvas.getSvgContent().querySelectorAll('linearGradient')].filter((grad) => grad.id === id).length
    const dropIt = (shape: string): void => {
      open(source(rect(shape, `fill="url(#${id})"`), 100, `<linearGradient id="${id}"/>`))
      svgCanvas.selectOnly([svgCanvas.getElement(shape)!])
      svgCanvas.deleteSelectedElements()
      svgCanvas.getSvgString()
      expect(named()).toBe(0)
    }
    dropIt('a')
    dropIt('b')
    undo()
    expect([shapes()[0], named()]).toEqual([['b'], 1])
    undo()
    expect([shapes()[0], named()]).toEqual([[], 0])
    undo()
    expect([shapes()[0], named()]).toEqual([['a'], 1])
  })

  it('each drawing knows the ids of its own dropped defs, and of those inside them', () => {
    const drop = (shape: string, id: string): void => {
      open(source('<use id="' + shape + '" href="#' + id + '"/>', 100, `<symbol id="${id}"><path id="${id}_part" d="M0,0L9,9"/></symbol>`))
      svgCanvas.getElement(shape)!.remove()
      svgCanvas.getSvgString()
    }
    const known = (): string[][] => [
      Object.values(svgCanvas.removedElements).flatMap((def) => [def, ...def.querySelectorAll('[id]')].map((elem) => elem.id)).sort(),
      [...svgCanvas.removedIds].sort()
    ]
    drop('a', 'one')
    const first = ['one', 'one_part']
    expect(known()).toEqual([first, first])
    drop('b', 'two')
    const second = [...first, 'two', 'two_part']
    expect(known()).toEqual([second, second])
    undo()
    expect(known()).toEqual([first, first])
    redo()
    expect(known()).toEqual([second, second])
  })

  it('selects nothing, leaves group editing, and says which drawing changed', () => {
    open(source(`<g id="grp">${rect('a')}</g>${rect('c')}`))
    open(source(`<g id="grp2">${rect('b')}</g>${rect('d')}`))
    svgCanvas.setContext(svgCanvas.getElement('grp2'))
    svgCanvas.selectOnly([svgCanvas.getElement('b')!])
    const changed: Element[][] = []
    svgCanvas.bind('changed', (_window: Window, elems: Element[]) => { changed.push(elems) })
    undo()
    expect(svgCanvas.getSelectedElements().filter(Boolean)).toEqual([])
    expect(svgCanvas.getCurrentGroup()).toBeNull()
    expect(changed).toEqual([[svgCanvas.getSvgContent()]])
    redo()
    expect(svgCanvas.getElement('d')!.getAttribute('opacity')).toBeNull()
    expect(changed[1]).toEqual([svgCanvas.getSvgContent()])
  })

  it('a path that is being drawn goes with its own drawing, and each drawing keeps its shapes', () => {
    open(source(''))
    for (let i = 0; i < 3; i++) draw()
    open(source(rect('b')))
    svgCanvas.setMode('path')
    const press = Object.defineProperty(new MouseEvent('mousedown'), 'target', { value: svgCanvas.getSvgRoot() })
    for (const [x, y] of [[20, 20], [60, 20], [60, 60]] as const) svgCanvas.pathActions.mouseDown(press, svgCanvas.getSvgRoot(), x, y)
    // Not by shapes(): a save ends the path.
    expect(svgCanvas.getDrawnPath()?.id).toBe('svg_1')
    expect(document.getElementById('path_stretch_line')).not.toBeNull()
    const d = svgCanvas.getDrawnPath()!.getAttribute('d')

    // The path is finished as a step of its own, and the source edit is the step before it.
    const [first, second, whole] = [['svg_1', 'svg_2', 'svg_3'], ['b'], ['b', 'svg_1']]
    for (const [step, ids] of [[undo, second], [undo, first], [redo, second], [redo, whole], [undo, second], [undo, first]] as const) {
      step()
      expect.soft(shapes()).toEqual([ids, ids])
      expect(document.getElementById('path_stretch_line')).toBeNull()
      if (ids === whole) expect(svgCanvas.getElement('svg_1')!.getAttribute('d')).toBe(d)
    }
  })

  it('a turned path whose points are open stays as it is, and so does the step to redo', () => {
    open(source(rect('a')))
    open(source('<path id="turned" d="M10,20 L60,20 L60,50 Z" transform="rotate(20 35 35)"/>'))
    const look = (): string => svgCanvas.getElement('turned')!.outerHTML
    const before = look()
    svgCanvas.pathActions.toEditMode(svgCanvas.getElement('turned')!)
    expect(svgCanvas.getMode()).toBe('pathedit')
    for (const [step, id, redos] of [[undo, 'a', 1], [redo, 'turned', 0], [undo, 'a', 1]] as const) {
      step()
      expect(shapes()).toEqual([[id], [id]])
      expect(svgCanvas.undoMgr.getRedoStackSize()).toBe(redos)
      if (id === 'turned') expect(look()).toBe(before)
    }
    expect(svgCanvas.getMode()).toBe('select')
  })

  it('an import after the undo adds its artwork to the drawing on screen', () => {
    const file = source(rect('i'))
    open(source(rect('a')))
    open(source(rect('b')))
    svgCanvas.importSvgString(file)
    undo()
    undo()
    svgCanvas.importSvgString(file)
    const use = svgCanvas.getSvgContent().querySelector('use')!
    expect(svgCanvas.getSvgContent().contains(svgCanvas.getElement(use.getAttribute('href')!.slice(1)))).toBe(true)
  })

  it('a new drawing starts clean after undoing an edit', () => {
    open(source(rect('a'), 200))
    open(source(rect('b')))
    undo()
    svgCanvas.clear()
    draw()
    expect(shapes()).toEqual([['svg_1'], ['svg_1']])
    expect(svgCanvas.undoMgr.getRedoStackSize()).toBe(0)
  })
})
