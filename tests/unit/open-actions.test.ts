// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type SvgCanvas from '../../packages/svgcanvas/svgcanvas.js'
import { UndoManager, type Command } from '../../packages/svgcanvas/core/history.js'
import { NS } from '../../packages/svgcanvas/core/namespaces.js'
import { createSvgCanvasFixture } from './helpers/createSvgCanvasFixture.js'

// Undo and Redo first end what is still open. The mouse and the tools of the editor are in the browser spec
// undo-while-open; here are the history itself and the tools of extensions.

describe('the history asks for the end of what is open', () => {
  const commands = (mgr: UndoManager, count: number) => {
    for (let i = 0; i < count; i++) mgr.addCommandToHistory({ getText: () => `step ${i}`, elements: () => [], apply () {}, unapply () {} } as unknown as Command)
  }

  it('also before the first step, which can come from it', () => {
    const mgr: UndoManager = new UndoManager({
      handleHistoryEvent () {},
      beforeHistoryMove () { commands(mgr, 1) }
    })
    mgr.undo()
    expect([mgr.getUndoStackSize(), mgr.getRedoStackSize()]).toEqual([0, 1])
  })

  it('and an undo that has thrown something away moves nothing, but a redo goes on', () => {
    const mgr = new UndoManager({ handleHistoryEvent () {}, beforeHistoryMove: () => true })
    commands(mgr, 2)
    mgr.undoStackPointer = 1
    mgr.undo()
    expect(mgr.getUndoStackSize()).toBe(1)
    mgr.redo()
    expect(mgr.getUndoStackSize()).toBe(2)
  })

  it('but not for a redo without a step', () => {
    const beforeHistoryMove = vi.fn()
    const mgr = new UndoManager({ handleHistoryEvent () {}, beforeHistoryMove })
    commands(mgr, 1)
    mgr.redo()
    expect(beforeHistoryMove).not.toHaveBeenCalled()
  })
})

describe('a tool of an extension that goes on after the release', () => {
  let svgCanvas: SvgCanvas

  beforeEach(() => {
    svgCanvas = createSvgCanvasFixture()
    expect(svgCanvas.setSvgString(`<svg xmlns="${NS.SVG}" width="100" height="100"><g class="layer"><title>Layer 1</title><rect id="a" width="9" height="9"/></g></svg>`)).toBe(true)
    svgCanvas.undoMgr.resetUndoStack()
    for (const color of ['red', 'green']) svgCanvas.changeSelectedAttribute('fill', color, [svgCanvas.getElement('a')!])
    svgCanvas.undoMgr.undo()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    document.body.textContent = ''
  })

  const sizes = () => [svgCanvas.undoMgr.getUndoStackSize(), svgCanvas.undoMgr.getRedoStackSize()]
  const fill = () => svgCanvas.getElement('a')!.getAttribute('fill')
  const drawn = () => svgCanvas.getElement('drawn')

  /** Begins to draw with a tool that waits for another click. */
  async function begin (handlers: Record<string, () => void> = {}) {
    await svgCanvas.addExtension('stranger', () => ({
      mouseUp: () => svgCanvas.getMode() === 'stranger' ? { keep: true, element: null, started: true } : undefined,
      ...handlers
    }), { importLocale: undefined })
    svgCanvas.setMode('stranger')
    svgCanvas.addSVGElementsFromJson({ element: 'rect', attr: { id: 'drawn', width: 5, height: 5 } })
    svgCanvas.setStarted(true)
    expect(drawn()).not.toBeNull()
  }
  const keepIt = () => {
    svgCanvas.setStarted(false)
    svgCanvas.addCommandToHistory(new svgCanvas.history.InsertElementCommand(drawn()!))
  }
  const dropIt = () => {
    svgCanvas.setStarted(false)
    drawn()!.remove()
  }

  it('finishes with a step what is open, and Undo takes back that step', async () => {
    await begin({ beforeHistoryMove: keepIt })
    svgCanvas.undoMgr.undo()
    expect([drawn(), fill(), sizes(), svgCanvas.getMode()]).toEqual([null, 'red', [1, 1], 'stranger'])
  })

  it('finishes with a step what is open, and nothing is left to redo', async () => {
    await begin({ beforeHistoryMove: keepIt })
    svgCanvas.undoMgr.redo()
    expect(drawn()).not.toBeNull()
    expect([fill(), sizes()]).toEqual(['red', [2, 0]])
  })

  it('takes away what is open, and that is all that Undo does', async () => {
    await begin({ beforeHistoryMove: dropIt })
    svgCanvas.undoMgr.undo()
    expect([drawn(), fill(), sizes(), svgCanvas.getMode()]).toEqual([null, 'red', [1, 1], 'stranger'])
  })

  it('takes away what is open, and Redo goes on', async () => {
    await begin({ beforeHistoryMove: dropIt })
    svgCanvas.undoMgr.redo()
    expect([drawn(), fill(), sizes()]).toEqual([null, 'green', [2, 0]])
  })

  it('is left for the select tool when it says nothing, and Undo goes on', async () => {
    await begin()
    svgCanvas.undoMgr.undo()
    expect(drawn()).not.toBeNull()
    expect([fill(), sizes(), svgCanvas.getMode(), svgCanvas.getStarted()]).toEqual([null, [0, 2], 'select', false])
  })

  it('that fails does not keep Undo from its work', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    await begin({ beforeHistoryMove () { throw new Error('broken') } })
    svgCanvas.undoMgr.undo()
    expect([fill(), sizes(), svgCanvas.getMode()]).toEqual([null, [0, 2], 'select'])
    expect(logged.mock.calls.flat().join(' ')).toContain('An extension failed to end what it has open')
  })

  it('that asks for the same again while it ends is not asked twice', async () => {
    const asked = vi.fn(() => {
      if (!drawn()) return
      dropIt()
      svgCanvas.undoMgr.undo()
    })
    await begin({ beforeHistoryMove: asked })
    svgCanvas.undoMgr.undo()
    // Its own undo has taken back the step.
    expect([drawn(), fill(), sizes()]).toEqual([null, null, [0, 2]])
    expect(asked).toHaveBeenCalledOnce()
  })
})
