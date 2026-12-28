/**
 * Tools for event.
 * @module event
 * @license MIT
 */

/* eslint-disable @typescript-eslint/no-non-null-assertion, @typescript-eslint/no-unsafe-assignment,
   @typescript-eslint/no-unsafe-argument -- ISvgCanvas uses `any`; non-null assertions pre-existing throughout mouse event handlers */

import {
  assignAttributes, cleanupElement, getElement, getRotationAngle, getSnappingDistance, snapToGrid, walkTree,
  preventClickDefault, setHref, getBBox
} from './utilities.js'
import {
  convertAttrs
} from './units.js'
import {
  transformPoint, transformBox, matrixMultiply, hasMatrixTransform, getMatrix, snapToAngle, getTransformList, transformListToTransform
} from './math.js'
import * as draw from './draw.js'
import * as pathModule from './path.js'
import * as hstry from './history.js'
import { getParentMatrix } from './selected-elem.js'
import { findPos } from '../common/util.js'
import { NS, isConnector } from './namespaces.js'

const {
  InsertElementCommand,
  BatchCommand,
  ChangeElementCommand
} = hstry

import type { ISvgCanvas } from './svgcanvas-types.js'

let svgCanvas = null as unknown as ISvgCanvas

/** The modes in which the mouse selects, moves, resizes or turns shapes that are there already. */
const DRAG_MODES = new Set(['select', 'multiselect', 'resize', 'rotate'])

/** The resize grips clockwise: an eighth of a turn takes each to the place of the next. */
const GRIPS = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']

/** Whether the last press named the button it held down. An event made by a script may not. */
let pressNamesButtons = false

/** Whether the button may still be down from a drag that has ended without its release. */
let isReleaseDue = false

/** Where the three transforms of the running resize stand in the list. */
let resizeIndex = 0

/** Whether the last move took the running drag back to where it began, so that it changes nothing. */
let isBackAtStart = false

/** The last press or move of what the mouse is doing. */
let lastMouse: MouseEvent | null = null

/** Whether the editor itself lets go of the button now, and not the person. */
let isLettingGo = false

/** The new shapes that still fade in. Each entry finishes one, with its undo step. */
const fading: Array<(isEarly: boolean) => void> = []

/**
* Initializes this module by binding all mouse and scroll event handlers onto the canvas instance.
* @function module:undo.init
*/
export const init = (canvas: ISvgCanvas): void => {
  svgCanvas = canvas
  svgCanvas.mouseDownEvent = mouseDownEvent
  svgCanvas.mouseMoveEvent = mouseMoveEvent
  svgCanvas.dblClickEvent = dblClickEvent
  svgCanvas.mouseUpEvent = mouseUpEvent
  svgCanvas.mouseOutEvent = mouseOutEvent
  svgCanvas.windowMouseDownEvent = windowMouseDownEvent
  svgCanvas.windowMouseUpEvent = windowMouseUpEvent
  svgCanvas.finishDrag = finishDrag
  svgCanvas.letGo = letGo
  svgCanvas.finishNewElements = finishNewElements
  svgCanvas.DOMMouseScrollEvent = DOMMouseScrollEvent
}

/**
 * Update the rubber-band selection box to span the screen-space rectangle with
 * corners (x0,y0) and (x1,y1). Callers pass screen coords; multiselect and zoom
 * modes derive RStart differently (multiselect pre-converts it to screen at
 * mousedown), so their `* zoom` usage differs by design — not a zoom bug.
 */
const drawRubberBox = (x0: number, y0: number, x1: number, y1: number): void => {
  assignAttributes(svgCanvas.getRubberBox()!, {
    x: Math.min(x0, x1),
    y: Math.min(y0, y1),
    width: Math.abs(x1 - x0),
    height: Math.abs(y1 - y0)
  }, 100)
}

/** Flatten an element's transform list into a single equivalent matrix transform. */
const consolidateTransformList = (tlist: SVGTransformList): void => {
  const consolidatedMatrix = transformListToTransform(tlist).matrix
  while (tlist.numberOfItems > 0) {
    tlist.removeItem(0)
  }
  const newTransform = svgCanvas.getSvgRoot().createSVGTransform()
  newTransform.setMatrix(consolidatedMatrix)
  tlist.appendItem(newTransform)
}

const isGroup = ({ tagName }: Element): boolean => tagName === 'g' || tagName === 'a'

/**
 * Readies an element for the first move of a drag: keeps its transform for undo, then merges a list
 * of several into one matrix, for the drag to put its own in front. Groups keep their list.
 */
const startDragging = (elem: Element): SVGTransformList | undefined => {
  svgCanvas.dragStartTransforms ??= new Map()
  svgCanvas.dragStartTransforms.set(elem, elem.getAttribute('transform') ?? '')
  const tlist = getTransformList(elem)
  if (tlist && tlist.numberOfItems > 1 && !isGroup(elem)) {
    consolidateTransformList(tlist)
  }
  return tlist
}

/** Readies an element for the first move of a resize, with three transforms for each move to replace. */
const startResizing = (elem: Element): void => {
  const angle = getRotationAngle(elem)
  const tlist = startDragging(elem)
  if (!tlist) { return }
  const isTurned = getRotationAngle(elem) !== 0
  if (angle && !isTurned) {
    // The matrix has taken the rotation in, so the shape is stretched along the axes of the drawing:
    // from the upright box around it, and by the grip that is where the pressed one was.
    svgCanvas.selectorManager.requestSelector(elem)!.resize()
    const mode = svgCanvas.getCurrentResizeMode()
    const steps = Math.round(angle / 45) + GRIPS.length
    svgCanvas.setCurrentResizeMode(GRIPS[(GRIPS.indexOf(mode) + steps) % GRIPS.length] ?? mode)
  }

  // Groups and matrices are stretched right behind the shown rotation, as the selection box is turned
  // by it. Any other shape is stretched along its own sides, so that it can take the new size itself.
  resizeIndex = tlist.numberOfItems
  if (isGroup(elem) || hasMatrixTransform(tlist)) {
    resizeIndex = 0
    if (isTurned) {
      while (tlist.getItem(resizeIndex).type !== SVGTransform.SVG_TRANSFORM_ROTATE) { resizeIndex++ }
      resizeIndex++
    }
  }
  const box = getBBox(elem)
  const behind = resizeIndex < tlist.numberOfItems
    ? transformListToTransform(tlist, resizeIndex).matrix
    : svgCanvas.getSvgRoot().createSVGMatrix()
  const { x, y, width, height } = transformBox(box?.x ?? 0, box?.y ?? 0, box?.width ?? 0, box?.height ?? 0, behind).aabox
  svgCanvas.setInitBbox({ x, y, width, height })

  // three dummy transforms, so that we can translate,scale,translate in mousemove
  for (let i = 0; i < 3; i++) {
    const xform = svgCanvas.getSvgRoot().createSVGTransform()
    if (resizeIndex < tlist.numberOfItems) {
      tlist.insertItemBefore(xform, resizeIndex)
    } else {
      tlist.appendItem(xform)
    }
  }
}

/**
 * Where a pulled side goes with snapping on, along the axis that it is pulled along. A side that runs
 * along the grid goes to a line of it. For any other, the size of the shape goes to whole steps of the
 * grid. `across` is the side that stays, and `frame` leads from the axes to the drawing.
 */
const snapSide = (side: number, across: number, axis: 'x' | 'y', frame: SVGMatrix): number => {
  const { a, b, c, d } = frame
  // Where one unit along the axis leads in the drawing, and where the side itself runs
  const [way, run] = axis === 'x' ? [[a, b], [c, d]] as const : [[c, d], [a, b]] as const
  const length = Math.hypot(...way)
  const isLevel = Math.abs(run[1]) < 1e-6
  let snapped: number
  let step = getSnappingDistance() / length
  if (isLevel || Math.abs(run[0]) < 1e-6) {
    const { x, y } = axis === 'x' ? transformPoint(side, 0, frame) : transformPoint(0, side, frame)
    const [place, factor] = isLevel ? [y, way[1]] : [x, way[0]]
    snapped = side + (snapToGrid(place) - place) / factor
    step = getSnappingDistance() / Math.abs(factor)
  } else {
    snapped = across + snapToGrid((side - across) * length) / length
  }
  // The grid does not take the size away, nor turn the shape over.
  const direction = Math.sign(side - across) || 1
  return (snapped - across) * direction > 1e-6 ? snapped : snapped + direction * step
}

const getBsplinePoint = (t: number): { x: number; y: number } => {
  const spline = { x: 0, y: 0 }
  const p0 = { x: svgCanvas.getControlPoint2('x'), y: svgCanvas.getControlPoint2('y') }
  const p1 = { x: svgCanvas.getControlPoint1('x'), y: svgCanvas.getControlPoint1('y') }
  const p2 = { x: svgCanvas.getStart('x'), y: svgCanvas.getStart('y') }
  const p3 = { x: svgCanvas.getEnd('x'), y: svgCanvas.getEnd('y') }
  const S = 1.0 / 6.0
  const t2 = t * t
  const t3 = t2 * t

  // Matrix for cubic B-spline calculation. Typed as tuple-of-tuples so
  // noUncheckedIndexedAccess does not widen element types to number | undefined.
  const m: readonly [
    readonly [number, number, number, number],
    readonly [number, number, number, number],
    readonly [number, number, number, number],
    readonly [number, number, number, number]
  ] = [
    [-1, 3, -3, 1],
    [3, -6, 3, 0],
    [-3, 0, 3, 0],
    [1, 4, 1, 0]
  ] as const

  spline.x = S * (
    (p0.x * m[0][0] + p1.x * m[0][1] + p2.x * m[0][2] + p3.x * m[0][3]) * t3 +
    (p0.x * m[1][0] + p1.x * m[1][1] + p2.x * m[1][2] + p3.x * m[1][3]) * t2 +
    (p0.x * m[2][0] + p1.x * m[2][1] + p2.x * m[2][2] + p3.x * m[2][3]) * t +
    (p0.x * m[3][0] + p1.x * m[3][1] + p2.x * m[3][2] + p3.x * m[3][3])
  )
  spline.y = S * (
    (p0.y * m[0][0] + p1.y * m[0][1] + p2.y * m[0][2] + p3.y * m[0][3]) * t3 +
    (p0.y * m[1][0] + p1.y * m[1][1] + p2.y * m[1][2] + p3.y * m[1][3]) * t2 +
    (p0.y * m[2][0] + p1.y * m[2][1] + p2.y * m[2][2] + p3.y * m[2][3]) * t +
    (p0.y * m[3][0] + p1.y * m[3][1] + p2.y * m[3][2] + p3.y * m[3][3])
  )

  return {
    x: spline.x,
    y: spline.y
  }
}

// update the dummy transform in our transform list
// to be a translate. We need to check if there was a transformation
// to avoid loosing it
const updateTransformList = (svgRoot: SVGSVGElement, element: Element, dx: number, dy: number): void => {
  const xform = svgRoot.createSVGTransform()
  xform.setTranslate(dx, dy)
  const tlist = getTransformList(element)
  if (!tlist) { return }
  if (tlist.numberOfItems) {
    const firstItem = tlist.getItem(0)
    if (firstItem.type === SVGTransform.SVG_TRANSFORM_TRANSLATE) {
      tlist.replaceItem(xform, 0)
    } else {
      tlist.insertItemBefore(xform, 0)
    }
  } else {
    tlist.appendItem(xform)
  }
}

/** Shared freehand path B-spline logic used by fhellipse, fhrect, and fhpath modes. */
const applyFhPathLogic = (shape: SVGPolylineElement, realX: number, realY: number): void => {
  svgCanvas.setEnd('x', realX)
  svgCanvas.setEnd('y', realY)
  if (svgCanvas.getControlPoint2('x') && svgCanvas.getControlPoint2('y')) {
    for (let i = 0; i < svgCanvas.getStepCount() - 1; i++) {
      svgCanvas.setParameter(i / svgCanvas.getStepCount())
      svgCanvas.setNextParameter((i + 1) / svgCanvas.getStepCount())
      svgCanvas.setBSpline(getBsplinePoint(svgCanvas.getNextParameter()))
      svgCanvas.setNextPos({ x: svgCanvas.getBSpline('x'), y: svgCanvas.getBSpline('y') })
      svgCanvas.setBSpline(getBsplinePoint(svgCanvas.getParameter()))
      svgCanvas.setSumDistance(
        svgCanvas.getSumDistance() + Math.sqrt((svgCanvas.getNextPos('x') -
          svgCanvas.getBSpline('x')) * (svgCanvas.getNextPos('x') -
            svgCanvas.getBSpline('x')) + (svgCanvas.getNextPos('y') -
              svgCanvas.getBSpline('y')) * (svgCanvas.getNextPos('y') - svgCanvas.getBSpline('y')))
      )
      if (svgCanvas.getSumDistance() > svgCanvas.getThreSholdDist()) {
        svgCanvas.setSumDistance(svgCanvas.getSumDistance() - svgCanvas.getThreSholdDist())

        // Faster than completely re-writing the points attribute.
        // The list takes only points that the drawing makes, and no DOMPoint.
        const point = svgCanvas.getSvgRoot().createSVGPoint()
        point.x = svgCanvas.getBSpline('x')
        point.y = svgCanvas.getBSpline('y')
        shape.points.appendItem(point)
      }
    }
  }
  svgCanvas.setControlPoint2('x', svgCanvas.getControlPoint1('x'))
  svgCanvas.setControlPoint2('y', svgCanvas.getControlPoint1('y'))
  svgCanvas.setControlPoint1('x', svgCanvas.getStart('x'))
  svgCanvas.setControlPoint1('y', svgCanvas.getStart('y'))
  svgCanvas.setStart({ x: svgCanvas.getEnd('x'), y: svgCanvas.getEnd('y') })
}

/**
 * @fires module:svgcanvas.SvgCanvas#event:transition
 * @fires module:svgcanvas.SvgCanvas#event:ext_mouseMove
 */
const mouseMoveEvent = (evt: MouseEvent): void => {
  // if the mouse is move without dragging an element, just return.
  if (!svgCanvas.getStarted()) { return }
  if (pressNamesButtons && evt.buttons === 0 && DRAG_MODES.has(svgCanvas.getCurrentMode())) {
    // The button came up where no one heard it. The shape stays where it was dragged to.
    finishDrag()
    isReleaseDue = false
    return
  }
  if (evt.button === 1 || svgCanvas.spaceKey || svgCanvas.viewButton !== undefined) { return }
  lastMouse = evt

  svgCanvas.textActions.init()

  evt.preventDefault()

  const selectedElements = svgCanvas.getSelectedElements()
  const zoom = svgCanvas.getZoom()
  const svgRoot = svgCanvas.getSvgRoot()
  const selected = selectedElements[0]

  let i: number
  let xya: { x: number; y: number; a: number }
  let cx: number
  let cy: number
  let dx: number | undefined
  let dy: number | undefined
  let len: number
  let angle: number
  let box: { x: number; y: number; width: number; height: number } | null

  const pt = transformPoint(evt.clientX, evt.clientY, svgCanvas.getRootSctm()!)
  const mouseX = pt.x * zoom
  const mouseY = pt.y * zoom
  // shape may be null during certain creation modes; pre-existing code
  // accesses it without null checks — preserved as-is, use non-null assertion at call sites.
  const shape = getElement(svgCanvas.getId()) as Element

  let realX = mouseX / zoom
  let x = realX
  let realY = mouseY / zoom
  let y = realY

  if (svgCanvas.getCurConfig().gridSnapping) {
    x = snapToGrid(x)
    y = snapToGrid(y)
  }

  let tlist
  switch (svgCanvas.getCurrentMode()) {
    case 'select': {
      if (!selected) { break }
      dx = x - svgCanvas.getStartX()!
      dy = y - svgCanvas.getStartY()!
      if (svgCanvas.getCurConfig().gridSnapping) {
        dx = snapToGrid(dx)
        dy = snapToGrid(dy)
      }

      // Enable moving selection only if mouse has been moved at least 4 px in any direction
      // This prevents objects from being accidentally moved when (initially) selected
      const deltaThreshold = 4
      if (!svgCanvas.dragStartTransforms &&
        Math.abs(dx) <= deltaThreshold && Math.abs(dy) <= deltaThreshold) { break }
      isBackAtStart = dx === 0 && dy === 0

      // Cache each element's local bbox at drag start: it is invariant under the
      // translate applied while dragging, so the selector can be resized from it
      // without a getBBox re-measure on every move (audit #29 perf #72).
      const startBBoxes = (svgCanvas.dragStartBBoxes ??= new Map())
      // we temporarily use a translate on the element(s) being dragged
      // this transform is removed upon mousing up and the element is
      // relocated to the new location
      for (const elem of selectedElements) {
        if (!elem) { continue }
        // Every move looks for new elements, as code can select more of them in mid-drag.
        if (!svgCanvas.dragStartTransforms?.has(elem)) {
          const startBBox = getBBox(elem)
          if (startBBox) { startBBoxes.set(elem, startBBox) }
          const slist = startDragging(elem)
          if (slist?.numberOfItems) {
            slist.insertItemBefore(svgRoot.createSVGTransform(), 0)
          } else {
            slist?.appendItem(svgRoot.createSVGTransform())
          }
        }
        updateTransformList(svgRoot, elem, dx, dy)
        // update our internal bbox that we're tracking while dragging
        svgCanvas.selectorManager.requestSelector(elem)!.resize(startBBoxes.get(elem))
      }
      svgCanvas.call('transition', selectedElements)
      break
    }
    case 'multiselect': {
      realX *= zoom
      realY *= zoom
      // RStartX/Y were already converted to screen coords at mousedown for
      // multiselect, so (unlike the zoom-mode block) no extra * zoom here.
      drawRubberBox(svgCanvas.getRStartX()!, svgCanvas.getRStartY()!, realX, realY)

      // for each selected:
      // - if newList contains selected, do nothing
      // - if newList doesn't contain selected, remove it from selected
      // - for any newList that was not in selectedElements, add it to selected
      const elemsToRemove = selectedElements.slice(); const elemsToAdd: Element[] = []
      const newList = svgCanvas.getIntersectionList() ?? []

      // For every element in the intersection, add if not present in selectedElements.
      len = newList.length
      for (i = 0; i < len; ++i) {
        const intElem = newList[i]
        if (!intElem) continue
        // Found an element that was not selected before, so we should add it.
        if (!selectedElements.includes(intElem)) {
          elemsToAdd.push(intElem)
        }
        // Found an element that was already selected, so we shouldn't remove it.
        const foundInd = elemsToRemove.indexOf(intElem)
        if (foundInd !== -1) {
          elemsToRemove.splice(foundInd, 1)
        }
      }

      if (elemsToRemove.length > 0) {
        svgCanvas.removeFromSelection(elemsToRemove as Element[])
      }

      if (elemsToAdd.length > 0) {
        svgCanvas.addToSelection(elemsToAdd)
      }

      break
    }
    case 'resize': {
      // we track the resize bounding box and translate/scale the selected element
      // while the mouse is down, when mouse goes up, we use this to recalculate
      // the shape's coordinates
      tlist = getTransformList(selected!)
      if (!tlist) { break }
      if (!svgCanvas.dragStartTransforms?.has(selected!)) {
        if (x === svgCanvas.getStartX() && y === svgCanvas.getStartY()) { break }
        startResizing(selected!)
      }
      const { x: left, y: top, width, height } = svgCanvas.getInitBbox() as { x: number; y: number; width: number; height: number }
      const mode = svgCanvas.getCurrentResizeMode()
      dx = realX - svgCanvas.getRStartX()!
      dy = realY - svgCanvas.getRStartY()!
      const isSnapping = svgCanvas.getCurConfig().gridSnapping && (dx !== 0 || dy !== 0)

      // The axes that the shape is stretched along, and the way of the mouse along them. A group around the
      // shape has a transform of its own only where opening it could not move that into the shapes.
      const frame = matrixMultiply(
        getParentMatrix(selected!),
        resizeIndex ? transformListToTransform(tlist, 0, resizeIndex - 1).matrix : svgRoot.createSVGMatrix()
      )
      const { a, b, c, d } = frame.inverse()
      const pull = { x: a * dx + c * dy, y: b * dx + d * dy }

      /** The side that stays, and how many times the old size the shape has along this axis. */
      const stretch = (axis: 'x' | 'y', start: number, size: number, atStart: boolean, atEnd: boolean): { across: number, factor: number } => {
        const across = atStart ? start + size : start
        if (!size || (!atStart && !atEnd)) { return { across, factor: 1 } }
        const old = atStart ? start : start + size
        const side = isSnapping ? snapSide(old + pull[axis], across, axis, frame) : old + pull[axis]
        return { across, factor: (side - across) / (old - across) }
      }
      const { across: acrossX, factor: factorX } = stretch('x', left, width, mode.includes('w'), mode.includes('e'))
      const { across: acrossY, factor: factorY } = stretch('y', top, height, mode.includes('n'), mode.includes('s'))
      let [sx, sy] = [factorX, factorY]

      // update the transform list with translate,scale,translate
      const translateOrigin = svgRoot.createSVGTransform()
      const scale = svgRoot.createSVGTransform()
      const translateBack = svgRoot.createSVGTransform()

      translateOrigin.setTranslate(-acrossX, -acrossY)
      // For images, we maintain aspect ratio by default and relax when shift pressed
      const maintainAspectRatio = (selected!.tagName !== 'image' && evt.shiftKey) || (selected!.tagName === 'image' && !evt.shiftKey)
      if (maintainAspectRatio) {
        if (sx === 1) {
          sx = sy
        } else { sy = sx }
      }
      scale.setScale(sx, sy)
      isBackAtStart = sx === 1 && sy === 1

      translateBack.setTranslate(acrossX, acrossY)
      tlist.replaceItem(translateOrigin, resizeIndex + 2)
      tlist.replaceItem(scale, resizeIndex + 1)
      tlist.replaceItem(translateBack, resizeIndex)

      svgCanvas.selectorManager.requestSelector(selected!)!.resize()
      svgCanvas.call('transition', selectedElements)

      break
    }
    case 'zoom': {
      realX *= zoom
      realY *= zoom
      drawRubberBox(svgCanvas.getRStartX()! * zoom, svgCanvas.getRStartY()! * zoom, realX, realY)
      break
    }
    case 'text': {
      assignAttributes(shape, {
        x,
        y
      }, 1000)
      break
    }
    case 'line': {
      if (svgCanvas.getCurConfig().gridSnapping) {
        x = snapToGrid(x)
        y = snapToGrid(y)
      }

      let x2 = x
      let y2 = y

      if (evt.shiftKey) {
        xya = snapToAngle(svgCanvas.getStartX()!, svgCanvas.getStartY()!, x2, y2)
        x2 = xya.x
        y2 = xya.y
      }

      shape.setAttribute('x2', String(x2))
      shape.setAttribute('y2', String(y2))
      break
    }
    case 'foreign': // fall through — foreign-insert mode sizes its foreignObject like a rect
    case 'foreignObject': // fall through
    case 'square':
    case 'rect':
    case 'image': {
      // For images, we maintain aspect ratio by default and relax when shift pressed
      const maintainAspectRatio = (svgCanvas.getCurrentMode() === 'square') ||
        (svgCanvas.getCurrentMode() === 'image' && !evt.shiftKey) ||
        (svgCanvas.getCurrentMode() !== 'image' && evt.shiftKey)

      let
        w = Math.abs(x - svgCanvas.getStartX()!)
      let h = Math.abs(y - svgCanvas.getStartY()!)
      let newX: number; let newY: number
      if (maintainAspectRatio) {
        w = h = Math.max(w, h)
        newX = svgCanvas.getStartX()! < x ? svgCanvas.getStartX()! : svgCanvas.getStartX()! - w
        newY = svgCanvas.getStartY()! < y ? svgCanvas.getStartY()! : svgCanvas.getStartY()! - h
      } else {
        newX = Math.min(svgCanvas.getStartX()!, x)
        newY = Math.min(svgCanvas.getStartY()!, y)
      }

      if (svgCanvas.getCurConfig().gridSnapping) {
        w = snapToGrid(w)
        h = snapToGrid(h)
        newX = snapToGrid(newX)
        newY = snapToGrid(newY)
      }

      assignAttributes(shape, {
        width: w,
        height: h,
        x: newX,
        y: newY
      }, 1000)

      break
    }
    case 'circle': {
      cx = Number(shape.getAttribute('cx'))
      cy = Number(shape.getAttribute('cy'))
      let rad = Math.sqrt((x - cx) * (x - cx) + (y - cy) * (y - cy))
      if (svgCanvas.getCurConfig().gridSnapping) {
        rad = snapToGrid(rad)
      }
      shape.setAttribute('r', String(rad))
      break
    }
    case 'ellipse': {
      cx = Number(shape.getAttribute('cx'))
      cy = Number(shape.getAttribute('cy'))
      if (svgCanvas.getCurConfig().gridSnapping) {
        x = snapToGrid(x)
        cx = snapToGrid(cx)
        y = snapToGrid(y)
        cy = snapToGrid(cy)
      }
      shape.setAttribute('rx', String(Math.abs(x - cx)))
      const ry = Math.abs(evt.shiftKey ? (x - cx) : (y - cy))
      shape.setAttribute('ry', String(ry))
      break
    }
    case 'fhellipse':
    case 'fhrect':
      svgCanvas.setFreehand('minx', Math.min(realX, svgCanvas.getFreehand('minx')!))
      svgCanvas.setFreehand('maxx', Math.max(realX, svgCanvas.getFreehand('maxx')!))
      svgCanvas.setFreehand('miny', Math.min(realY, svgCanvas.getFreehand('miny')!))
      svgCanvas.setFreehand('maxy', Math.max(realY, svgCanvas.getFreehand('maxy')!))
      applyFhPathLogic(shape as SVGPolylineElement, realX, realY)
      break
    case 'fhpath': {
      applyFhPathLogic(shape as SVGPolylineElement, realX, realY)
      break
    }
    case 'path': // fall through
    case 'pathedit': {
      x *= zoom
      y *= zoom

      if (svgCanvas.getCurConfig().gridSnapping) {
        x = snapToGrid(x)
        y = snapToGrid(y)
        svgCanvas.setStartX(snapToGrid(svgCanvas.getStartX()!))
        svgCanvas.setStartY(snapToGrid(svgCanvas.getStartY()!))
      }
      if (evt.shiftKey) {
        const path = pathModule.getPath()
        let x1: number; let y1: number
        if (path) {
          x1 = path.dragging ? path.dragging[0] : svgCanvas.getStartX()!
          y1 = path.dragging ? path.dragging[1] : svgCanvas.getStartY()!
        } else {
          x1 = svgCanvas.getStartX()!
          y1 = svgCanvas.getStartY()!
        }
        xya = snapToAngle(x1, y1, x, y);
        ({ x, y } = xya)
      }

      if (svgCanvas.getRubberBox()!.getAttribute('display') !== 'none') {
        realX *= zoom
        realY *= zoom
        drawRubberBox(svgCanvas.getRStartX()! * zoom, svgCanvas.getRStartY()! * zoom, realX, realY)
      }
      svgCanvas.pathActions.mouseMove(x, y)

      break
    }
    case 'textedit': {
      x *= zoom
      y *= zoom
      svgCanvas.textActions.mouseMove(mouseX, mouseY)

      break
    }
    case 'rotate': {
      if (!svgCanvas.dragStartTransforms) {
        if (x === svgCanvas.getStartX() && y === svgCanvas.getStartY()) { break }
        svgCanvas.dragStartTransforms = new Map([[selected!, selected!.getAttribute('transform') ?? '']])
      }
      box = getBBox(selected!)
      if (!box) { break }
      cx = box.x + box.width / 2
      cy = box.y + box.height / 2
      const m = getMatrix(selected!)
      const center = transformPoint(cx, cy, m)
      cx = center.x
      cy = center.y
      angle = ((Math.atan2(cy - y, cx - x) * (180 / Math.PI)) - 90) % 360
      if (svgCanvas.getCurConfig().gridSnapping) {
        angle = snapToGrid(angle)
      }
      if (evt.shiftKey) { // restrict rotations to nice angles (WRS)
        const snap = 45
        angle = Math.round(angle / snap) * snap
      }

      svgCanvas.setRotationAngle(angle < -180 ? (360 + angle) : angle, true)
      svgCanvas.call('transition', selectedElements)
      break
    }
    default:
      // A mode can be defined by an extenstion
      break
  }

  /**
  * The mouse has moved on the canvas area.
  * @event module:svgcanvas.SvgCanvas#event:ext_mouseMove
  * @property {MouseEvent} event The event object
  * @property {Float} mouse_x x coordinate on canvas
  * @property {Float} mouse_y y coordinate on canvas
  * @property {Element} selected Refers to the first selected element
  */
  svgCanvas.runExtensions({
    action: 'mouseMove',
    vars: { event: evt, mouse_x: mouseX, mouse_y: mouseY, selected }
  })
} // mouseMove()

/** Hands the canvas a copy of an event that ends a drag, as if the button came up on it. */
const releaseOnCanvas = (evt: MouseEvent): void => {
  const event = new MouseEvent('mouseup', {
    bubbles: true,
    cancelable: true,
    clientX: evt?.clientX ?? 0,
    clientY: evt?.clientY ?? 0,
    button: evt?.button ?? 0,
    buttons: evt?.buttons ?? 0,
    altKey: evt?.altKey ?? false,
    ctrlKey: evt?.ctrlKey ?? false,
    metaKey: evt?.metaKey ?? false,
    shiftKey: evt?.shiftKey ?? false
  })
  svgCanvas.getContainer().dispatchEvent(event)
}

const mouseOutEvent = (evt: MouseEvent): void => {
  // Who moves the view can leave the canvas, and come back.
  if (svgCanvas.viewButton !== undefined) { return }
  if (svgCanvas.getCurrentMode() !== 'select' && svgCanvas.getStarted()) {
    releaseOnCanvas(evt)
    // The button is still down. Where it comes up, that is no click.
    if (!svgCanvas.getStarted()) { isReleaseDue = (evt.buttons & 1) === 1 }
  }
}

/**
 * Ends the drag that may still be running at a press, wherever it lands: its release was not heard,
 * or this is a second button. Runs on the window in the capture phase, so ahead of the canvas.
 */
const windowMouseDownEvent = (evt: MouseEvent): void => {
  finishDrag()
  if (evt.button === 0) { isReleaseDue = false }
}

/**
 * Ends a move whose button comes up outside the canvas. Unlike every other drag, a move does not end
 * at the edge of the canvas. Runs on the window in the capture phase, so ahead of any panel.
 */
const windowMouseUpEvent = (evt: MouseEvent): void => {
  if (evt.button !== 0) { return }
  const endsMove = svgCanvas.getCurrentMode() === 'select' && svgCanvas.getStarted()
  if (!endsMove && !isReleaseDue) { return }
  isReleaseDue = false
  // The canvas hears its own releases, the copy below included.
  if (evt.composedPath().includes(svgCanvas.getContainer())) { return }
  // Only the copy goes on: a layer name, for one, would take the release for a click.
  evt.stopPropagation()
  releaseOnCanvas(evt)
}

/** Apply stroke/fill properties from the selected element. Text also gets font props. */
const applySelectedElemProps = (selected: Element): void => {
  switch (selected.tagName) {
    case 'g':
    case 'use':
    case 'image':
    case 'foreignObject':
      break
    case 'text':
      svgCanvas.setCurText('font_size', selected.getAttribute('font-size'))
      svgCanvas.setCurText('font_family', selected.getAttribute('font-family'))
      svgCanvas.setCurProperties('fill', selected.getAttribute('fill'))
      svgCanvas.setCurProperties('fill_opacity', selected.getAttribute('fill-opacity'))
      svgCanvas.setCurProperties('stroke', selected.getAttribute('stroke'))
      svgCanvas.setCurProperties('stroke_opacity', selected.getAttribute('stroke-opacity'))
      svgCanvas.setCurProperties('stroke_width', selected.getAttribute('stroke-width'))
      svgCanvas.setCurProperties('stroke_dasharray', selected.getAttribute('stroke-dasharray'))
      svgCanvas.setCurProperties('stroke_linejoin', selected.getAttribute('stroke-linejoin'))
      svgCanvas.setCurProperties('stroke_linecap', selected.getAttribute('stroke-linecap'))
      break
    default:
      svgCanvas.setCurProperties('fill', selected.getAttribute('fill'))
      svgCanvas.setCurProperties('fill_opacity', selected.getAttribute('fill-opacity'))
      svgCanvas.setCurProperties('stroke', selected.getAttribute('stroke'))
      svgCanvas.setCurProperties('stroke_opacity', selected.getAttribute('stroke-opacity'))
      svgCanvas.setCurProperties('stroke_width', selected.getAttribute('stroke-width'))
      svgCanvas.setCurProperties('stroke_dasharray', selected.getAttribute('stroke-dasharray'))
      svgCanvas.setCurProperties('stroke_linejoin', selected.getAttribute('stroke-linejoin'))
      svgCanvas.setCurProperties('stroke_linecap', selected.getAttribute('stroke-linecap'))
  }
}

/** Records the move or resize of every element that was dragged, as one undo step. */
const recordDrag = (startTransforms: Map<Element, string>, isMove: boolean): void => {
  // Create a single batch command for all moved elements
  const batchCmd = new BatchCommand('position')

  for (const [elem, oldTransform] of startTransforms) {
    if (!elem.isConnected) { continue }
    const tlist = getTransformList(elem)
    if (!tlist || tlist.numberOfItems === 0) { continue }

    // Check if the first transform is a translate (the drag transform we added)
    const firstTransform = tlist.getItem(0)
    const hasDragTranslate = firstTransform.type === SVGTransform.SVG_TRANSFORM_TRANSLATE

    // For groups, we always consolidate the transforms (recalculateDimensions returns null for groups)

    // If element has 2+ transforms, or is a group with a drag translate, consolidate
    if (hasDragTranslate && (tlist.numberOfItems > 1 || isGroup(elem))) {
      consolidateTransformList(tlist)

      // Record the transform change for undo
      batchCmd.addSubCommand(new ChangeElementCommand(elem, { transform: oldTransform }))
      continue
    }

    // For non-group elements with simple transforms, try recalculateDimensions
    // It records the start transform as the one undo restores.
    svgCanvas.setStartTransform(oldTransform)
    const cmd = svgCanvas.recalculateDimensions(elem, isMove)
    if (cmd) {
      batchCmd.addSubCommand(cmd)
    } else {
      // recalculateDimensions returned null
      // Check if the transform actually changed and record it manually
      const newTransform = elem.getAttribute('transform') || ''
      if (newTransform !== oldTransform) {
        batchCmd.addSubCommand(new ChangeElementCommand(elem, { transform: oldTransform }))
      }
    }
  }

  // A connector line has no transform any more, but it can have been drawn anew between its shapes.
  const isLine = [...startTransforms.keys()].some(isConnector)
  if (isLine || !batchCmd.isEmpty()) {
    svgCanvas.addCommandToHistory(batchCmd)
  } else {
    svgCanvas.runExtensions({ action: 'noUndoStep' })
  }
  if (!batchCmd.isEmpty()) {
    svgCanvas.call('changed', [...startTransforms.keys()].filter(elem => elem.isConnected))
  }
}

/** Gives every element that was dragged the transform it had before. */
const undoDrag = (startTransforms: Map<Element, string>): void => {
  for (const [elem, transform] of startTransforms) {
    if (transform) {
      elem.setAttribute('transform', transform)
    } else {
      elem.removeAttribute('transform')
    }
  }
}

/** Whether the button came up on the very point it was pressed on. */
const isReleasedAtPress = (evt: MouseEvent): boolean => {
  const { x, y } = transformPoint(evt.clientX, evt.clientY, svgCanvas.getRootSctm()!)
  // The press went through the zoom and back, which leaves a rounding error.
  return Math.abs(x - svgCanvas.getRStartX()!) < 1e-6 && Math.abs(y - svgCanvas.getRStartY()!) < 1e-6
}

/**
 * Ends a move, a resize or a rubber band: apply the single element's props + grips, commit what was
 * dragged into history (or handle a no-move path-select / shift-deselect), then strip the
 * non-scaling-stroke style.
 */
const finishSelecting = (release: MouseEvent | undefined, justSelected: Element | null, isMove: boolean): void => {
  const selectedElements = svgCanvas.getSelectedElements()
  const [selected] = selectedElements
  // if we only have one selected element
  if (selected && !selectedElements[1]) {
    // set our current stroke/fill properties to the element's
    applySelectedElemProps(selected)
    svgCanvas.selectorManager.requestSelector(selected)!.showGrips(true)
  }

  // Set by the first move of a drag. A click has none, and changes no transform.
  const startTransforms = svgCanvas.dragStartTransforms
  if (startTransforms) {
    if (isBackAtStart) {
      undoDrag(startTransforms)
      svgCanvas.call('transition', selectedElements)
    } else {
      recordDrag(startTransforms, isMove)
    }
    for (const elem of selectedElements) {
      if (!elem) { break }
      svgCanvas.selectorManager.requestSelector(elem)!.resize()
    }
  }
  if (!selected) { return }

  // no change in position/size, so maybe we should move to pathedit
  if (release && (!startTransforms || isBackAtStart) && isReleasedAtPress(release)) {
    const t = release.target
    if (selected.nodeName === 'path' && !selectedElements[1]) {
      svgCanvas.pathActions.select(selected)
      // if it was a path
      // else, if it was selected and this is a shift-click, remove it from selection
    } else if (release.shiftKey && justSelected !== t) {
      svgCanvas.removeFromSelection([t as Element])
    }
  }

  // Remove non-scaling stroke
  selected.removeAttribute('style')

  // we don't remove the style elements for contents of foreignObjects
  // because that is a valid way to style them
  if (selected.localName === 'foreignObject') {
    walkTree(selected, (el) => {
      (el as HTMLElement).style.removeProperty('pointer-events')
    })
  } else {
    walkTree(selected, (el) => {
      el.removeAttribute('style')
    })
  }
}

/** Ends a turn by the grip. One that turned nothing leaves the element alone. */
const finishRotating = (): void => {
  const batchCmd = svgCanvas.undoMgr.finishUndoableChange()
  if (batchCmd.isEmpty()) { return }
  // perform recalculation to weed out any stray identity transforms that might get stuck
  for (const elem of svgCanvas.dragStartTransforms?.keys() ?? []) {
    const cmd = elem.isConnected && svgCanvas.recalculateDimensions(elem)
    if (cmd) { batchCmd.addSubCommand(cmd) }
  }
  svgCanvas.addCommandToHistory(batchCmd)
  // Whoever hears of the change takes the elements in `dragStartTransforms` for moved, and not for turned.
  forgetDrag()
  svgCanvas.call('changed', svgCanvas.getSelectedElements())
}

/** Leaves nothing of a drag for the next one to take for its own. */
const forgetDrag = (): void => {
  isBackAtStart = false
  delete svgCanvas.dragStartTransforms
  delete svgCanvas.dragStartBBoxes
}

/** Ends the running drag of a selection, if any, where the last move took it, as one undo step. */
const endDrag = (release?: MouseEvent): void => {
  const mode = svgCanvas.getCurrentMode()
  if (!svgCanvas.getStarted() || !DRAG_MODES.has(mode)) { return }
  // First, so that nothing called from here can end the drag again.
  svgCanvas.setStarted(false)
  isReleaseDue = !release

  const justSelected = svgCanvas.getJustSelected()
  svgCanvas.setJustSelected(null)
  if (mode !== 'select') { svgCanvas.setCurrentMode('select') }
  if (mode === 'rotate') {
    finishRotating()
  } else {
    if (mode !== 'select' && svgCanvas.getRubberBox()) {
      svgCanvas.getRubberBox()!.setAttribute('display', 'none')
      svgCanvas.setCurBBoxes([])
    }
    finishSelecting(release, justSelected, mode === 'select')
  }
  forgetDrag()
}

/**
 * Ends the running drag of a selection, if any, without the release of its button: something else is
 * about to change the shapes, the selection or the tool, or the release will not be heard. The shapes
 * stay where the last move took them, as one undo step. Does nothing when no drag is running.
 */
const finishDrag = (): void => { endDrag() }

/**
 * Ends whatever the mouse is doing, where it was last, as if the button came up there. What needs a real
 * release does not happen: no zoom, and no dialog for a new HTML box or a new picture. The pen goes on.
 */
const letGo = (): void => {
  finishDrag()
  if (!svgCanvas.getStarted() || !lastMouse) { return }
  isLettingGo = true
  try {
    releaseOnCanvas(lastMouse)
  } finally {
    isLettingGo = false
  }
  // The button can still be down. Where it comes up, that is no click.
  isReleaseDue = (lastMouse.buttons & 1) === 1
}

/** Finishes the new shapes that still fade in, each with its undo step. */
const finishNewElements = (): void => {
  for (const finish of [...fading]) { finish(true) }
}

/**
 * The drawn element wasn't kept (too small / cancelled): release its id and
 * remove it, then — if the click landed on a real shape — switch to select mode
 * and select it (walking up through group / `<a>` wrappers first).
 */
const discardUnkeptElement = (element: Element, evt: MouseEvent): void => {
  svgCanvas.getCurrentDrawing().releaseId(svgCanvas.getId())
  element.remove()

  let t: EventTarget | null = evt.target

  // Walk up through groups and <a> link wrappers to the top-level group
  while ((t as Element | null)?.parentNode?.parentNode && (t as Element).parentNode?.parentNode instanceof Element && ['g', 'a'].includes(((t as Element).parentNode!.parentNode as Element).tagName)) {
    t = (t as Element).parentNode
  }
  // if we are not in the middle of creating a path, and we've clicked on some shape,
  // then go to Select mode.
  // WebKit returns <div> when the canvas is clicked, Firefox/Opera return <svg>
  //
  // Only adopt the click target if it belongs to the current editing context (the
  // active group, else the current layer). Without this membership check a click
  // that resolves to an element in another layer would select across the layer
  // boundary -- mirrors getMouseTarget's layer bounding (#76).
  const selectionContainer = svgCanvas.getCurrentGroup() ?? svgCanvas.getCurrentDrawing().getCurrentLayer()
  if ((svgCanvas.getCurrentMode() !== 'path' || !svgCanvas.getDrawnPath()) &&
    t &&
    selectionContainer?.contains(t as Element) &&
    ((t as Element).parentNode as Element)?.id !== 'selectorParentGroup' &&
    (t as Element).id !== 'svgcanvas' && (t as Element).id !== 'svgroot'
  ) {
    // switch into "select" mode if we've clicked on an element
    svgCanvas.setMode('select')
    svgCanvas.selectOnly([t as Element], true)
  }
}

/**
 * Finalize a freshly-created element that was kept: flag addedNew, run the fade-in
 * opacity animation (when applicable), and after it completes record the
 * InsertElementCommand, clean up the element, and (re)select it.
 */
const finalizeNewElement = (element: Element, evt: MouseEvent, useUnit: boolean): void => {
  /**
* @name module:svgcanvas.SvgCanvas#addedNew
*/
  svgCanvas.addedNew = true

  if (useUnit) { convertAttrs(element) }

  let aniDur = 0.2
  let cAni: SVGAnimateElement
  const curShape = svgCanvas.getStyle()
  const opacAni = svgCanvas.getOpacAni()
  if (typeof opacAni.beginElement === 'function' && Number.parseFloat(element.getAttribute('opacity') ?? '0') !== curShape.opacity) {
    cAni = opacAni.cloneNode(true) as SVGAnimateElement
    cAni.setAttribute('to', curShape.opacity)
    cAni.setAttribute('dur', String(aniDur))
    element.appendChild(cAni)
    try {
      // Fails in FF4 on foreignObject
      cAni.beginElement()
    } catch { /* Fails in FF4 on foreignObject — intentionally ignored */ }
  } else {
    aniDur = 0
  }

  // Ideally this would be done on the endEvent of the animation,
  // but that doesn't seem to be supported in Webkit
  // element is non-null here (we are in the `else if (element)` branch)
  const elementNonNull = element
  const finish = (isEarly: boolean): void => {
    const index = fading.indexOf(finish)
    // It was finished before the fade was over.
    if (index < 0) { return }
    fading.splice(index, 1)
    if (isEarly && elementNonNull.tagName === 'text' && !elementNonNull.textContent) {
      // Without a letter it is nothing yet. A step for it would take away what can be redone.
      svgCanvas.clearSelection()
      svgCanvas.getCurrentDrawing().releaseId(elementNonNull.id)
      elementNonNull.remove()
      return
    }
    if (cAni) { cAni.remove() }
    elementNonNull.setAttribute('opacity', curShape.opacity)
    elementNonNull.setAttribute('style', 'pointer-events:inherit')
    cleanupElement(elementNonNull)
    if (svgCanvas.getCurrentMode() === 'path') {
      svgCanvas.pathActions.toEditMode(elementNonNull)
    } else if (isEarly && svgCanvas.getCurrentMode() === 'image') {
      // To select a new picture is to ask for its address.
      svgCanvas.addedNew = false
    } else if (svgCanvas.getCurConfig().selectNew) {
      const modes = ['circle', 'ellipse', 'square', 'rect', 'fhpath', 'line', 'fhellipse', 'fhrect', 'star', 'polygon', 'shapelib']
      if (modes.indexOf(svgCanvas.getCurrentMode()) !== -1 && !evt.altKey) {
        svgCanvas.setMode('select')
      }
      svgCanvas.selectOnly([elementNonNull], true)
    }
    // we create the insert command that is stored on the stack
    // undo means to call cmd.unapply(), redo means to call cmd.apply()
    svgCanvas.addCommandToHistory(new InsertElementCommand(elementNonNull))
    svgCanvas.call('changed', [elementNonNull])
  }
  fading.push(finish)
  setTimeout(() => { finish(false) }, aniDur * 1000)
}

// - in create mode, the element's opacity is set properly, we create an InsertElementCommand
// and store it on the Undo stack
// - in move/resize mode, the element's attributes which were affected by the move/resize are
// identified, a ChangeElementCommand is created and stored on the stack for those attrs
// this is done in when we recalculate the selected dimensions()
/**
* @fires module:svgcanvas.SvgCanvas#event:zoomed
* @fires module:svgcanvas.SvgCanvas#event:changed
* @fires module:svgcanvas.SvgCanvas#event:ext_mouseUp
*/
const mouseUpEvent = (evt: MouseEvent): void => {
  evt.preventDefault()
  // Like its press, the release of the button that moves the view is not for the tool.
  if (evt.button === 2 || (svgCanvas.viewButton !== undefined && evt.button === svgCanvas.viewButton)) { return }
  if (!svgCanvas.getStarted()) { return }

  svgCanvas.textActions.init()

  const mode = svgCanvas.getCurrentMode()
  endDrag(evt)
  // Of these drags, extensions hear only of the end of a turn.
  if (mode !== 'rotate' && DRAG_MODES.has(mode)) { return }

  const zoom = svgCanvas.getZoom()

  svgCanvas.setJustSelected(null)

  const pt = transformPoint(evt.clientX, evt.clientY, svgCanvas.getRootSctm()!)
  const mouseX = pt.x * zoom
  const mouseY = pt.y * zoom
  const x = mouseX / zoom
  const y = mouseY / zoom

  let element = getElement(svgCanvas.getId())
  let keep = false

  const realX = x
  const realY = y

  // TODO: Make true when in multi-unit mode
  const useUnit = false // (svgCanvas.getCurConfig().baseUnit !== 'px');
  svgCanvas.setStarted(false)

  switch (mode) {
    case 'zoom': {
      svgCanvas.getRubberBox()!.setAttribute('display', 'none')
      if (isLettingGo) { return }
      const factor = evt.shiftKey ? 0.5 : 2
      svgCanvas.call('zoomed', {
        x: Math.min(svgCanvas.getRStartX()!, realX),
        y: Math.min(svgCanvas.getRStartY()!, realY),
        width: Math.abs(realX - svgCanvas.getRStartX()!),
        height: Math.abs(realY - svgCanvas.getRStartY()!),
        factor
      })
      return
    } case 'fhpath': {
      // Check that the path contains at least 2 points; a degenerate one-point path
      // causes problems.
      // Webkit ignores how we set the points attribute with commas and uses space
      // to separate all coordinates, see https://bugs.webkit.org/show_bug.cgi?id=29870
      svgCanvas.setSumDistance(0)
      svgCanvas.setControlPoint2('x', 0)
      svgCanvas.setControlPoint2('y', 0)
      svgCanvas.setControlPoint1('x', 0)
      svgCanvas.setControlPoint1('y', 0)
      svgCanvas.setStart({ x: 0, y: 0 })
      svgCanvas.setEnd('x', 0)
      svgCanvas.setEnd('y', 0)
      // element is non-null here; fhpath case is only reached during active
      // polyline drawing where element was created in mouseDownEvent.
      const coords = element!.getAttribute('points') ?? ''
      const commaIndex = coords.indexOf(',')
      keep = commaIndex >= 0 ? coords.includes(',', commaIndex + 1) : coords.includes(' ', coords.indexOf(' ') + 1)
      if (keep) {
        element = svgCanvas.pathActions.smoothPolylineIntoPath(element!)
      }
      break
    } case 'line': {
      const x1 = element!.getAttribute('x1')
      const y1 = element!.getAttribute('y1')
      const x2 = element!.getAttribute('x2')
      const y2 = element!.getAttribute('y2')
      keep = (x1 !== x2 || y1 !== y2)
    }
      break
    case 'foreign': {
      // A freshly drawn foreignObject (the HTML-authoring tool). If the user clicked
      // without dragging, give it a sensible default box so there's something to edit.
      // One that the editor lets go of has no content yet, so it goes.
      if (element && !isLettingGo) {
        if (Number(element.getAttribute('width')) < 2) { element.setAttribute('width', '240') }
        if (Number(element.getAttribute('height')) < 2) { element.setAttribute('height', '120') }
        // Notify the editor to open the HTML-authoring dialog for this new foreignObject.
        svgCanvas.call('foreignCreate', element)
        // Deliberately do NOT let the generic shape finalizer commit an
        // InsertElementCommand for this foreignObject: the box stays in the DOM but
        // out of history until the controller records the insert atomically on OK.
        // Cancel/empty-OK removes the box, so nothing is left to redo-resurrect.
        // (keep stays false + element is nulled so neither mouseUp finalize branch runs.)
        element = null
      }
      break
    }
    case 'foreignObject':
    case 'square':
    case 'rect':
    case 'image': {
      const width = element!.getAttribute('width')
      const height = element!.getAttribute('height')
      // Image should be kept regardless of size (use inherit dimensions later)
      const widthNum = Number(width)
      const heightNum = Number(height)
      keep = widthNum >= 1 || heightNum >= 1 || svgCanvas.getCurrentMode() === 'image'
    }
      break
    case 'circle':
      keep = (element!.getAttribute('r') !== '0')
      break
    case 'ellipse': {
      const rx = Number(element!.getAttribute('rx'))
      const ry = Number(element!.getAttribute('ry'))
      keep = (rx || ry) !== 0
    }
      break
    case 'fhellipse':
      if ((svgCanvas.getFreehand('maxx')! - svgCanvas.getFreehand('minx')!) > 0 &&
        (svgCanvas.getFreehand('maxy')! - svgCanvas.getFreehand('miny')!) > 0) {
        element = svgCanvas.addSVGElementsFromJson({
          element: 'ellipse',
          curStyles: true,
          attr: {
            cx: (svgCanvas.getFreehand('minx')! + svgCanvas.getFreehand('maxx')!) / 2,
            cy: (svgCanvas.getFreehand('miny')! + svgCanvas.getFreehand('maxy')!) / 2,
            rx: (svgCanvas.getFreehand('maxx')! - svgCanvas.getFreehand('minx')!) / 2,
            ry: (svgCanvas.getFreehand('maxy')! - svgCanvas.getFreehand('miny')!) / 2,
            id: svgCanvas.getId()
          }
        })
        svgCanvas.call('changed', [element])
        keep = true
      }
      break
    case 'fhrect':
      if ((svgCanvas.getFreehand('maxx')! - svgCanvas.getFreehand('minx')!) > 0 &&
        (svgCanvas.getFreehand('maxy')! - svgCanvas.getFreehand('miny')!) > 0) {
        element = svgCanvas.addSVGElementsFromJson({
          element: 'rect',
          curStyles: true,
          attr: {
            x: svgCanvas.getFreehand('minx')!,
            y: svgCanvas.getFreehand('miny')!,
            width: (svgCanvas.getFreehand('maxx')! - svgCanvas.getFreehand('minx')!),
            height: (svgCanvas.getFreehand('maxy')! - svgCanvas.getFreehand('miny')!),
            id: svgCanvas.getId()
          }
        })
        svgCanvas.call('changed', [element])
        keep = true
      }
      break
    case 'text':
      keep = true
      svgCanvas.selectOnly([element!])
      svgCanvas.textActions.start(element as SVGTextElement)
      break
    case 'path': {
      // set element to null here so that it is not removed nor finalized
      element = null
      // continue to be set to true so that mouseMove happens
      svgCanvas.setStarted(true)

      const res = svgCanvas.pathActions.mouseUp(evt, element as unknown as Element, mouseX, mouseY)
      if (res) {
        element = res.element
        keep = res.keep
      }
      break
    } case 'pathedit':
      keep = true
      element = null
      svgCanvas.pathActions.mouseUp(evt, element as unknown as Element, mouseX, mouseY)
      break
    case 'textedit':
      keep = false
      element = null
      svgCanvas.textActions.mouseUp(evt, mouseX, mouseY)
      break
    case 'rotate': // Ended above.
      keep = true
      element = null
      break
    default:
      // This could occur in an extension
      break
  }
  // Reset drag state after any mouseUp
  forgetDrag()

  /**
* The main (left) mouse button is released (anywhere).
* @event module:svgcanvas.SvgCanvas#event:ext_mouseUp
* @property {MouseEvent} event The event object
* @property {Float} mouse_x x coordinate on canvas
* @property {Float} mouse_y y coordinate on canvas
*/
  const extResult = svgCanvas.runExtensions({
    action: 'mouseUp',
    vars: { event: evt, mouse_x: mouseX, mouse_y: mouseY }
  })

  extResult.forEach((result: unknown) => {
    const r = result as { keep?: boolean; element?: Element; started?: boolean } | null
    if (r) {
      keep = r.keep || keep
      element = r.element ?? null
      svgCanvas.setStarted(r.started || svgCanvas.getStarted())
    }
  })

  if (!keep && element) {
    discardUnkeptElement(element, evt)
  } else if (element) {
    finalizeNewElement(element, evt, useUnit)
  }
  svgCanvas.setStartTransform(null)
}

const dblClickEvent = (evt: MouseEvent): void => {
  const evtTarget = evt.target
  const parent = (evtTarget as Element).parentNode as Element | null

  const mouseTarget = svgCanvas.getMouseTarget(evt)
  const tagName = mouseTarget?.tagName

  if (tagName === 'text' && svgCanvas.getCurrentMode() !== 'textedit') {
    const pt = transformPoint(evt.clientX, evt.clientY, svgCanvas.getRootSctm()!)
    svgCanvas.textActions.select(mouseTarget as SVGTextElement, pt.x, pt.y)
  }

  // Double-clicking a foreignObject opens the HTML-authoring dialog preloaded with
  // its current content (the editor binds 'foreignEdit'). Mirrors text double-click.
  if (tagName === 'foreignObject' && mouseTarget) {
    svgCanvas.call('foreignEdit', mouseTarget)
    return
  }

  // Do nothing if already in current group
  if (parent === svgCanvas.getCurrentGroup()) { return }

  // Reset context
  if (svgCanvas.getCurrentGroup()) {
    draw.leaveContext()
  }

  if (!parent || (parent.tagName !== 'g' && parent.tagName !== 'a') ||
    parent === svgCanvas.getCurrentDrawing().getCurrentLayer() ||
    mouseTarget === svgCanvas.selectorManager.selectorParentGroup
  ) {
    // Escape from in-group edit
    return
  }
  draw.setContext(mouseTarget)
}

/**
 * Follows these conditions:
 * - When we are in a create mode, the element is added to the canvas but the
 *   action is not recorded until mousing up.
 * - When we are in select mode, select the element, remember the position
 *   and do nothing else.
 * @fires module:svgcanvas.SvgCanvas#event:ext_mouseDown
 */
const mouseDownEvent = (evt: MouseEvent): void => {
  const dataStorage = svgCanvas.getDataStorage()
  const selectedElements = svgCanvas.getSelectedElements()
  const zoom = svgCanvas.getZoom()
  const curShape = svgCanvas.getStyle()
  const svgRoot = svgCanvas.getSvgRoot()
  const { $id } = svgCanvas

  pressNamesButtons = evt.buttons > 0
  if (evt.button === 0) { lastMouse = evt }
  if (svgCanvas.spaceKey || evt.button === 1) { return }

  const rightClick = (evt.button === 2)

  if (evt.altKey) { // duplicate when dragging
    svgCanvas.cloneSelectedElements(0, 0)
  }

  // Get screenCTM from the first child group of svgcontent
  // Note: svgcontent itself has x/y offset attributes, so we use its first child
  const svgContent = $id('svgcontent')
  const rootGroup = svgContent?.querySelector('g')
  const screenCTM = rootGroup?.getScreenCTM?.()
  if (!screenCTM) { return }
  svgCanvas.setRootSctm(screenCTM.inverse())

  const pt = transformPoint(evt.clientX, evt.clientY, svgCanvas.getRootSctm()!)
  const mouseX = pt.x * zoom
  const mouseY = pt.y * zoom

  evt.preventDefault()

  if (rightClick) {
    if (svgCanvas.getCurrentMode() === 'path') {
      return
    }
    svgCanvas.setCurrentMode('select')
    svgCanvas.setLastClickPoint(pt)
  }

  let x = mouseX / zoom
  let y = mouseY / zoom
  let mouseTarget: Element | null = svgCanvas.getMouseTarget(evt)

  if (mouseTarget?.tagName === 'a' && mouseTarget.childNodes.length === 1) {
    mouseTarget = mouseTarget.firstElementChild
  }

  // realX/y ignores grid-snap value
  const realX = x
  svgCanvas.setStartX(x)
  svgCanvas.setRStartX(x)
  const realY = y
  svgCanvas.setStartY(y)
  svgCanvas.setRStartY(y)

  if (svgCanvas.getCurConfig().gridSnapping) {
    x = snapToGrid(x)
    y = snapToGrid(y)
    svgCanvas.setStartX(snapToGrid(svgCanvas.getStartX()!))
    svgCanvas.setStartY(snapToGrid(svgCanvas.getStartY()!))
  }

  // if it is a selector grip, then it must be a single element selected,
  // set the mouseTarget to that and update the mode to rotate/resize

  if (mouseTarget === svgCanvas.selectorManager.selectorParentGroup && selectedElements[0]) {
    const grip = evt.target
    const griptype = dataStorage.get(grip, 'type') as string
    // rotating
    if (griptype === 'rotate') {
      svgCanvas.setCurrentMode('rotate')
      // svgCanvas.setCurrentRotateMode(dataStorage.get(grip, 'dir'));
      // resizing
    } else if (griptype === 'resize') {
      svgCanvas.setCurrentMode('resize')
      svgCanvas.setCurrentResizeMode(dataStorage.get(grip, 'dir') as string)
    }
    mouseTarget = selectedElements[0]!
  }

  svgCanvas.setStartTransform(mouseTarget?.getAttribute('transform') ?? null)
  forgetDrag()

  switch (svgCanvas.getCurrentMode()) {
    case 'select':
      svgCanvas.setStarted(true)
      svgCanvas.setCurrentResizeMode('none')
      if (rightClick) { svgCanvas.setStarted(false) }

      if (mouseTarget !== svgRoot) {
        // if this element is not yet selected, clear selection and select it
        if (!selectedElements.includes(mouseTarget)) {
          // only clear selection if shift is not pressed (otherwise, add
          // element to selection)
          if (!evt.shiftKey) {
            // No need to do the call here as it will be done on addToSelection
            svgCanvas.clearSelection(true)
          }
          svgCanvas.addToSelection([mouseTarget!])
          svgCanvas.setJustSelected(mouseTarget)
          svgCanvas.pathActions.clear()
        }
        // else if it's a path, go into pathedit mode in mouseup

        // Note: only the first move of a drag touches the transform, never a simple click.
      } else if (!rightClick) {
        svgCanvas.clearSelection()
        svgCanvas.setCurrentMode('multiselect')
        if (!svgCanvas.getRubberBox()!) {
          svgCanvas.setRubberBox(svgCanvas.selectorManager.getRubberBandBox())
        }
        svgCanvas.setRStartX(svgCanvas.getRStartX()! * zoom)
        svgCanvas.setRStartY(svgCanvas.getRStartY()! * zoom)

        assignAttributes(svgCanvas.getRubberBox()!, {
          x: svgCanvas.getRStartX()!,
          y: svgCanvas.getRStartY()!,
          width: 0,
          height: 0,
          display: 'inline'
        }, 100)
      }
      break
    case 'zoom':
      svgCanvas.setStarted(true)
      if (!svgCanvas.getRubberBox()!) {
        svgCanvas.setRubberBox(svgCanvas.selectorManager.getRubberBandBox())
      }
      assignAttributes(svgCanvas.getRubberBox()!, {
        x: realX * zoom,
        y: realY * zoom,
        width: 0,
        height: 0,
        display: 'inline'
      }, 100)
      break
    case 'resize': {
      if (!getTransformList(mouseTarget!)) { break }
      svgCanvas.setStarted(true)
      svgCanvas.setStartX(x)
      svgCanvas.setStartY(y)
      break
    }
    case 'fhellipse':
    case 'fhrect':
    case 'fhpath':
      svgCanvas.setStart({ x: realX, y: realY })
      svgCanvas.setControlPoint1('x', 0)
      svgCanvas.setControlPoint1('y', 0)
      svgCanvas.setControlPoint2('x', 0)
      svgCanvas.setControlPoint2('y', 0)
      svgCanvas.setStarted(true)
      svgCanvas.setDAttr(realX + ',' + realY + ' ')
      // Commented out as doing nothing now:
      // strokeW = parseFloat(curShape.stroke_width) === 0 ? 1 : curShape.stroke_width;
      svgCanvas.addSVGElementsFromJson({
        element: 'polyline',
        curStyles: true,
        attr: {
          points: svgCanvas.getDAttr() ?? '',
          id: svgCanvas.getNextId(),
          fill: 'none',
          opacity: curShape.opacity / 2,
          'stroke-linecap': 'round',
          style: 'pointer-events:none'
        }
      })
      svgCanvas.setFreehand('minx', realX)
      svgCanvas.setFreehand('maxx', realX)
      svgCanvas.setFreehand('miny', realY)
      svgCanvas.setFreehand('maxy', realY)
      break
    case 'image': {
      svgCanvas.setStarted(true)
      const newImage = svgCanvas.addSVGElementsFromJson({
        element: 'image',
        attr: {
          x,
          y,
          width: 0,
          height: 0,
          id: svgCanvas.getNextId(),
          opacity: curShape.opacity / 2,
          style: 'pointer-events:inherit'
        }
      })
      setHref(newImage, svgCanvas.getLastGoodImgUrl())
      preventClickDefault(newImage)
      break
    } case 'foreign': {
      // HTML-authoring tool: create an empty foreignObject sized 1x1 at the start
      // point, seeded with an empty XHTML root. It sizes like a rect on drag and the
      // editor's dialog (opened on mouseUp via 'foreignCreate') fills in the content.
      svgCanvas.setStarted(true)
      svgCanvas.setStartX(x)
      svgCanvas.setStartY(y)
      const fo = svgCanvas.addSVGElementsFromJson({
        element: 'foreignObject',
        curStyles: false,
        attr: {
          x,
          y,
          width: 1,
          height: 1,
          id: svgCanvas.getNextId()
        }
      })
      if (fo) {
        // createElementNS(NS.HTML, …) already carries the XHTML namespace — do NOT
        // also set an xmlns attribute (doubling produces invalid XML on round-trip).
        const root = document.createElementNS(NS.HTML, 'div')
        root.setAttribute('class', 'se-fo-root')
        fo.appendChild(root)
      }
      break
    } case 'square':
    // TODO: once we create the rect, we lose information that this was a square
    // (for resizing purposes this could be important)
    // Fallthrough
    case 'rect':
      svgCanvas.setStarted(true)
      svgCanvas.setStartX(x)
      svgCanvas.setStartY(y)
      svgCanvas.addSVGElementsFromJson({
        element: 'rect',
        curStyles: true,
        attr: {
          x,
          y,
          width: 0,
          height: 0,
          id: svgCanvas.getNextId(),
          opacity: curShape.opacity / 2
        }
      })
      break
    case 'line': {
      svgCanvas.setStarted(true)
      const strokeW = Number(curShape.stroke_width) === 0 ? 1 : curShape.stroke_width
      svgCanvas.addSVGElementsFromJson({
        element: 'line',
        curStyles: true,
        attr: {
          x1: x,
          y1: y,
          x2: x,
          y2: y,
          id: svgCanvas.getNextId(),
          stroke: curShape.stroke,
          'stroke-width': strokeW,
          'stroke-dasharray': curShape.stroke_dasharray,
          'stroke-linejoin': curShape.stroke_linejoin,
          'stroke-linecap': curShape.stroke_linecap,
          'stroke-opacity': curShape.stroke_opacity,
          fill: 'none',
          opacity: curShape.opacity / 2,
          style: 'pointer-events:none'
        }
      })
      break
    } case 'circle':
      svgCanvas.setStarted(true)
      svgCanvas.addSVGElementsFromJson({
        element: 'circle',
        curStyles: true,
        attr: {
          cx: x,
          cy: y,
          r: 0,
          id: svgCanvas.getNextId(),
          opacity: curShape.opacity / 2
        }
      })
      break
    case 'ellipse':
      svgCanvas.setStarted(true)
      svgCanvas.addSVGElementsFromJson({
        element: 'ellipse',
        curStyles: true,
        attr: {
          cx: x,
          cy: y,
          rx: 0,
          ry: 0,
          id: svgCanvas.getNextId(),
          opacity: curShape.opacity / 2
        }
      })
      break
    case 'text':
      svgCanvas.setStarted(true)
      /* const newText = */ svgCanvas.addSVGElementsFromJson({
        element: 'text',
        curStyles: true,
        attr: {
          x,
          y,
          id: svgCanvas.getNextId(),
          fill: svgCanvas.getCurText('fill'),
          'stroke-width': svgCanvas.getCurText('stroke_width'),
          'font-size': svgCanvas.getCurText('font_size'),
          'font-family': svgCanvas.getCurText('font_family'),
          'text-anchor': 'middle',
          'xml:space': 'preserve',
          opacity: curShape.opacity
        }
      })
      // newText.textContent = 'text';
      break
    case 'path':
    // Fall through
    case 'pathedit':
      svgCanvas.setStartX(svgCanvas.getStartX()! * zoom)
      svgCanvas.setStartY(svgCanvas.getStartY()! * zoom)
      svgCanvas.pathActions.mouseDown(evt, mouseTarget!, svgCanvas.getStartX()!, svgCanvas.getStartY()!)
      svgCanvas.setStarted(true)
      break
    case 'textedit':
      svgCanvas.setStartX(svgCanvas.getStartX()! * zoom)
      svgCanvas.setStartY(svgCanvas.getStartY()! * zoom)
      svgCanvas.textActions.mouseDown(evt, mouseTarget!, svgCanvas.getStartX()!, svgCanvas.getStartY()!)
      svgCanvas.setStarted(true)
      break
    case 'rotate':
      svgCanvas.setStarted(true)
      // we are starting an undoable change (a drag-rotation)
      svgCanvas.undoMgr.beginUndoableChange('transform', selectedElements)
      break
    default:
      // This could occur in an extension
      break
  }

  /**
* The main (left) mouse button is held down on the canvas area.
* @event module:svgcanvas.SvgCanvas#event:ext_mouseDown
* @property {MouseEvent} event The event object
* @property {Float} start_x x coordinate on canvas
* @property {Float} start_y y coordinate on canvas
* @property {Element[]} selectedElements An array of the selected Elements
*/
  const extResult = svgCanvas.runExtensions({
    action: 'mouseDown',
    vars: {
      event: evt,
      start_x: svgCanvas.getStartX()!,
      start_y: svgCanvas.getStartY()!,
      selectedElements
    }
  })

  extResult.forEach((result: unknown) => {
    const r = result as { started?: boolean } | null
    if (r?.started) {
      svgCanvas.setStarted(true)
    }
  })
}
/**
 * @fires module:event.SvgCanvas#event:updateCanvas
 * @fires module:event.SvgCanvas#event:zoomDone
 */
const DOMMouseScrollEvent = (e: WheelEvent): void => {
  const zoom = svgCanvas.getZoom()
  const { $id } = svgCanvas
  if (!e.shiftKey) { return }

  e.preventDefault()

  // Get screenCTM from the first child group of svgcontent
  // Note: svgcontent itself has x/y offset attributes, so we use its first child
  const svgContent = $id('svgcontent')
  const rootGroup = svgContent?.querySelector('g')
  const screenCTM = rootGroup?.getScreenCTM?.()
  if (!screenCTM) { return }
  svgCanvas.setRootSctm(screenCTM.inverse())

  const workarea = document.getElementById('workarea')
  const scrbar = 15
  const rulerwidth = svgCanvas.getCurConfig().showRulers ? 16 : 0

  // mouse relative to content area in content pixels
  const pt = transformPoint(e.clientX, e.clientY, svgCanvas.getRootSctm()!)

  // full work area dimensions in screen pixels — resolve the computed style once
  // per wheel event instead of twice (audit #29 perf #73).
  const workareaStyle = getComputedStyle(workarea!, null)
  const editorFullW = parseFloat(workareaStyle.width.replace('px', ''))
  const editorFullH = parseFloat(workareaStyle.height.replace('px', ''))

  // work area width minus scroll and ruler in screen pixels
  const editorW = editorFullW - scrbar - rulerwidth
  const editorH = editorFullH - scrbar - rulerwidth

  // work area width in content pixels
  const workareaViewW = editorW * svgCanvas.getRootSctm()!.a
  const workareaViewH = editorH * svgCanvas.getRootSctm()!.d

  // content offset from canvas in screen pixels
  const wOffset = findPos(workarea)
  const wOffsetLeft = wOffset.left + rulerwidth
  const wOffsetTop = wOffset.top + rulerwidth

  // The `wheelDelta` and `detail` properties are non-standard/legacy.
  const eWheel = e as WheelEvent & { wheelDelta?: number; detail?: number }
  const delta = (eWheel.wheelDelta) ? eWheel.wheelDelta : (eWheel.detail) ? -eWheel.detail : 0
  if (!delta) { return }

  let factor = Math.max(3 / 4, Math.min(4 / 3, (delta)))

  let wZoom; let hZoom
  if (factor > 1) {
    wZoom = Math.ceil(editorW / workareaViewW * factor * 100) / 100
    hZoom = Math.ceil(editorH / workareaViewH * factor * 100) / 100
  } else {
    wZoom = Math.floor(editorW / workareaViewW * factor * 100) / 100
    hZoom = Math.floor(editorH / workareaViewH * factor * 100) / 100
  }
  let zoomlevel = Math.min(wZoom, hZoom)
  zoomlevel = Math.min(10, Math.max(0.01, zoomlevel))
  if (zoomlevel === zoom) {
    return
  }
  factor = zoomlevel / zoom

  // top left of workarea in content pixels before zoom
  const topLeftOld = transformPoint(wOffsetLeft, wOffsetTop, svgCanvas.getRootSctm()!)

  // top left of workarea in content pixels after zoom
  const topLeftNew = {
    x: pt.x - (pt.x - topLeftOld.x) / factor,
    y: pt.y - (pt.y - topLeftOld.y) / factor
  }

  // top left of workarea in canvas pixels relative to content after zoom
  const topLeftNewCanvas = {
    x: topLeftNew.x * zoomlevel,
    y: topLeftNew.y * zoomlevel
  }

  // new center in canvas pixels
  const newCtr = {
    x: topLeftNewCanvas.x - rulerwidth + editorFullW / 2,
    y: topLeftNewCanvas.y - rulerwidth + editorFullH / 2
  }

  svgCanvas.setZoom(zoomlevel)
  ;(document.getElementById('zoom') as HTMLInputElement).value = ((zoomlevel * 100).toFixed(1))

  svgCanvas.call('updateCanvas', { center: false, newCtr })
  svgCanvas.call('zoomDone')
}
