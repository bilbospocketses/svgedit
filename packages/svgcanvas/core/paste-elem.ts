/* eslint-disable @typescript-eslint/no-unsafe-argument, @typescript-eslint/no-unsafe-assignment -- clipboard JSON passes through ISvgCanvas any-typed API */
import { getStrokedBBoxDefaultVisible } from './utilities.js'
import { findById, readHrefIds, renameUrlIds } from './used-ids.js'
import type { SVGElementJSON } from './utilities.js'
import * as hstry from './history.js'

const {
  InsertElementCommand, BatchCommand
} = hstry

import type { ISvgCanvas } from './svgcanvas-types.js'

let svgCanvas = null as unknown as ISvgCanvas

/**
* Initialize the paste-elem module with the active SVG canvas instance.
* @function module:paste-elem.init
*/
export const init = (canvas: ISvgCanvas): void => {
  svgCanvas = canvas
}

/** Represents one JSON-serialised SVG element as produced by addSVGElementsFromJson */
interface SVGAsJSON {
  attr?: Record<string, string>
  children?: SVGAsJSON[]
  [key: string]: unknown
}

/**
 * The tools whose press makes a shape, which is at work until the button comes up. It is known by the newest id
 * all that time, and a copy would have one that is newer.
 */
const MAKES_A_SHAPE = new Set(['rect', 'square', 'fhrect', 'ellipse', 'circle', 'fhellipse', 'line', 'fhpath',
  'star', 'polygon', 'shapelib', 'text', 'image', 'foreign'])

/**
* Paste clipboard elements into the SVG canvas, reassigning IDs and repositioning to the target point or last click.
* Does nothing while a press is making a shape.
* @function module:svgcanvas.SvgCanvas#pasteElements
* @param x Expected if type is "point"
* @param y Expected if type is "point"
* @fires module:svgcanvas.SvgCanvas#event:changed
* @fires module:svgcanvas.SvgCanvas#event:ext_IDsUpdated
*/
export const pasteElementsMethod = (type?: 'in_place' | 'point', x?: number, y?: number): void => {
  if (svgCanvas.getStarted() && MAKES_A_SHAPE.has(svgCanvas.getCurrentMode())) return
  const rawClipboard = sessionStorage.getItem(svgCanvas.getClipboardID())
  let clipb: SVGAsJSON[]
  try {
    clipb = JSON.parse(rawClipboard as string) as SVGAsJSON[]
  } catch {
    return
  }
  if (!Array.isArray(clipb) || !clipb.length) return

  const pasted: Element[] = []
  const batchCmd = new BatchCommand('Paste elements')
  /**
  * Maps old IDs to newly assigned IDs after a paste.
  */
  const changedIDs = Object.create(null) as Record<string, string>

  // Recursively replace IDs and record the changes
  const checkIDs = (elem: SVGAsJSON): void => {
    if (elem.attr?.id) {
      const oldId = elem.attr.id
      changedIDs[oldId] = svgCanvas.getNextId()
      elem.attr.id = changedIDs[oldId]
    }
    if (elem.children) elem.children.forEach((child) => checkIDs(child))
  }
  clipb.forEach((elem) => checkIDs(elem))

  // Update any internal references in the clipboard to match the new IDs.
  const newIdFor = (ids: string[]): string | undefined =>
    findById(ids, (id) => (Object.hasOwn(changedIDs, id) ? changedIDs[id] : null)) ?? undefined
  const remapReferences = (elem: SVGAsJSON): void => {
    const attrs = elem?.attr
    if (attrs) {
      for (const [attrName, attrVal] of Object.entries(attrs)) {
        if (typeof attrVal !== 'string' || !attrVal) continue
        if (attrName === 'href' || attrName === 'xlink:href') {
          const newId = newIdFor(readHrefIds(attrVal))
          if (newId) attrs[attrName] = `#${newId}`
        } else {
          attrs[attrName] = renameUrlIds(attrVal, newIdFor)
        }
      }
    }
    if (elem.children) elem.children.forEach((child) => remapReferences(child))
  }
  clipb.forEach((elem) => remapReferences(elem))

  // Give extensions like the connector extension a chance to reflect new IDs and remove invalid elements
  svgCanvas.runExtensions({
    action: 'IDsUpdated',
    vars: { elems: clipb, changes: changedIDs }
  }).forEach(function (result: unknown) {
    const extChanges = result as { remove?: string[] } | null
    if (!extChanges || !('remove' in extChanges)) return

    extChanges.remove?.forEach(function (removeID: string) {
      clipb = clipb.filter(function (clipBoardItem: SVGAsJSON) {
        return clipBoardItem?.attr?.id !== removeID
      })
    })
  })

  // Move elements to lastClickPoint
  let len = clipb.length
  if (!len) return
  while (len--) {
    const elem = clipb[len]
    if (!elem) { continue }

    const copy: Element = svgCanvas.addSVGElementsFromJson(elem as unknown as SVGElementJSON)
    pasted.push(copy)
    batchCmd.addSubCommand(new InsertElementCommand(copy))

    svgCanvas.restoreRefElements(copy)
  }

  if (!pasted.length) return
  svgCanvas.selectOnly(pasted)

  if (type !== 'in_place') {
    let ctrX: number | undefined
    let ctrY: number | undefined

    if (!type) {
      ctrX = svgCanvas.getLastClickPoint('x')
      ctrY = svgCanvas.getLastClickPoint('y')
    } else if (type === 'point') {
      ctrX = x
      ctrY = y
    }

    const bbox = getStrokedBBoxDefaultVisible(pasted)
    if (bbox && Number.isFinite(ctrX) && Number.isFinite(ctrY)) {
      const cx = (ctrX as number) - (bbox.x + bbox.width / 2)
      const cy = (ctrY as number) - (bbox.y + bbox.height / 2)
      const dx: number[] = []
      const dy: number[] = []

      pasted.forEach(function (_item: Element) {
        dx.push(cx)
        dy.push(cy)
      })

      // A move by nothing makes no change that could take along what follows the copies.
      const cmd = (cx || cy) && svgCanvas.moveSelectedElements(dx, dy, false)
      if (cmd) batchCmd.addSubCommand(cmd)
    }
  }

  svgCanvas.addCommandToHistory(batchCmd)
  svgCanvas.call('changed', pasted)
}
