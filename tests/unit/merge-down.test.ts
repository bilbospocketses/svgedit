// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NS } from '../../packages/svgcanvas/core/namespaces.js'
import { createSvgCanvasFixture } from './helpers/createSvgCanvasFixture.js'

// A layer is merged only into the layer below it, whatever else stands between the layers in the file.

const TITLE = '<title>My drawing</title>'
const DEFS = '<defs><linearGradient id="gr"><stop offset="0" stop-color="red"/></linearGradient></defs>'
const layer = (name: string, id: string): string =>
  `<g class="layer"><title>${name}</title><rect id="${id}" width="20" height="20" fill="url(#gr)"/></g>`

describe('merging layers', () => {
  let svgCanvas: ReturnType<typeof createSvgCanvasFixture>

  beforeEach(() => { svgCanvas = createSvgCanvasFixture() })

  const load = (body: string): void => {
    expect(svgCanvas.setSvgString(`<svg xmlns="${NS.SVG}" width="640" height="480">${body}</svg>`)).toBe(true)
    svgCanvas.undoMgr.resetUndoStack()
  }
  const text = (): string => svgCanvas.getSvgString()
  /** The shapes of each layer, from the lowest to the highest. */
  const shapes = (): string[][] => svgCanvas.getCurrentDrawing().all_layers.map(layer =>
    [...layer.getGroup().children].filter(({ tagName }) => tagName === 'rect').map(({ id }) => id))
  const steps = (): [number, number] => [svgCanvas.undoMgr.getUndoStackSize(), svgCanvas.undoMgr.getRedoStackSize()]

  const LOWEST: [string, string, string][] = [
    ['definitions stand before it', DEFS + layer('One', 'r1') + layer('Two', 'r2'), 'One'],
    ['a title of the document stands before it', TITLE + DEFS + layer('One', 'r1') + layer('Two', 'r2'), 'One'],
    ['it is the only layer', DEFS + layer('One', 'r1'), 'One'],
    ['it is the only layer and a title stands before it', TITLE + layer('One', 'r1'), 'One']
  ]

  /** Leaves one step to undo and one to redo, with the lowest layer current and one shape selected. */
  const prepare = (body: string, name: string): string => {
    load(body)
    svgCanvas.setCurrentLayer(name)
    const rect = svgCanvas.getElement('r1')!
    svgCanvas.changeSelectedAttribute('width', 30, [rect])
    svgCanvas.changeSelectedAttribute('width', 40, [rect])
    svgCanvas.undoMgr.undo()
    svgCanvas.selectOnly([rect])
    expect(steps()).toEqual([1, 1])
    return text()
  }

  it.each(LOWEST)('the lowest layer is not merged down: %s', (_name, body, name) => {
    const before = prepare(body, name)
    const changed = vi.fn()
    svgCanvas.bind('changed', changed)
    svgCanvas.mergeLayer()
    expect(text()).toBe(before)
    expect(steps()).toEqual([1, 1])
    expect(svgCanvas.getSelectedElements().map(elem => elem?.id)).toEqual(['r1'])
    expect(changed).not.toHaveBeenCalled()
    const next = svgCanvas.addSVGElementsFromJson({ element: 'rect', attr: { id: svgCanvas.getNextId(), width: 5, height: 5 } })
    expect(svgCanvas.getSvgContent().contains(next)).toBe(true)
  })

  const BETWEEN = layer('One', 'r1') + DEFS + layer('Two', 'r2') + TITLE + layer('Three', 'r3')

  it('a layer goes into the layer below it, past what stands between them, and back', () => {
    load(BETWEEN)
    const before = text()
    svgCanvas.setCurrentLayer('Two')
    svgCanvas.mergeLayer()
    expect(shapes()).toEqual([['r1', 'r2'], ['r3']])
    expect(svgCanvas.getCurrentDrawing().getCurrentLayerName()).toBe('One')
    const merged = text()
    svgCanvas.undoMgr.undo()
    expect(text()).toBe(before)
    expect(shapes()).toEqual([['r1'], ['r2'], ['r3']])
    svgCanvas.undoMgr.redo()
    expect(text()).toBe(merged)
  })

  it('merging all layers puts every shape into the lowest one, and back', () => {
    load(DEFS + BETWEEN.replace(DEFS, '<desc>Between</desc>'))
    const before = text()
    svgCanvas.mergeAllLayers()
    expect(shapes()).toEqual([['r1', 'r2', 'r3']])
    const merged = text()
    svgCanvas.undoMgr.undo()
    expect(text()).toBe(before)
    svgCanvas.undoMgr.redo()
    expect(text()).toBe(merged)
  })

  it('merging all layers of a drawing with one layer adds no step', () => {
    load(DEFS + layer('One', 'r1'))
    const before = text()
    svgCanvas.mergeAllLayers()
    expect(text()).toBe(before)
    expect(steps()).toEqual([0, 0])
  })
})
