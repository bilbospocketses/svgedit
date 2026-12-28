/* eslint-disable @typescript-eslint/no-non-null-assertion, @typescript-eslint/no-unsafe-assignment -- DOM traversal uses non-null assertions; ISvgCanvas any-typed API */
/**
 * Tools for SVG selected element operation.
 * @module selected-elem
 * @license MIT
 *
 */

import { NS } from './namespaces.js'
import type { CommandAttributes } from './history.js'
import * as hstry from './history.js'
import * as pathModule from './path.js'
import { warn, error } from '../common/logger.js'
import {
  getStrokedBBoxDefaultVisible,
  setHref,
  getElement,
  getHref,
  getVisibleElements,
  findDefs,
  getRotationAngle,
  getHrefElem,
  getRefElem,
  getBBox as utilsGetBBox,
  walkTreePost,
  assignAttributes,
  getFeGaussianBlur,
  getShownValue
} from './utilities.js'
import { readHrefIds, readUrlIds, writeUrl } from './used-ids.js'
import {
  anchorMatrix,
  transformPoint,
  matrixMultiply,
  transformListToTransform,
  getTransformList,
  getMatrix,
  isIdentity
} from './math.js'
import { canMirrorGeometry, remapElement } from './coords.js'
import { readGeometry, recalculateDimensions } from './recalculate.js'
import { isGecko } from '../common/browser.js'
import { getParents } from '../common/util.js'

const {
  MoveElementCommand,
  BatchCommand,
  InsertElementCommand,
  RemoveElementCommand,
  ChangeElementCommand
} = hstry

import type { ISvgCanvas } from './svgcanvas-types.js'

let svgCanvas = null as unknown as ISvgCanvas

/**
 * Initializes the selected-elem module and binds all element-manipulation methods onto the canvas.
 * @function module:selected-elem.init
 */
export const init = (canvas: ISvgCanvas): void => {
  svgCanvas = canvas
  svgCanvas.copySelectedElements = copySelectedElements
  svgCanvas.groupSelectedElements = groupSelectedElements
  svgCanvas.pushGroupProperties = pushGroupProperty
  svgCanvas.ungroupSelectedElement = ungroupSelectedElement
  svgCanvas.moveToTopSelectedElement = moveToTopSelectedElem
  svgCanvas.moveToBottomSelectedElement = moveToBottomSelectedElem
  svgCanvas.moveUpDownSelected = moveUpDownSelected
  svgCanvas.moveSelectedElements = moveSelectedElements
  svgCanvas.cloneSelectedElements = cloneSelectedElements
  svgCanvas.alignSelectedElements = alignSelectedElements
  svgCanvas.updateCanvas = updateCanvas
  svgCanvas.cycleElement = cycleElement
  svgCanvas.deleteSelectedElements = deleteSelectedElements
  svgCanvas.flipSelectedElements = flipSelectedElements
}

/**
 * Repositions the selected element to the bottom in the DOM to appear on top.
 */
const moveToTopSelectedElem = (): void => {
  const [selected] = svgCanvas.getSelectedElements()
  if (selected) {
    const t = selected
    const oldParent = t.parentNode
    const oldNextSibling = t.nextSibling
    if (t.parentNode) { t.parentNode.append(t) }
    if (oldNextSibling !== t.nextSibling) {
      svgCanvas.addCommandToHistory(
        new MoveElementCommand(t, oldNextSibling, oldParent as Node, 'top')
      )
      svgCanvas.call('changed', [t])
    }
  }
}

/**
 * Repositions the selected element to the top in the DOM to appear under other elements.
 */
const moveToBottomSelectedElem = (): void => {
  const [selected] = svgCanvas.getSelectedElements()
  if (!selected) {
    return
  }
  const t: Element = selected
  const parent = t.parentNode as Element | null
  if (!parent) {
    return
  }
  const oldParent = t.parentNode
  const oldNextSibling = t.nextSibling
  // Skip all leading non-content nodes (title/defs/metadata/desc), in any order,
  // so the element lands at the start of the rendered content rather than wedged
  // between them.
  let firstChild: Element | null = parent.firstElementChild
  while (firstChild && ['title', 'defs', 'metadata', 'desc'].includes(firstChild.tagName)) {
    firstChild = firstChild.nextElementSibling
  }
  if (!firstChild) {
    return
  }
  parent.insertBefore(t, firstChild)
  if (oldNextSibling !== t.nextSibling) {
    svgCanvas.addCommandToHistory(
      new MoveElementCommand(t, oldNextSibling, oldParent as Node, 'bottom')
    )
    svgCanvas.call('changed', [t])
  }
}

/**
 * Moves the select element up or down the stack.
 */
const moveUpDownSelected = (dir: 'Up' | 'Down'): void => {
  const selectedElements: (Element | null)[] = svgCanvas.getSelectedElements()
  const selected = selectedElements[0]
  if (!selected) {
    return
  }

  svgCanvas.setCurBBoxes([])
  let closest: Element | undefined
  let foundCur: boolean | undefined
  const bbox = getStrokedBBoxDefaultVisible([selected])
  const list: Element[] = (svgCanvas.getIntersectionList(
    bbox || undefined
  ) ?? [])
  if (dir === 'Down') {
    list.reverse()
  }

  for (const el of list) {
    if (!foundCur) {
      if (el === selected) {
        foundCur = true
      }
      continue
    }
    closest = el
    break
  }
  if (!closest) {
    return
  }

  const t = selected
  const oldParent = t.parentNode
  const oldNextSibling = t.nextSibling
  if (dir === 'Down') {
    closest.insertAdjacentElement('beforebegin', t)
  } else {
    closest.insertAdjacentElement('afterend', t)
  }
  if (oldNextSibling !== t.nextSibling) {
    svgCanvas.addCommandToHistory(
      new MoveElementCommand(t, oldNextSibling, oldParent as Node, `Move ${dir}`)
    )
    svgCanvas.call('changed', [t])
  }
}

/** Moves one element, and returns what undo needs. It tells nobody, and adds no undo step. */
export const moveElement = (elem: Element, dx: number, dy: number): hstry.Command | null => {
  const existingTransform = elem.getAttribute('transform') ?? ''
  const tlist = getTransformList(elem)
  if (tlist) {
    const xform = svgCanvas.getSvgRoot().createSVGTransform()
    xform.setTranslate(dx, dy)
    if (tlist.numberOfItems) {
      tlist.insertItemBefore(xform, 0)
    } else {
      tlist.appendItem(xform)
    }
  }

  // recalculateDimensions records the start transform as the one undo restores
  const prevStartTransform = svgCanvas.getStartTransform()
  svgCanvas.setStartTransform(existingTransform)
  const cmd = recalculateDimensions(elem, true)
  svgCanvas.setStartTransform(prevStartTransform)
  if (cmd) { return cmd }
  return (elem.getAttribute('transform') ?? '') === existingTransform
    ? null
    : new ChangeElementCommand(elem, { transform: existingTransform })
}

/**
 * Moves selected elements on the X/Y axis.
 */
const moveSelectedElements = (dx: number | number[], dy: number | number[], undoable = true): unknown => {
  svgCanvas.finishDrag()
  svgCanvas.call('before-move')
  const selectedElements: (Element | null)[] = svgCanvas.getSelectedElements()
  const zoom: number = svgCanvas.getZoom()
  if (!Array.isArray(dx)) {
    dx = dx / zoom
    dy = (dy as number) / zoom
  }

  const batchCmd = new BatchCommand('position')
  selectedElements.forEach((selected, i) => {
    if (selected) {
      const cmd = Array.isArray(dx)
        ? moveElement(selected, dx[i] ?? 0, (dy as number[])[i] ?? 0)
        : moveElement(selected, dx, dy as number)
      if (cmd) { batchCmd.addSubCommand(cmd) }

      svgCanvas
        .getSelectorManager()
        .requestSelector(selected)!
        .resize()
    }
  })
  if (undoable && !batchCmd.isEmpty()) { svgCanvas.addCommandToHistory(batchCmd) }
  // The undo manager empties a step that it drops, as that of a connector line, which its shapes hold.
  if (!batchCmd.isEmpty()) {
    svgCanvas.call('changed', selectedElements)
    // What goes along with the elements can still become part of a batch that is no step yet.
    svgCanvas.call('after-move', undoable ? undefined : batchCmd)
    return batchCmd
  }
  svgCanvas.call('after-move')
  return undefined
}

/**
 * Create deep DOM copies (clones) of all selected elements and move them slightly.
 */
const cloneSelectedElements = (x: number, y: number): void => {
  svgCanvas.finishDrag()
  const selectedElements: (Element | null)[] = svgCanvas.getSelectedElements()
  const currentGroup = svgCanvas.getCurrentGroup()
  let i: number
  let elem: Element | null | undefined
  const batchCmd = new BatchCommand('Clone Elements')
  const len = selectedElements.length

  const index = (el: Element | null | undefined): number => {
    if (!el) { return -1 }
    let idx = 0
    let current: Element | null = el
    do {
      idx++
      current = current.previousElementSibling
    } while (current)
    return idx
  }

  const sortfunction = (a: Element | null, b: Element | null): number => {
    return index(b) - index(a)
  }
  selectedElements.sort(sortfunction)
  for (i = 0; i < len; ++i) {
    elem = selectedElements[i]
    if (!elem) {
      break
    }
  }
  const copiedElements = (selectedElements).slice(0, i) as Element[]
  svgCanvas.clearSelection(true)
  const drawing = svgCanvas.getDrawing()
  let j = copiedElements.length
  while (j--) {
    const cloned: Element = drawing.copyElem(copiedElements[j]!)
    copiedElements[j] = cloned
    ;(currentGroup ?? drawing.getCurrentLayer())!.append(cloned)
    batchCmd.addSubCommand(new InsertElementCommand(cloned))
  }

  if (!batchCmd.isEmpty()) {
    svgCanvas.addToSelection(copiedElements.reverse())
    // What goes along with the clones belongs to their step.
    const move = moveSelectedElements(x, y, false)
    if (move instanceof BatchCommand) batchCmd.addSubCommand(move)
    svgCanvas.addCommandToHistory(batchCmd)
  }
}

/**
 * Aligns selected elements.
 */
const alignSelectedElements = (type: string, relativeTo: string): void => {
  const selectedElements: (Element | null)[] = svgCanvas.getSelectedElements()
  const bboxes: { x: number; y: number; width: number; height: number }[] = []
  const len = selectedElements.length
  if (!len) {
    return
  }
  let minx = Number.MAX_VALUE
  let maxx = Number.MIN_VALUE
  let miny = Number.MAX_VALUE
  let maxy = Number.MIN_VALUE

  const isHorizontalAlign = (t: string): boolean => ['l', 'c', 'r', 'left', 'center', 'right'].includes(t)
  const isVerticalAlign = (t: string): boolean => ['t', 'm', 'b', 'top', 'middle', 'bottom'].includes(t)

  for (let i = 0; i < len; ++i) {
    const el = selectedElements[i]
    if (!el) {
      break
    }
    const bb = getStrokedBBoxDefaultVisible([el])
    if (bb) {
      bboxes[i] = bb
    }
  }

  if (['smallest', 'largest'].includes(relativeTo) && ['dh', 'distrib_horiz', 'dv', 'distrib_verti'].includes(type)) {
    relativeTo = 'selected'
  }

  switch (relativeTo) {
    case 'smallest':
    case 'largest':
      if (isHorizontalAlign(type) || isVerticalAlign(type)) {
        // Pick the reference element by its extent along the align axis: width for
        // horizontal aligns (l/c/r), height for vertical aligns (t/m/b). Sorting by
        // width for a vertical align referenced the narrowest element instead of the
        // shortest (#33).
        const byHeight = isVerticalAlign(type)
        const sortedBboxes = bboxes.slice().sort((a, b) => byHeight ? a.height - b.height : a.width - b.width)
        // Smallest/largest extent bbox as the reference. NB: sort pushes sparse holes
        // to the end, so 'largest' may land on a hole — guarded by `if (bb)`.
        const bb = relativeTo === 'smallest' ? sortedBboxes[0] : sortedBboxes[bboxes.length - 1]
        if (bb) {
          minx = bb.x
          miny = bb.y
          maxx = bb.x + bb.width
          maxy = bb.y + bb.height
        }
      }
      break
    case 'page':
      minx = 0
      miny = 0
      maxx = svgCanvas.getContentW()
      maxy = svgCanvas.getContentH()
      break
    default:
      // 'selected' -- one pass instead of four map()+spread passes. forEach skips
      // sparse holes, matching the previous per-box .map().
      bboxes.forEach((box) => {
        minx = Math.min(minx, box.x)
        miny = Math.min(miny, box.y)
        maxx = Math.max(maxx, box.x + box.width)
        maxy = Math.max(maxy, box.y + box.height)
      })
      break
  }

  let dx: number[] = []
  let dy: number[] = []

  if (['dh', 'distrib_horiz'].includes(type)) {
    ;[dx, dy] = _getDistributeHorizontalDistances(relativeTo, selectedElements, bboxes, minx, maxx, miny, maxy)
  } else if (['dv', 'distrib_verti'].includes(type)) {
    ;[dx, dy] = _getDistributeVerticalDistances(relativeTo, selectedElements, bboxes, minx, maxx, miny, maxy)
  } else {
    ;[dx, dy] = _getNormalDistances(type, selectedElements, bboxes, minx, maxx, miny, maxy)
  }

  moveSelectedElements(dx, dy)
}

/**
 * get distribution horizontal distances.
 */
const _getDistributeHorizontalDistances = (
  relativeTo: string,
  selectedElements: (Element | null)[],
  bboxes: { x: number; y: number; width: number; height: number }[],
  minx: number,
  maxx: number,
  _miny: number,
  maxy: number
): [number[], number[]] => {
  const dx: number[] = []
  const dy: number[] = []

  for (let i = 0; i < selectedElements.length; i++) {
    dy[i] = 0
  }

  const bboxesSortedClone = bboxes
    .slice()
    .sort((firstBox, secondBox) => {
      const firstMaxX = firstBox.x + firstBox.width
      const secondMaxX = secondBox.x + secondBox.width
      if (firstMaxX === secondMaxX) { return 0 } else if (firstMaxX > secondMaxX) { return 1 } else { return -1 }
    })

  if (relativeTo === 'page') {
    bboxesSortedClone.unshift({ x: 0, y: 0, width: 0, height: maxy })
    bboxesSortedClone.push({ x: maxx, y: 0, width: 0, height: maxy })
  }

  const totalWidth = maxx - minx
  const totalBoxWidth = bboxesSortedClone.map(b => b.width).reduce((w1, w2) => w1 + w2, 0)
  const space = (totalWidth - totalBoxWidth) / (bboxesSortedClone.length - 1)
  const _dx: number[] = []

  for (let i = 0; i < bboxesSortedClone.length; ++i) {
    _dx[i] = 0
    if (i === 0) { continue }
    const cur = bboxesSortedClone[i]
    const prev = bboxesSortedClone[i - 1]
    if (!cur || !prev) { continue }
    const orgX = cur.x
    cur.x = prev.x + prev.width + space
    _dx[i] = cur.x - orgX
  }

  // O(1) reverse lookup of each sorted clone's original index (was an O(n)
  // findIndex per element => O(n^2)). Synthetic 'page' boxes aren't in bboxes,
  // so .get() returns undefined and they're skipped, exactly as findIndex's -1.
  const idxOfBbox = new Map(bboxes.map((box, i) => [box, i] as const))
  bboxesSortedClone.forEach((boxClone, idx) => {
    const orgIdx = idxOfBbox.get(boxClone)
    if (orgIdx !== undefined) {
      dx[orgIdx] = _dx[idx] ?? 0
    }
  })

  return [dx, dy]
}

/**
 * get distribution vertical distances.
 */
const _getDistributeVerticalDistances = (
  relativeTo: string,
  selectedElements: (Element | null)[],
  bboxes: { x: number; y: number; width: number; height: number }[],
  _minx: number,
  maxx: number,
  miny: number,
  maxy: number
): [number[], number[]] => {
  const dx: number[] = []
  const dy: number[] = []

  for (let i = 0; i < selectedElements.length; i++) {
    dx[i] = 0
  }

  const bboxesSortedClone = bboxes
    .slice()
    .sort((firstBox, secondBox) => {
      const firstMaxY = firstBox.y + firstBox.height
      const secondMaxY = secondBox.y + secondBox.height
      if (firstMaxY === secondMaxY) { return 0 } else if (firstMaxY > secondMaxY) { return 1 } else { return -1 }
    })

  if (relativeTo === 'page') {
    bboxesSortedClone.unshift({ x: 0, y: 0, width: maxx, height: 0 })
    bboxesSortedClone.push({ x: 0, y: maxy, width: maxx, height: 0 })
  }

  const totalHeight = maxy - miny
  const totalBoxHeight = bboxesSortedClone.map(b => b.height).reduce((h1, h2) => h1 + h2, 0)
  const space = (totalHeight - totalBoxHeight) / (bboxesSortedClone.length - 1)
  const _dy: number[] = []

  for (let i = 0; i < bboxesSortedClone.length; ++i) {
    _dy[i] = 0
    if (i === 0) { continue }
    const cur = bboxesSortedClone[i]
    const prev = bboxesSortedClone[i - 1]
    if (!cur || !prev) { continue }
    const orgY = cur.y
    cur.y = prev.y + prev.height + space
    _dy[i] = cur.y - orgY
  }

  // O(1) reverse lookup (was an O(n) findIndex per element => O(n^2)); synthetic
  // 'page' boxes aren't in bboxes, so .get() returns undefined and is skipped.
  const idxOfBbox = new Map(bboxes.map((box, i) => [box, i] as const))
  bboxesSortedClone.forEach((boxClone, idx) => {
    const orgIdx = idxOfBbox.get(boxClone)
    if (orgIdx !== undefined) {
      dy[orgIdx] = _dy[idx] ?? 0
    }
  })

  return [dx, dy]
}

/**
 * get normal align distances.
 */
const _getNormalDistances = (
  type: string,
  selectedElements: (Element | null)[],
  bboxes: { x: number; y: number; width: number; height: number }[],
  minx: number,
  maxx: number,
  miny: number,
  maxy: number
): [number[], number[]] => {
  const len = selectedElements.length
  const dx = new Array<number>(len)
  const dy = new Array<number>(len)

  for (let i = 0; i < len; ++i) {
    if (!selectedElements[i]) {
      break
    }
    const bbox = bboxes[i]
    if (!bbox) { continue }
    dx[i] = 0
    dy[i] = 0

    switch (type) {
      case 'l':
      case 'left':
        dx[i] = minx - bbox.x
        break
      case 'c':
      case 'center':
        dx[i] = (minx + maxx) / 2 - (bbox.x + bbox.width / 2)
        break
      case 'r':
      case 'right':
        dx[i] = maxx - (bbox.x + bbox.width)
        break
      case 't':
      case 'top':
        dy[i] = miny - bbox.y
        break
      case 'm':
      case 'middle':
        dy[i] = (miny + maxy) / 2 - (bbox.y + bbox.height / 2)
        break
      case 'b':
      case 'bottom':
        dy[i] = maxy - (bbox.y + bbox.height)
        break
    }
  }

  return [dx, dy]
}

/**
 * Removes all selected elements from the DOM.
 */
const deleteSelectedElements = (): void => {
  svgCanvas.finishDrag()
  const selectedElements: (Element | null)[] = svgCanvas.getSelectedElements()
  const batchCmd = new BatchCommand('Delete Elements')
  const selectedCopy: Element[] = []

  selectedElements.forEach(selected => {
    if (selected) {
      let parent = selected.parentNode as Element
      let t: Element = selected
      svgCanvas.getSelectorManager().releaseSelector(t)
      pathModule.removePath_(t.id)
      if (parent.tagName === 'a' && parent.childNodes.length === 1) {
        t = parent
        parent = parent.parentNode as Element
      }
      const { nextSibling } = t
      t.remove()
      const elem = t
      selectedCopy.push(elem)
      batchCmd.addSubCommand(new RemoveElementCommand(elem, nextSibling, parent))
    }
  })
  svgCanvas.setEmptySelectedElements()

  if (!batchCmd.isEmpty()) {
    svgCanvas.addCommandToHistory(batchCmd)
  }
  svgCanvas.call('changed', selectedCopy)
  svgCanvas.clearSelection()
}

/** The combined matrix of the groups around an element, up to the drawing itself. */
export const getParentMatrix = (elem: Element): SVGMatrix => {
  const content = svgCanvas.getSvgContent()
  let matrix: SVGMatrix = svgCanvas.getSvgRoot().createSVGMatrix()
  for (let node: Element | null = elem.parentElement; node && node !== content; node = node.parentElement) {
    matrix = matrixMultiply(getMatrix(node), matrix)
  }
  return matrix
}

/** Makes a rotation and the matrix behind it the whole transform of an element. */
const writeTransform = (elem: Element, tlist: SVGTransformList, rotation: SVGTransform, rest: SVGMatrix): void => {
  tlist.clear()
  if (rotation.angle) { tlist.appendItem(rotation) }
  if (!isIdentity(rest)) {
    const transform = svgCanvas.getSvgRoot().createSVGTransform()
    // A mere move is written as one, so that a later recalculation puts it into the element.
    if (rest.a === 1 && rest.b === 0 && rest.c === 0 && rest.d === 1) {
      transform.setTranslate(rest.e, rest.f)
    } else {
      transform.setMatrix(rest)
    }
    tlist.appendItem(transform)
  }
  if (!tlist.numberOfItems) { elem.removeAttribute('transform') }
}

/**
 * Rewrites a transform list as a rotation by `angle` about the middle of the drawn element, and one
 * matrix behind it for the rest. What is drawn stays as it is.
 */
export const splitOffRotation = (elem: Element, tlist: SVGTransformList, angle: number): void => {
  const bbox = utilsGetBBox(elem)
  if (!bbox) { return }
  const { matrix } = transformListToTransform(tlist)
  const center = { x: bbox.x + bbox.width / 2, y: bbox.y + bbox.height / 2 }
  const anchor = transformPoint(center.x, center.y, matrix)
  const rotation = svgCanvas.getSvgRoot().createSVGTransform()
  rotation.setRotate(angle, anchor.x, anchor.y)
  writeTransform(elem, tlist, rotation, anchorMatrix(matrixMultiply(rotation.matrix.inverse(), matrix), center, anchor))
}

/** The angle at which an element is seen that showed another one until a matrix came to stand in front of it. */
const turnAngle = (angle: number, matrix: SVGMatrix): number => {
  const rotation = svgCanvas.getSvgRoot().createSVGTransform()
  rotation.setRotate(angle, 0, 0)
  const { a, b, c, d } = matrixMultiply(matrix, rotation.matrix)
  let turned = Math.atan2(b, a) * 180 / Math.PI
  // A mirrored element can be read as mirrored either way: take the smaller angle.
  if (a * d < b * c && Math.abs(turned) > 90) { turned -= 180 * Math.sign(turned) }
  return Math.round(turned * 1e4) / 1e4
}

/**
 * Whether a shape looks the same after a flip: a rectangle or an ellipse that is not turned, or by a right angle, a
 * square on its corner and any circle. `matrix` leads from its own coordinates to the screen.
 */
const isOwnMirrorImage = (elem: Element, { width, height }: { width: number; height: number }, matrix: SVGMatrix, mirror: SVGMatrix): boolean => {
  if (!['rect', 'circle', 'ellipse'].includes(elem.tagName) || !canMirrorGeometry(elem)) { return false }
  // A gradient has a direction.
  if (['fill', 'stroke'].some(paint => readUrlIds(getShownValue(elem, paint)).length)) { return false }
  if (!(matrix.a * matrix.d - matrix.b * matrix.c)) { return false }
  // What the flip does in the shape's own coordinates.
  const { a, b, c, d } = matrixMultiply(matrix.inverse(), mirror, matrix)
  const isNear = (x: number, y: number): boolean => Math.abs(x - y) < 1e-6
  const isRegular = isNear(width / height, 1) && elem.getAttribute('rx') === elem.getAttribute('ry')
  if (isRegular && elem.tagName !== 'rect') { return isNear(a * a + b * b, 1) && isNear(c * c + d * d, 1) && isNear(a * c + b * d, 0) }
  return (isNear(Math.abs(a), 1) && isNear(Math.abs(d), 1) && isNear(b, 0) && isNear(c, 0)) ||
    (isRegular && isNear(Math.abs(b), 1) && isNear(Math.abs(c), 1) && isNear(a, 0) && isNear(d, 0))
}

/**
 * Mirrors one element on screen about the center of its own box.
 *
 * The mirror image of a shape rotated by A is the mirrored shape rotated by -A. So a shape that can
 * hold its mirror image gets new geometry and the opposite rotation, which the angle field still
 * shows. Text, images, groups and shapes with a part that would stay behind keep the mirroring in a
 * matrix after the rotation.
 * @returns The undo command, or null if nothing has changed: the element has no box or no transform list, or it is its
 *   own mirror image
 */
const flipElement = (elem: Element, scaleX: number, scaleY: number): hstry.Command | null => {
  const bbox = utilsGetBBox(elem)
  const tlist = getTransformList(elem)
  if (!bbox || !tlist) { return null }

  const svgRoot = svgCanvas.getSvgRoot()
  const inGeometry = canMirrorGeometry(elem)
  const geometry = inGeometry ? readGeometry(elem) : {}
  const before: CommandAttributes = {}
  for (const attr of [...Object.keys(geometry), 'fill', 'stroke', 'transform']) {
    before[attr] = elem.getAttribute(attr)
  }

  const center = { x: bbox.x + bbox.width / 2, y: bbox.y + bbox.height / 2 }
  const current = transformListToTransform(tlist).matrix
  const parent = getParentMatrix(elem)
  // The point the mirroring leaves where it is, in the parent's coordinates.
  const anchor = transformPoint(center.x, center.y, current)

  // A rotated parent tilts the mirror line, which turns the element by twice the parent's angle.
  const parentTurn = Math.atan2(parent.b, parent.a) * Math.sign(parent.a * parent.d - parent.b * parent.c)
  const angle = -getRotationAngle(elem) - Math.round(parentTurn * 360 / Math.PI * 1e4) / 1e4
  const rotation = svgRoot.createSVGTransform()
  rotation.setRotate(angle - 360 * Math.round(angle / 360), anchor.x, anchor.y)

  // scaleNonUniform, not scale: browsers return an SVGMatrix here, and its
  // scale() takes one factor and applies it to both axes.
  const mirror = svgRoot.createSVGMatrix().scaleNonUniform(scaleX, scaleY)
  if (isOwnMirrorImage(elem, bbox, matrixMultiply(parent, current), mirror)) { return null }
  const mirrored = matrixMultiply(rotation.matrix.inverse(), parent.inverse(), mirror, parent, current)
  let rest = anchorMatrix(
    inGeometry ? matrixMultiply(mirrored, mirror) : mirrored,
    center,
    anchor
  )
  if (inGeometry) {
    const isTranslation = rest.a === 1 && rest.b === 0 && rest.c === 0 && rest.d === 1
    remapElement(elem, geometry, anchorMatrix(mirror, center, isTranslation ? anchor : center))
    if (isTranslation) { rest = svgRoot.createSVGMatrix() }
  }

  writeTransform(elem, tlist, rotation, rest)

  // A level line, for one, stays as it is as well. All that differs then is the rounding of its box.
  const rounding = 1e-6 * (Math.abs(bbox.x) + bbox.width + Math.abs(bbox.y) + bbox.height)
  const values = Object.entries(before)
  if (values.every(([name, value]) => (value ?? '') === (elem.getAttribute(name) ?? '') || Math.abs(Number(value) - Number(elem.getAttribute(name))) < rounding)) {
    for (const [name, value] of values) { if (value === null) { elem.removeAttribute(name) } else { elem.setAttribute(name, value) } }
    return null
  }
  return new ChangeElementCommand(elem, before)
}

/**
 * Flips each selected element horizontally or vertically, in place.
 */
const flipSelectedElements = (scaleX: number, scaleY: number): void => {
  const selectedElements: (Element | null)[] = svgCanvas.getSelectedElements()
  const batchCmd = new BatchCommand('Flip Elements')

  selectedElements.forEach(selected => {
    if (!selected) { return }

    const cmd = flipElement(selected, scaleX, scaleY)
    if (!cmd) { return }
    batchCmd.addSubCommand(cmd)

    svgCanvas
      .getSelectorManager()
      .requestSelector(selected)!
      .resize()
  })

  if (!batchCmd.isEmpty()) {
    // Only a single selection shows grips, and their cursors follow its angle.
    if (selectedElements.length === 1) {
      svgCanvas.getSelector().updateGripCursors(getRotationAngle(selectedElements[0]))
    }
    svgCanvas.addCommandToHistory(batchCmd)
    // Not when the undo manager has dropped the step.
    if (!batchCmd.isEmpty()) { svgCanvas.call('changed', selectedElements.filter((e): e is Element => e !== null)) }
  }
}

/**
 * Remembers the current selected elements on the clipboard.
 */
const copySelectedElements = (): void => {
  const selectedElements = svgCanvas.getSelectedElements().filter((e): e is Element => e !== null)
  const data = JSON.stringify(
    selectedElements.map((x: Element) => svgCanvas.getJsonFromSvgElements(x) as unknown)
  )
  sessionStorage.setItem(svgCanvas.getClipboardID(), data)
  svgCanvas.flashStorage()

  const canvMenu = document.getElementById('se-cmenu_canvas')
  canvMenu?.setAttribute('enablemenuitems', '#paste,#paste_in_place')
}

/**
 * Wraps all the selected elements in a group (`g`) element.
 */
const groupSelectedElements = (type?: string, urlArg?: string): void => {
  const chosen = svgCanvas.getSelectedElements().filter(elem => elem !== null)
  svgCanvas.call('before-group')
  const selectedElements: (Element | null)[] = svgCanvas.getSelectedElements()
  // Connector lines go into no group, and nothing else was selected.
  if (!selectedElements.some(Boolean)) {
    svgCanvas.addToSelection(chosen, true)
    return
  }
  if (!type) {
    type = 'g'
  }
  let cmdStr = ''
  let url: string | undefined

  switch (type) {
    case 'a': {
      cmdStr = 'Make hyperlink'
      url = urlArg ?? ''
      break
    }
    default: {
      type = 'g'
      cmdStr = 'Group Elements'
      break
    }
  }

  const batchCmd = new BatchCommand(cmdStr)

  const g: Element = svgCanvas.addSVGElementsFromJson({
    element: type,
    attr: {
      id: svgCanvas.getNextId()
    }
  })
  if (type === 'a' && url !== undefined) {
    setHref(g, url)
  }
  batchCmd.addSubCommand(new InsertElementCommand(g))

  let i = selectedElements.length
  while (i--) {
    let elem = selectedElements[i]
    if (!elem) {
      continue
    }

    if (
      elem.parentNode && (elem.parentNode as Element).tagName === 'a' &&
      elem.parentNode.childNodes.length === 1
    ) {
      elem = elem.parentNode as Element
    }

    const oldNextSibling = elem.nextSibling
    const oldParent = elem.parentNode
    g.append(elem)
    batchCmd.addSubCommand(
      new MoveElementCommand(elem, oldNextSibling, oldParent as Node)
    )
  }
  if (!batchCmd.isEmpty()) {
    svgCanvas.addCommandToHistory(batchCmd)
  }

  svgCanvas.selectOnly([g], true)
  svgCanvas.call('after-group')
}

/** Elements that are not drawn where they stand. The transform and the look of a group around them do not reach them. */
const NOT_DRAWN = new Set([
  'clipPath', 'defs', 'desc', 'filter', 'linearGradient', 'marker', 'mask', 'metadata', 'pattern',
  'radialGradient', 'script', 'style', 'symbol', 'title'
])

/**
 * Takes the transform off a group and gives it to the elements in it. Each is drawn as before, and an
 * element that is seen turned has its rotation first.
 * @returns What undo needs
 */
export const pushTransform = (g: Element): hstry.BatchCommand => {
  const batchCmd = new BatchCommand('Push group transform')
  const transform = g.getAttribute('transform')
  if (!transform) { return batchCmd }
  const { matrix } = transformListToTransform(getTransformList(g))
  const isGroupTurned = getRotationAngle(g) !== 0

  for (const elem of g.children) {
    const tlist = NOT_DRAWN.has(elem.tagName) || isIdentity(matrix) ? undefined : getTransformList(elem)
    if (!tlist) { continue }
    const old = elem.getAttribute('transform')
    const angle = getRotationAngle(elem)
    const xform = svgCanvas.getSvgRoot().createSVGTransform()
    xform.setMatrix(matrix)
    if (tlist.numberOfItems) {
      tlist.insertItemBefore(xform, 0)
    } else {
      tlist.appendItem(xform)
    }
    // The selection box, its grips and the angle field expect the rotation in front.
    if (isGroupTurned || angle) { splitOffRotation(elem, tlist, turnAngle(angle, matrix)) }
    batchCmd.addSubCommand(new ChangeElementCommand(elem, { transform: old }))
  }

  g.removeAttribute('transform')
  batchCmd.addSubCommand(new ChangeElementCommand(g, { transform }))
  return batchCmd
}

/** Takes the transforms off some groups, and undo writes each element as it was, to the order of its attributes. */
class PushTransformsCommand extends hstry.BatchCommand {
  /** The attributes of what had a transform before: one that is taken off comes back behind the others. */
  #attributes: Map<Element, string[]>

  constructor (groups: Element[]) {
    super('Open group')
    this.#attributes = new Map(groups.flatMap(group => [group, ...group.children])
      .filter(elem => elem.hasAttribute('transform'))
      .map(elem => [elem, elem.getAttributeNames()]))
    for (const group of groups) {
      const cmd = pushTransform(group)
      if (!cmd.isEmpty()) { this.addSubCommand(cmd) }
    }
  }

  override unapply (handler: hstry.HistoryEventHandler | null): void {
    super.unapply(handler)
    for (const [elem, names] of this.#attributes) {
      if (elem.getAttributeNames().filter(name => names.includes(name)).join() === names.join()) { continue }
      for (const name of names.slice(names.indexOf('transform') + 1)) {
        const attribute = elem.getAttributeNode(name)
        if (attribute) { elem.setAttributeNode(elem.removeAttributeNode(attribute)) }
      }
    }
  }
}

/** Whether a group is cut out, masked or filtered. That happens in the coordinates of its own transform. */
const isDrawnAsOne = (g: Element): boolean => {
  const style = getComputedStyle(g)
  return ['clip-path', 'mask', 'filter'].some(name =>
    ![null, '', 'none'].includes(style.getPropertyValue(name) || g.getAttribute(name)))
}

/**
 * Moves the transform of a group, and of each group around it, into the elements in them. Then a shape in the
 * group has the coordinates of the drawing, as any other has. What is drawn stays as it is.
 * @param content - the root of the drawing
 * @returns What takes it back, or null if no group had a transform to move
 */
export const pushTransformsAround = (elem: Element, content: Element): hstry.Command | null => {
  const groups: Element[] = []
  // The outermost first, as it can give a group inside it a transform to pass on. The last one is the layer.
  for (let g: Element | null = elem; g && ['g', 'a'].includes(g.tagName); g = g.parentElement) {
    if (g.parentNode === content) { break }
    if (!isDrawnAsOne(g)) { groups.unshift(g) }
  }
  const cmd = new PushTransformsCommand(groups)
  return cmd.isEmpty() ? null : cmd
}

/**
 * Gives the opacity, the paint and the filter of a group to the elements in it, as the group is about to go.
 * @returns What undo needs
 */
// @preserve audit-flagged:823 — fill/stroke ungroup pushdown preserved as-is
const pushLook = (g: Element): hstry.BatchCommand => {
  const batchCmd = new BatchCommand('Push group look')
  const { undoMgr } = svgCanvas
  /** Sets one attribute, and records it here and not as an undo step of its own. */
  const change = (elem: Element, attr: string, value: string | number) => {
    undoMgr.beginUndoableChange(attr, [elem])
    svgCanvas.changeSelectedAttributeNoUndo(attr, value, [elem])
    const cmd = undoMgr.finishUndoableChange()
    if (!cmd.isEmpty()) { batchCmd.addSubCommand(cmd) }
  }
  const [filter, opacity, fill, stroke] = ['filter', 'opacity', 'fill', 'stroke'].map(attr => g.getAttribute(attr))
  const gblur = Number(svgCanvas.getBlur(g))
  let gfilter: Element | null = null

  for (const elem of g.children) {
    if (NOT_DRAWN.has(elem.tagName)) { continue }
    if (opacity && opacity !== '1') {
      change(elem, 'opacity', Math.round(Number(elem.getAttribute('opacity') ?? 1) * Number(opacity) * 100) / 100)
    }
    if (fill && !elem.getAttribute('fill')) { change(elem, 'fill', fill) }
    if (stroke && !elem.getAttribute('stroke')) { change(elem, 'stroke', stroke) }
    if (!filter) { continue }

    const own = Number(svgCanvas.getBlur(elem))
    if (own) {
      const ownFilter = getRefElem(elem.getAttribute('filter'))
      const blurElem = getFeGaussianBlur(ownFilter)
      if (blurElem) {
        change(blurElem, 'stdDeviation', own + gblur)
        svgCanvas.setBlurOffsets(ownFilter!, own + gblur)
      }
      continue
    }
    if (!gfilter) {
      // The first element takes over the filter of the group, and the others get copies.
      gfilter = getRefElem(filter)
    } else {
      gfilter = svgCanvas.getDrawing().copyElem(gfilter)
      findDefs().append(gfilter)
      gfilter.id = `${elem.id}_${getFeGaussianBlur(gfilter) ? 'blur' : 'filter'}`
      batchCmd.addSubCommand(new InsertElementCommand(gfilter))
    }
    if (gfilter) { change(elem, 'filter', writeUrl(gfilter.id)) }
  }
  return batchCmd
}

/**
 * Pushes all appropriate parent group properties down to its children.
 */
const pushGroupProperty = (g: Element, undoable: boolean): hstry.BatchCommand | undefined => {
  const batchCmd = new BatchCommand('Push group properties')
  for (const cmd of [pushLook(g), pushTransform(g)]) {
    if (!cmd.isEmpty()) { batchCmd.addSubCommand(cmd) }
  }
  return undoable && !batchCmd.isEmpty() ? batchCmd : undefined
}

/**
 * Converts selected/given `<use>` or child SVG element to a group.
 */
const convertToGroup = (elem: Element): void => {
  const selectedElements: (Element | null)[] = svgCanvas.getSelectedElements()
  if (!elem) {
    elem = selectedElements[0] as Element
  }
  const $elem = elem
  const batchCmd = new BatchCommand()
  let ts: string
  const dataStorage = svgCanvas.getDataStorage()
  if (dataStorage.has($elem, 'gsvg')) {
    const svg = elem.firstChild as Element
    const pt = {
      x: Number(svg.getAttribute('x')),
      y: Number(svg.getAttribute('y'))
    }

    const firstChild = elem.firstChild?.firstChild as Element | null
    if (firstChild) {
      firstChild.outerHTML = firstChild.innerHTML
    }
    dataStorage.remove(elem, 'gsvg')

    const tlist = getTransformList(elem)
    const xform = svgCanvas.getSvgRoot().createSVGTransform()
    xform.setTranslate(pt.x, pt.y)
    if (tlist) { tlist.appendItem(xform) }
    recalculateDimensions(elem)
    svgCanvas.call('selected', [elem])
  } else if (dataStorage.has($elem, 'symbol')) {
    elem = dataStorage.get($elem, 'symbol') as Element
    if (!elem) {
      warn('Unable to convert <use>: missing symbol reference', null, 'selected-elem')
      return
    }

    ts = $elem.getAttribute('transform') ?? ''
    const pos = {
      x: Number($elem.getAttribute('x')),
      y: Number($elem.getAttribute('y'))
    }

    const vb = elem.getAttribute('viewBox')

    if (vb) {
      const nums = vb.split(/[ ,]+/)
      pos.x -= Number(nums[0])
      pos.y -= Number(nums[1])
    }

    ts += ' translate(' + (pos.x || 0) + ',' + (pos.y || 0) + ')'

    const useParent = $elem.parentNode
    const useNextSibling = $elem.nextSibling

    batchCmd.addSubCommand(
      new RemoveElementCommand(
        $elem,
        useNextSibling,
        useParent as Node
      )
    )
    $elem.remove()

    const svgContent: Element = svgCanvas.getSvgContent()
    // Whether another <use> still draws it, however that one writes the reference.
    const hasMore = [...svgContent.querySelectorAll('use')].some((use) => getHrefElem(use) === elem)

    const g = svgCanvas.getDOMDocument().createElementNS(NS.SVG, 'g') as Element
    const childs = elem.childNodes

    let ci: number
    for (ci = 0; ci < childs.length; ci++) {
      const child = childs[ci]
      if (child) { g.append(child.cloneNode(true)) }
    }

    if (isGecko()) {
      const svgElement = findDefs()
      const gradients = svgElement.querySelectorAll(
        'linearGradient,radialGradient,pattern'
      )
      for (let gi = 0, im = gradients.length; im > gi; gi++) {
        const grad = gradients[gi]
        if (grad) { g.appendChild(grad.cloneNode(true)) }
      }
    }

    if (ts) {
      g.setAttribute('transform', ts)
    }

    const parent = elem.parentNode as Element | null

    svgCanvas.uniquifyElems(g)

    if (isGecko()) {
      const svgElement = findDefs()
      const elements = g.querySelectorAll(
        'linearGradient,radialGradient,pattern'
      )
      for (let gi = 0, im = elements.length; im > gi; gi++) {
        const el = elements[gi]
        if (el) { svgElement.appendChild(el) }
      }
    }

    g.id = svgCanvas.getNextId()

    if (useParent) {
      (useParent as Element).insertBefore(g, useNextSibling)
    }

    if (parent) {
      if (!hasMore) {
        const { nextSibling } = elem
        elem.remove()
        batchCmd.addSubCommand(
          new RemoveElementCommand(elem, nextSibling, parent)
        )
      }
      batchCmd.addSubCommand(new InsertElementCommand(g))
    }

    svgCanvas.setUseData(g)

    if (isGecko()) {
      svgCanvas.convertGradients(findDefs())
    } else {
      svgCanvas.convertGradients(g)
    }

    walkTreePost(g, (n: Node) => {
      try {
        recalculateDimensions(n as Element)
      } catch (e) {
        error('Error recalculating dimensions', e, 'selected-elem')
      }
    })

    const visElems = g.querySelectorAll(svgCanvas.getVisElems())
    Array.prototype.forEach.call(visElems, (el: Element) => {
      if (!el.id) {
        el.id = svgCanvas.getNextId()
      }
    })

    svgCanvas.selectOnly([g])

    const cm = pushGroupProperty(g, true)
    if (cm) {
      batchCmd.addSubCommand(cm)
    }

    svgCanvas.addCommandToHistory(batchCmd)
  } else {
    warn('Unexpected element to ungroup:', elem, 'selected-elem')
  }
}

/**
 * Unwraps all the elements in a selected group (`g`) element.
 */
const ungroupSelectedElement = (): void => {
  const selectedElements: (Element | null)[] = svgCanvas.getSelectedElements()
  const dataStorage = svgCanvas.getDataStorage()
  let g: Element | null = selectedElements[0] ?? null
  if (!g) {
    return
  }
  if (dataStorage.has(g, 'gsvg') || dataStorage.has(g, 'symbol')) {
    convertToGroup(g)
    return
  }
  if (g.tagName === 'use') {
    if (!readHrefIds(getHref(g)).length) {
      warn('Unexpected <use> without local reference:', g, 'selected-elem')
      return
    }
    const symbol = getHrefElem(g)
    if (!symbol) {
      warn('Unexpected <use> without resolved reference:', g, 'selected-elem')
      return
    }
    dataStorage.put(g, 'symbol', symbol)
    dataStorage.put(g, 'ref', symbol)
    convertToGroup(g)
    return
  }
  const parentsA = getParents(g.parentNode, 'a')
  if (parentsA?.length) {
    g = (parentsA[0] as Element) ?? null
  }
  if (!g) { return }

  if (g.tagName === 'g' || g.tagName === 'a') {
    const batchCmd = new BatchCommand('Ungroup Elements')
    const cmd = pushGroupProperty(g, true)
    if (cmd) {
      batchCmd.addSubCommand(cmd)
    }

    const parent = g.parentNode as Element
    const anchor = g.nextSibling
    const children: (Element | null)[] = new Array(g.childNodes.length)

    let i = 0
    while (g.firstChild) {
      const el = g.firstChild as Element
      const oldNextSibling = el.nextSibling
      const oldParent = el.parentNode

      if (el.tagName === 'title') {
        const { nextSibling } = el
        batchCmd.addSubCommand(
          new RemoveElementCommand(el, nextSibling, oldParent as Node)
        )
        el.remove()
        continue
      }

      children[i++] = parent.insertBefore(el, anchor)
      batchCmd.addSubCommand(
        new MoveElementCommand(el, oldNextSibling, oldParent as Node)
      )
    }

    svgCanvas.clearSelection()

    const gNextSibling = g.nextSibling
    g.remove()
    batchCmd.addSubCommand(new RemoveElementCommand(g, gNextSibling, parent))

    if (!batchCmd.isEmpty()) {
      svgCanvas.addCommandToHistory(batchCmd)
    }

    svgCanvas.addToSelection(children as Element[])
  }
}

/**
 * Updates the editor canvas width/height/position after a zoom has occurred.
 */
const updateCanvas = (w: number, h: number): { x: number; y: number; old_x: number; old_y: number; d_x: number; d_y: number } => {
  svgCanvas.getSvgRoot().setAttribute('width', String(w))
  svgCanvas.getSvgRoot().setAttribute('height', String(h))
  const zoom: number = svgCanvas.getZoom()
  const bg: Element | null = document.getElementById('canvasBackground')
  const oldX = Number(svgCanvas.getSvgContent().getAttribute('x'))
  const oldY = Number(svgCanvas.getSvgContent().getAttribute('y'))
  const x = (w - svgCanvas.contentW * zoom) / 2
  const y = (h - svgCanvas.contentH * zoom) / 2

  assignAttributes(svgCanvas.getSvgContent(), {
    width: svgCanvas.contentW * zoom,
    height: svgCanvas.contentH * zoom,
    x,
    y,
    viewBox: `0 0 ${svgCanvas.contentW} ${svgCanvas.contentH}`
  })

  if (bg) {
    assignAttributes(bg, {
      width: svgCanvas.getSvgContent().getAttribute('width') ?? undefined,
      height: svgCanvas.getSvgContent().getAttribute('height') ?? undefined,
      x,
      y
    })
  }

  const bgImg: Element | null = getElement('background_image')
  if (bgImg) {
    assignAttributes(bgImg, {
      width: '100%',
      height: '100%'
    })
  }

  svgCanvas.selectorManager.selectorParentGroup!.setAttribute(
    'transform',
    `translate(${x},${y})`
  )
  svgCanvas.pathActions.zoomAids()

  svgCanvas.runExtensions({
    action: 'canvasUpdated',
    vars: {
      new_x: x,
      new_y: y,
      old_x: oldX,
      old_y: oldY,
      d_x: x - oldX,
      d_y: y - oldY
    }
  })
  return { x, y, old_x: oldX, old_y: oldY, d_x: x - oldX, d_y: y - oldY }
}

/**
 * Select the next/previous element within the current layer.
 */
const cycleElement = (next: boolean | number): void => {
  svgCanvas.finishDrag()
  const selectedElements: (Element | null)[] = svgCanvas.getSelectedElements()
  const currentGroup: Element | null = svgCanvas.getCurrentGroup()
  let num: number
  const curElem = selectedElements[0]
  let elem: Element | false = false
  const allElems: Element[] = getVisibleElements(
    currentGroup ?? svgCanvas.getCurrentDrawing().getCurrentLayer()
  )
  if (!allElems.length) {
    return
  }
  if (!curElem) {
    num = next ? allElems.length - 1 : 0
    elem = allElems[num] ?? false
  } else {
    let i = allElems.length
    while (i--) {
      if (allElems[i] === curElem) {
        num = next ? i - 1 : i + 1
        if (num >= allElems.length) {
          num = 0
        } else if (num < 0) {
          num = allElems.length - 1
        }
        elem = allElems[num] ?? false
        break
      }
    }
  }
  if (!elem) { return } // current element not found in the layer; leave selection unchanged (#16)
  svgCanvas.selectOnly([elem], true)
  svgCanvas.call('selected', selectedElements)
}
