import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NS } from '../../packages/svgcanvas/core/namespaces.js'
import { createSvgCanvasFixture } from './helpers/createSvgCanvasFixture'

/** The one place that tells the editor of a change: the history. */
describe('historychanged', () => {
  let svgCanvas: ReturnType<typeof createSvgCanvasFixture>
  let rect: Element
  const heard = vi.fn()

  beforeEach(() => {
    svgCanvas = createSvgCanvasFixture()
    rect = document.createElementNS(NS.SVG, 'rect')
    svgCanvas.getCurrentDrawing().getCurrentLayer()!.append(rect)
    svgCanvas.bind('historychanged', () => heard(svgCanvas.undoMgr.getUndoStackSize(), svgCanvas.undoMgr.getRedoStackSize()))
    heard.mockClear()
  })

  it('comes once for a new step, an undo and a redo, when the history is up to date', () => {
    svgCanvas.changeSelectedAttribute('width', 5, [rect])
    expect(heard.mock.calls).toEqual([[1, 0]])
    svgCanvas.undoMgr.undo()
    expect(heard.mock.calls.slice(1)).toEqual([[0, 1]])
    svgCanvas.undoMgr.redo()
    expect(heard.mock.calls.slice(2)).toEqual([[1, 0]])
  })

  it('comes for every letter that is typed, also when no step is added or the last one goes', () => {
    const text = document.createElementNS(NS.SVG, 'text')
    text.textContent = 'a'
    rect.after(text)
    svgCanvas.selectOnly([text])
    for (const value of ['ab', 'abc', 'a']) { svgCanvas.setTextContent(value) }
    expect(heard.mock.calls).toEqual([[1, 0], [1, 0], [0, 0]])
  })

  it('does not come when there is nothing to undo, to redo or to change', () => {
    svgCanvas.undoMgr.undo()
    svgCanvas.undoMgr.redo()
    svgCanvas.changeSelectedAttribute('width', '', [rect])
    svgCanvas.selectOnly([rect])
    svgCanvas.setZoom(2)
    expect(heard).not.toHaveBeenCalled()
  })

  it('comes for the layer actions, which send no changed event', () => {
    const changed = vi.fn()
    svgCanvas.createLayer('Second')
    svgCanvas.bind('changed', changed)
    heard.mockClear()
    svgCanvas.setLayerVisibility('Second', false)
    svgCanvas.setCurrentLayerPosition(0)
    svgCanvas.selectOnly([rect])
    svgCanvas.moveSelectedToLayer('Second')
    expect(heard).toHaveBeenCalledTimes(3)
    expect(changed).not.toHaveBeenCalled()
  })
})
