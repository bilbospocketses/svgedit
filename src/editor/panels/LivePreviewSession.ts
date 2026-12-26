import type { ISvgCanvas } from '@svgedit/svgcanvas'

/**
 * Shared live-preview orchestration for numeric toolbar controls (audit #29 item #4).
 *
 * Open ONE undoable change on the first `input`
 * event -- snapshotting the original values BEFORE any preview, which is the fix
 * for the undo-trap (a naive NoUndo preview mutates the element, so a later commit
 * would read the previewed value as the "old" value and undo would only revert to
 * the last preview) -- apply each keystroke with `preventUndo`, then close it into
 * a single command on `change`. A `change` with no prior preview (e.g. a
 * programmatic set) commits directly with undo recording. `finishIfOpen()` is the
 * focusout safety net (tab/click away without a final `change`).
 *
 * The value belongs to the elements that were selected when the change was opened. A click on the
 * canvas selects others first, or drags the same ones, and only then the field gets its last events:
 * `leave()` closes the change before that, and what the field still tells is for nobody, until something
 * is typed again or the field is left. Enter, for one, tells twice.
 *
 * One instance per control so concurrent edits of different controls never share
 * an open snapshot.
 */

type UndoMgr = ISvgCanvas['undoMgr']

export class LivePreviewSession {
  /** What the open change was opened for. */
  private elems: (Element | null)[] | null = null
  /** Whether the change was closed under the field, which has not heard of it. */
  private isLeft = false
  private isApplying = false
  private readonly getUndoMgr: () => UndoMgr
  private readonly own: { begin?: () => void, finish?: () => void }

  /** @param own - opens and closes the change in another way than one attribute in the undo manager */
  constructor (getUndoMgr: () => UndoMgr, own: { begin?: () => void, finish?: () => void } = {}) {
    this.getUndoMgr = getUndoMgr
    this.own = own
  }

  /**
   * Route an `input`/`change` event for one numeric control.
   * @param eventType - the DOM event type (`input` for live preview, `change` to commit)
   * @param attr - the attribute `beginUndoableChange` should snapshot
   * @param elems - the elements being edited
   * @param apply - applies the current value; receives `preventUndo` (true while
   *   previewing and on the final previewed commit; false for a direct no-preview commit)
   */
  handle (
    eventType: string,
    attr: string,
    elems: (Element | null)[],
    apply: (preventUndo: boolean) => void
  ): void {
    this.leave(elems)
    if (eventType === 'input') {
      this.isLeft = false
      if (!this.elems) {
        this.elems = [...elems]
        if (this.own.begin) { this.own.begin() } else { this.getUndoMgr().beginUndoableChange(attr, elems) }
      }
      this.preview(apply)
    } else if (this.elems) {
      // Commit the previewed edit: apply the final value (still no per-keystroke
      // command), then close the change opened at the first keystroke -> one undo
      // entry spanning original -> final.
      this.preview(apply)
      this.commit()
    } else if (!this.isLeft) {
      // No preview ran (programmatic change, or a commit with no prior input) --
      // commit directly with undo recording.
      apply(false)
    }
  }

  /** Close an open preview session without applying a new value (focusout safety net). */
  finishIfOpen (): void {
    this.isLeft = false
    if (this.elems) { this.commit() }
  }

  /**
   * Close an open preview session with the value it has.
   * @param elems - the elements that are selected now. If it was opened for these, it stays open.
   */
  leave (elems?: (Element | null)[]): void {
    const { elems: own } = this
    if (!own || this.isApplying) { return }
    if (elems && own.length === elems.length && own.every(elem => elems.includes(elem))) { return }
    this.commit()
    this.isLeft = true
  }

  /** The value itself can take the selection away for a moment: a text that is being edited is selected anew. */
  private preview (apply: (preventUndo: boolean) => void): void {
    this.isApplying = true
    try { apply(true) } finally { this.isApplying = false }
  }

  private commit (): void {
    this.elems = null
    if (this.own.finish) {
      this.own.finish()
      return
    }
    const undoMgr = this.getUndoMgr()
    const cmd = undoMgr.finishUndoableChange()
    if (!cmd.isEmpty()) { undoMgr.addCommandToHistory(cmd) }
  }
}
