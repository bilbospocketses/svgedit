import { describe, it, expect, vi } from 'vitest'
import { LivePreviewSession } from '../../src/editor/panels/LivePreviewSession.js'

// LivePreviewSession is the shared orchestration behind audit #29 item #4's
// live-preview for numeric controls (opacity, stroke-width, font-size, ...). It
// mirrors TopPanel.attrChanger: open ONE beginUndoableChange on the first `input`
// (snapshotting the originals BEFORE any preview -> the undo-trap fix), apply each
// keystroke with preventUndo, then finish into a single command on `change`.

const makeUndoMgr = (cmdEmpty = false): any => ({
  beginUndoableChange: vi.fn(),
  finishUndoableChange: vi.fn(() => ({ isEmpty: () => cmdEmpty })),
  addCommandToHistory: vi.fn()
})

const ELEMS = ['elemA'] as unknown as Element[]

describe('LivePreviewSession', () => {
  it('opens one undoable change on the first input and applies with preventUndo', () => {
    const undoMgr = makeUndoMgr()
    const session = new LivePreviewSession(() => undoMgr)
    const apply = vi.fn()

    session.handle('input', 'opacity', ELEMS, apply)

    expect(undoMgr.beginUndoableChange).toHaveBeenCalledTimes(1)
    expect(undoMgr.beginUndoableChange).toHaveBeenCalledWith('opacity', ELEMS)
    expect(apply).toHaveBeenCalledTimes(1)
    expect(apply).toHaveBeenCalledWith(true)
  })

  it('does not re-open the undoable change on subsequent inputs (one snapshot per session)', () => {
    const undoMgr = makeUndoMgr()
    const session = new LivePreviewSession(() => undoMgr)
    const apply = vi.fn()

    session.handle('input', 'opacity', ELEMS, apply)
    session.handle('input', 'opacity', ELEMS, apply)

    expect(undoMgr.beginUndoableChange).toHaveBeenCalledTimes(1)
    expect(apply).toHaveBeenCalledTimes(2)
    expect(apply).toHaveBeenNthCalledWith(2, true)
  })

  it('commits on change after preview: final preventUndo apply, finish, one recorded command', () => {
    const undoMgr = makeUndoMgr()
    const session = new LivePreviewSession(() => undoMgr)
    const apply = vi.fn()

    session.handle('input', 'opacity', ELEMS, apply)
    session.handle('change', 'opacity', ELEMS, apply)

    expect(apply).toHaveBeenNthCalledWith(2, true) // final apply is still preventUndo
    expect(undoMgr.finishUndoableChange).toHaveBeenCalledTimes(1)
    expect(undoMgr.addCommandToHistory).toHaveBeenCalledTimes(1)
  })

  it('does not record an empty command on commit', () => {
    const undoMgr = makeUndoMgr(true) // finishUndoableChange -> empty
    const session = new LivePreviewSession(() => undoMgr)
    const apply = vi.fn()

    session.handle('input', 'opacity', ELEMS, apply)
    session.handle('change', 'opacity', ELEMS, apply)

    expect(undoMgr.finishUndoableChange).toHaveBeenCalledTimes(1)
    expect(undoMgr.addCommandToHistory).not.toHaveBeenCalled()
  })

  it('commits directly (undo-recording) when change fires with no prior preview', () => {
    const undoMgr = makeUndoMgr()
    const session = new LivePreviewSession(() => undoMgr)
    const apply = vi.fn()

    session.handle('change', 'opacity', ELEMS, apply)

    expect(apply).toHaveBeenCalledTimes(1)
    expect(apply).toHaveBeenCalledWith(false) // direct, undo-recording commit
    expect(undoMgr.beginUndoableChange).not.toHaveBeenCalled()
    expect(undoMgr.finishUndoableChange).not.toHaveBeenCalled()
  })

  it('reopens cleanly for a second edit session after a commit', () => {
    const undoMgr = makeUndoMgr()
    const session = new LivePreviewSession(() => undoMgr)
    const apply = vi.fn()

    session.handle('input', 'opacity', ELEMS, apply)
    session.handle('change', 'opacity', ELEMS, apply)
    session.handle('input', 'opacity', ELEMS, apply)

    expect(undoMgr.beginUndoableChange).toHaveBeenCalledTimes(2)
  })

  it('finishIfOpen() closes an open preview, recording one command (focusout)', () => {
    const undoMgr = makeUndoMgr()
    const session = new LivePreviewSession(() => undoMgr)
    const apply = vi.fn()

    session.handle('input', 'opacity', ELEMS, apply)
    session.finishIfOpen()

    expect(undoMgr.finishUndoableChange).toHaveBeenCalledTimes(1)
    expect(undoMgr.addCommandToHistory).toHaveBeenCalledTimes(1)
  })

  it('finishIfOpen() is a no-op when no preview is open', () => {
    const undoMgr = makeUndoMgr()
    const session = new LivePreviewSession(() => undoMgr)

    session.finishIfOpen()

    expect(undoMgr.finishUndoableChange).not.toHaveBeenCalled()
    expect(undoMgr.addCommandToHistory).not.toHaveBeenCalled()
  })

  it('finishIfOpen() does not double-commit after a change already committed', () => {
    const undoMgr = makeUndoMgr()
    const session = new LivePreviewSession(() => undoMgr)
    const apply = vi.fn()

    session.handle('input', 'opacity', ELEMS, apply)
    session.handle('change', 'opacity', ELEMS, apply)
    session.finishIfOpen() // focusout fired after the change already committed

    expect(undoMgr.finishUndoableChange).toHaveBeenCalledTimes(1) // not twice
  })

  describe('when other elements are selected before the field is left', () => {
    const OTHERS = ['elemB'] as unknown as Element[]

    it('leave() closes the preview with the value it has, once', () => {
      const undoMgr = makeUndoMgr()
      const session = new LivePreviewSession(() => undoMgr)
      const apply = vi.fn()

      session.handle('input', 'opacity', ELEMS, apply)
      session.leave([...ELEMS])
      expect(undoMgr.finishUndoableChange).not.toHaveBeenCalled()
      session.leave(OTHERS)
      session.leave(OTHERS)
      expect(undoMgr.addCommandToHistory).toHaveBeenCalledTimes(1)
      expect(apply).toHaveBeenCalledTimes(1)
    })

    it.each([['others', OTHERS], ['none', []]])('the late change is for nobody (%s)', (_name, elems) => {
      for (const isTold of [false, true]) {
        const undoMgr = makeUndoMgr()
        const session = new LivePreviewSession(() => undoMgr)
        const apply = vi.fn()

        session.handle('input', 'opacity', ELEMS, apply)
        if (isTold) { session.leave(elems) }
        session.handle('change', 'opacity', elems, apply)
        session.finishIfOpen()
        expect(apply).toHaveBeenCalledTimes(1)
        expect(undoMgr.addCommandToHistory).toHaveBeenCalledTimes(1)

        // A later change of the same field counts again.
        session.handle('change', 'opacity', elems, apply)
        expect(apply).toHaveBeenLastCalledWith(false)
      }
    })

    it('Enter tells the late change twice, and neither counts', () => {
      const undoMgr = makeUndoMgr()
      const session = new LivePreviewSession(() => undoMgr)
      const apply = vi.fn()

      session.handle('input', 'opacity', ELEMS, apply)
      session.leave(OTHERS)
      session.handle('change', 'opacity', OTHERS, apply)
      session.handle('change', 'opacity', OTHERS, apply)
      expect(apply).toHaveBeenCalledTimes(1)
    })

    it('the next letter opens a change for the others', () => {
      const undoMgr = makeUndoMgr()
      const session = new LivePreviewSession(() => undoMgr)
      const apply = vi.fn()

      session.handle('input', 'opacity', ELEMS, apply)
      session.handle('input', 'opacity', OTHERS, apply)
      expect(undoMgr.beginUndoableChange).toHaveBeenLastCalledWith('opacity', OTHERS)
      expect(undoMgr.finishUndoableChange).toHaveBeenCalledTimes(1)
      session.handle('change', 'opacity', OTHERS, apply)
      expect(undoMgr.addCommandToHistory).toHaveBeenCalledTimes(2)
    })

    it('the canvas may empty its own list of the selected elements', () => {
      const undoMgr = makeUndoMgr()
      const session = new LivePreviewSession(() => undoMgr)
      const selected = [...ELEMS]

      const apply = vi.fn()
      session.handle('input', 'opacity', selected, apply)
      selected.length = 0
      session.handle('change', 'opacity', selected, apply)
      expect(apply).toHaveBeenCalledTimes(1)
      expect(undoMgr.addCommandToHistory).toHaveBeenCalledTimes(1)
    })
  })

  it('leave() without elements closes the preview for any, and the late change is for nobody', () => {
    const undoMgr = makeUndoMgr()
    const session = new LivePreviewSession(() => undoMgr)
    const apply = vi.fn()

    session.leave()
    expect(undoMgr.finishUndoableChange).not.toHaveBeenCalled()
    session.handle('input', 'opacity', ELEMS, apply)
    session.leave()
    expect(undoMgr.addCommandToHistory).toHaveBeenCalledTimes(1)
    session.handle('change', 'opacity', ELEMS, apply)
    session.finishIfOpen()
    expect(apply).toHaveBeenCalledTimes(1)
    expect(undoMgr.addCommandToHistory).toHaveBeenCalledTimes(1)

    // What is typed next begins from what the elements have now.
    session.handle('input', 'opacity', ELEMS, apply)
    expect(undoMgr.beginUndoableChange).toHaveBeenCalledTimes(2)
  })

  describe('when applying the value itself changes the selection', () => {
    const OTHERS = ['elemB'] as unknown as Element[]

    it.each(['input', 'change'])('the preview stays one step (%s)', (last) => {
      const undoMgr = makeUndoMgr()
      const session = new LivePreviewSession(() => undoMgr)
      const apply = vi.fn(() => { session.leave([]); session.leave() })

      session.handle('input', 'font-size', ELEMS, apply)
      session.handle(last, 'font-size', ELEMS, apply)
      session.finishIfOpen()
      expect(undoMgr.beginUndoableChange).toHaveBeenCalledTimes(1)
      expect(undoMgr.finishUndoableChange).toHaveBeenCalledTimes(1)
      expect(undoMgr.addCommandToHistory).toHaveBeenCalledTimes(1)
    })

    it('elements that are selected afterwards do not get the value', () => {
      const undoMgr = makeUndoMgr()
      const session = new LivePreviewSession(() => undoMgr)
      const apply = vi.fn(() => { session.leave(OTHERS) })

      session.handle('input', 'font-size', ELEMS, apply)
      session.handle('change', 'font-size', OTHERS, apply)
      expect(apply).toHaveBeenCalledTimes(1)
      expect(undoMgr.addCommandToHistory).toHaveBeenCalledTimes(1)
    })

    it('a value that cannot be applied does not keep the preview open', () => {
      const undoMgr = makeUndoMgr()
      const session = new LivePreviewSession(() => undoMgr)

      expect(() => { session.handle('input', 'font-size', ELEMS, () => { throw new Error('no') }) }).toThrow('no')
      session.leave(OTHERS)
      expect(undoMgr.finishUndoableChange).toHaveBeenCalledTimes(1)
    })
  })

  it('opens and closes in its own way when it has one', () => {
    const undoMgr = makeUndoMgr()
    const own = { begin: vi.fn(), finish: vi.fn() }
    const session = new LivePreviewSession(() => undoMgr, own)

    session.handle('input', 'filter', ELEMS, vi.fn())
    session.handle('input', 'filter', ELEMS, vi.fn())
    session.handle('change', 'filter', ELEMS, vi.fn())
    expect(own.begin).toHaveBeenCalledTimes(1)
    expect(own.finish).toHaveBeenCalledTimes(1)
    expect(undoMgr.beginUndoableChange).not.toHaveBeenCalled()
    expect(undoMgr.finishUndoableChange).not.toHaveBeenCalled()
  })
})
