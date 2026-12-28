/**
 * Ends what is still open in the drawing.
 * @module open-actions
 * @license MIT
 */
import { error } from '../common/logger.js'
import { isValueTyped } from './blur-event.js'
import { leaveContext } from './draw.js'

import type { ISvgCanvas } from './svgcanvas-types.js'

/** Whether this is at work. What it ends calls much that could ask for it again. */
let isEnding = false

/** Ends one kind of open action after the other. Their order matters. */
const endAll = (canvas: ISvgCanvas): void => {
  // First the mouse: everything else goes by the mode, and a release sets it.
  canvas.letGo()
  // A turn by the grip is an open change too, so only now it is clear that a number is being typed. It is for
  // the shapes that are selected, and what comes next changes the selection.
  if (isValueTyped(canvas)) { canvas.clearSelection() }
  // The release can have made such a shape. When it is a path, its points open.
  canvas.finishNewElements()
  try {
    canvas.runExtensions({ action: 'beforeHistoryMove' })
  } catch (err) {
    // The person has asked for something else, and gets it all the same.
    error('An extension failed to end what it has open', err, 'open-actions')
  }
  if (canvas.getStarted() && !canvas.getDrawnPath()) {
    // A tool that goes on after the release, and did not end it now.
    canvas.setStarted(false)
    canvas.setMode('select')
  }
  canvas.pathActions.end()
  canvas.textActions.clear()
  // Last, as all the others are in the group. A step that was made takes the opening of the group with it.
  if (canvas.getCurrentGroup()) { leaveContext() }
}

/**
 * Ends everything that is still open: what is whole becomes an undo step, and what is not goes.
 * @returns Whether something was thrown away, and nothing became a step
 */
export const endOpenActions = (canvas: ISvgCanvas): boolean => {
  if (isEnding) { return false }
  const { undoMgr } = canvas
  const steps = new Set(undoMgr.undoStack)
  const count = (): number => canvas.getSvgContent().getElementsByTagName('*').length
  const before = count()
  isEnding = true
  try {
    endAll(canvas)
  } finally {
    isEnding = false
  }
  const newest = undoMgr.undoStack[undoMgr.undoStackPointer - 1]
  return count() < before && (!newest || steps.has(newest))
}
