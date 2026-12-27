/* eslint-disable @typescript-eslint/no-non-null-assertion, @typescript-eslint/no-unsafe-assignment -- DOM traversal uses non-null assertions; ISvgCanvas any-typed API */
/**
 * Tools for undo.
 * @module undo
 * @license MIT
 */
import * as draw from './draw.js'
import * as hstry from './history.js'
import { UndoManager, HistoryEventTypes, followMiddle } from './history.js'
import {
  setHref, getStrokedBBoxDefaultVisible
} from './utilities.js'
import {
  isGecko
} from '../common/browser.js'
import { error } from '../common/logger.js'
import { readUrlIds } from './used-ids.js'
import { isValueTyped } from './blur-event.js'
import { moveElement } from './selected-elem.js'

import type { ISvgCanvas } from './svgcanvas-types.js'

let svgCanvas = null as unknown as ISvgCanvas

/** Initialize the undo module with the canvas context and creates the undo manager. */
export const init = (canvas: ISvgCanvas): void => {
  svgCanvas = canvas
   
  svgCanvas.undoMgr = getUndoManager()
}

/**
 * Re-reads the layers after undo or redo changed them. identifyLayers() makes the top layer
 * current; the layer that was current before stays so, unless it left the drawing.
 */
const refreshLayers = (): void => {
  const drawing = svgCanvas.getCurrentDrawing()
  const group = drawing.getCurrentLayer()
  draw.identifyLayers()
  // By group, not by name: undoing a rename changes the name, and two layers may share one.
  const layer = drawing.all_layers.find(layer => layer.getGroup() === group)
  if (!layer) return
  drawing.current_layer?.deactivate()
  drawing.current_layer = layer
  layer.activate()
}

/** Create and return an UndoManager wired to the current canvas, using configured maxUndoHistory. */
export const getUndoManager = (): InstanceType<typeof UndoManager> => {
  const maxHistory: number = svgCanvas?.configObj?.curConfig?.maxUndoHistory ?? 100
  return new UndoManager({
    beforeUndoStep (cmd: hstry.Command, step: hstry.BatchCommand): void {
      try {
        // The canvas makes its undo manager before it can run extensions.
        svgCanvas.runExtensions?.({ action: 'beforeUndoStep', vars: { cmd, step } })
      } catch (err) {
        // The tool has made its change, so its step is stored all the same.
        error('An extension failed before an undo step was stored', err, 'undo')
      }
    },
    noUndoStep (): void { svgCanvas.runExtensions?.({ action: 'noUndoStep' }) },
    takeOpening: draw.takeOpening,
    returnOpening: draw.returnOpening,
    beforeHistoryMove (): void {
      // The step clears the selection, and that makes a step of what is being typed into a field. Do it now:
      // in the middle of an undo the new step would push out the one that is undone.
      if (isValueTyped(svgCanvas)) { svgCanvas.clearSelection() }
      if (!svgCanvas.getCurrentGroup?.()) { return }
      // The step can take the group away that is being edited, and what is drawn later would go with it.
      // First the pen: the path being drawn is in that group.
      svgCanvas.pathActions.clear(true)
      draw.leaveContext()
    },
    handleHistoryChange (): void {
      // The step can have taken the open group out of the drawing, and what is drawn next would go with it.
      const group = svgCanvas.getCurrentGroup?.()
      if (group && !svgCanvas.getSvgContent().contains(group)) { draw.leaveContext() }
      svgCanvas.call('historychanged')
    },
    /**
     * @param eventType One of the HistoryEvent types
     * @param cmd Fulfills the HistoryCommand interface
     */
    handleHistoryEvent (eventType: string, cmd: hstry.Command): void {
      const EventTypes = HistoryEventTypes
      // TODO: handle setBlurOffsets.
      if (eventType === EventTypes.BEFORE_UNAPPLY || eventType === EventTypes.BEFORE_APPLY) {
        svgCanvas.clearSelection()
      } else if (eventType === EventTypes.AFTER_APPLY || eventType === EventTypes.AFTER_UNAPPLY) {
        const cmdType = cmd.type()
        const isApply = (eventType === EventTypes.AFTER_APPLY)
        if (cmdType === 'ChangeElementCommand' && cmd.elem === svgCanvas.getSvgContent()) {
          const values = isApply ? (cmd as hstry.ChangeElementCommand).newValues : (cmd as hstry.ChangeElementCommand).oldValues
          if (values.width !== null && values.width !== undefined && values.width !== '') {
            const newContentW = Number(values.width)
            if (Number.isFinite(newContentW) && newContentW > 0) {
              svgCanvas.contentW = newContentW
            }
          }
          if (values.height !== null && values.height !== undefined && values.height !== '') {
            const newContentH = Number(values.height)
            if (Number.isFinite(newContentH) && newContentH > 0) {
              svgCanvas.contentH = newContentH
            }
          }
        }
        if (cmd instanceof hstry.ChangeElementCommand) {
          // Saving drops unused defs, so a value that refers to one may have lost it.
          const values = Object.entries(isApply ? cmd.newValues : cmd.oldValues)
          const isRestored = !isApply && cmd.oldNodes
          if (isRestored || values.some(([attr, value]) => attr === '#href' || readUrlIds(String(value)).length > 0)) {
            svgCanvas.restoreRefElements(cmd.elem)
          }
        }
        // A text's tspans have commands of their own, but the text is what the user sees change.
        const elems = [...new Set(cmd.elements().map(elem =>
          elem?.tagName === 'tspan' ? elem.closest('text') ?? elem : elem
        ))]
        svgCanvas.pathActions.clear()
        svgCanvas.call('changed', elems)
        if (cmdType === 'MoveElementCommand') {
          const parent = isApply ? (cmd as hstry.MoveElementCommand).newParent : (cmd as hstry.MoveElementCommand).oldParent
          if (parent === svgCanvas.getSvgContent()) {
            refreshLayers()
          }
        } else if (cmdType === 'InsertElementCommand' || cmdType === 'RemoveElementCommand') {
          if ((cmd as hstry.InsertElementCommand | hstry.RemoveElementCommand).parent === svgCanvas.getSvgContent()) {
            refreshLayers()
          }
          if (cmdType === 'InsertElementCommand') {
            if (isApply) {
              svgCanvas.restoreRefElements(cmd.elem)
            }
          } else if (!isApply) {
            svgCanvas.restoreRefElements(cmd.elem)
          }
          if (cmd.elem) {
            svgCanvas.setUseData(cmd.elem)
          }
        } else if (cmdType === 'ChangeElementCommand') {
          // if we are changing layer names, re-identify all layers
          if (cmd.elem.tagName === 'title' &&
            cmd.elem.parentNode?.parentNode === svgCanvas.getSvgContent()
          ) {
            refreshLayers()
          }
          const values = isApply ? (cmd as hstry.ChangeElementCommand).newValues : (cmd as hstry.ChangeElementCommand).oldValues
          // If stdDeviation was changed, update the blur.
          if (values.stdDeviation) {
            svgCanvas.setBlurOffsets(cmd.elem.parentNode as Element, Number(values.stdDeviation))
          }
        }
      }
    }
  }, maxHistory)
}

/**
* Hack for Firefox bugs where text element features aren't updated or get
* messed up. See issue 136 and issue 137.
* This function takes the element out, puts it back and re-selects it. It must stay
* the same element: the undo steps hold it.
* @function module:svgcanvas~ffRedraw
* @todo Test for this bug on load and add it to "support" object instead of
* browser sniffing
* @param elem - The (text) DOM element to draw anew
*/
export const ffRedraw = (elem: Element): void => {
  if (!isGecko()) { return }
  const { parentNode, nextSibling } = elem
  elem.remove()
  parentNode?.insertBefore(elem, nextSibling)
  svgCanvas.selectorManager.releaseSelector(elem)
  svgCanvas.selectorManager.requestSelector(elem)!.showGrips(true)
}

/** Whether an `x` or a `y` moves the element, as it has none of its own. */
const isMovedByXY = ({ tagName }: Element): boolean => ['g', 'polyline', 'path'].includes(tagName)

/**
* This function makes the changes to the elements. It does not add the change
* to the history stack.
*/
export const changeSelectedAttributeNoUndoMethod = (attr: string, newValue: string | number, elems?: (Element | null)[]): void => {
  if (attr === 'id') {
    // if the user is changing the id, then de-select the element first
    // change the ID, then re-select it with the new ID
    // as this change can impact other extensions, a 'renamedElement' event is thrown
    const elem = elems![0]
    if (!elem) return
    const oldId = elem.id
    if (oldId !== newValue) {
      svgCanvas.clearSelection()
      elem.id = String(newValue)
      svgCanvas.addToSelection([elem], true)
      svgCanvas.call('elementRenamed', { elem, oldId, newId: newValue })
    }
    return
  }
  const selectedElements: (Element | null)[] = svgCanvas.getSelectedElements()
  if (svgCanvas.getCurrentMode() === 'pathedit') {
    // Editing node
    svgCanvas.pathActions.moveNode(attr, Number(newValue))
  }
  elems = elems ?? selectedElements
  let i = elems.length

  while (i--) {
    const elem = elems[i]
    if (!elem) { continue }

    // Set x,y vals on elements that don't have them
    if ((attr === 'x' || attr === 'y') && isMovedByXY(elem)) {
      const bbox = getStrokedBBoxDefaultVisible([elem])
      if (!bbox) continue
      const diffX = attr === 'x' ? parseFloat(String(newValue)) - bbox.x : 0
      const diffY = attr === 'y' ? parseFloat(String(newValue)) - bbox.y : 0
      // No `changed` here: it would show the panel anew and take the field from who types in it.
      // The caller records the change and tells of it, however many letters it takes.
      if (diffX || diffY) {
        svgCanvas.call('before-move')
        moveElement(elem, diffX, diffY)
        svgCanvas.selectorManager.requestSelector(elem)?.resize()
        svgCanvas.call('after-move')
      }
      continue
    }

    let oldval = attr === '#text' ? elem.textContent : elem.getAttribute(attr)
    if (!oldval) { oldval = '' }
    if (oldval !== String(newValue)) {
      const follow = followMiddle(elem, [attr])
      if (attr === '#text') {
        // const oldW = utilsGetBBox(elem).width;
        elem.textContent = String(newValue)

        // FF bug occurs on on rotated elements
        if ((/rotate/).test(elem.getAttribute('transform') ?? '')) {
          ffRedraw(elem)
        }
        // Hoped to solve the issue of moving text with text-anchor="start",
        // but this doesn't actually fix it. Hopefully on the right track, though. -Fyrd
      } else if (attr === '#href') {
        setHref(elem, String(newValue))
      } else if (newValue) {
        const parsedVal = parseFloat(String(newValue))
        elem.setAttribute(attr, isNaN(parsedVal) ? String(newValue) : String(parsedVal))
      } else if (typeof newValue === 'number') {
        elem.setAttribute(attr, String(newValue))
      } else {
        elem.removeAttribute(attr)
      }

      // Go into "select" mode for text changes
      // NOTE: Important that this happens AFTER elem.setAttribute() or else attributes like
      // font-size can get reset to their old value, ultimately by svgEditor.updateContextPanel(),
      // after calling textActions.toSelectMode() below
      if (svgCanvas.getCurrentMode() === 'textedit' && attr !== '#text' && elem.textContent?.length) {
        svgCanvas.textActions.toSelectMode(elem)
      }

      // Use the Firefox ffRedraw hack for text elements with gradients or
      // where other text attributes are changed.
      if (isGecko() &&
        elem.nodeName === 'text' &&
        (/rotate/).test(elem.getAttribute('transform') ?? '') &&
        (String(newValue).startsWith('url') || (['font-size', 'font-family', 'x', 'y'].includes(attr) && elem.textContent))) {
        ffRedraw(elem)
      }
      // Timeout needed for Opera & Firefox
      // codedread: it is now possible for this to be called with elements
      // that are not in the selectedElements array, we need to only request a
      // selector if the element is in that array
      const currentElem: Element = elem
      if (selectedElements.includes(currentElem)) {
        setTimeout(function () {
          // Due to element replacement, this element may no longer
          // be part of the DOM
          if (!currentElem.parentNode) { return }
          svgCanvas.selectorManager.requestSelector(currentElem)!.resize()
        }, 0)
      }
      follow()
    } // if oldValue != newValue
  } // for each elem
}

/**
* Change the given/selected element and add the original value to the history stack.
* If you want to change all `selectedElements`, ignore the `elems` argument.
* If you want to change only a subset of `selectedElements`, then send the
* subset to this function in the `elems` argument.
* @function module:svgcanvas.SvgCanvas#changeSelectedAttribute
*/
export const changeSelectedAttributeMethod = (attr: string, val: string | number, elems?: (Element | null)[]): void => {
  const selectedElements: (Element | null)[] = svgCanvas.getSelectedElements()
  const targetElems = elems ?? selectedElements
  svgCanvas.undoMgr.beginUndoableChange(attr, targetElems)

  changeSelectedAttributeNoUndoMethod(attr, val, targetElems)

  const batchCmd = svgCanvas.undoMgr.finishUndoableChange()
  if (!batchCmd.isEmpty()) {
    // svgCanvas.addCommandToHistory(batchCmd);
    svgCanvas.undoMgr.addCommandToHistory(batchCmd)
    const moved = ['x', 'y'].includes(attr) ? batchCmd.elements().filter(isMovedByXY) : []
    if (moved.length) { svgCanvas.call('changed', moved) }
  }
}
