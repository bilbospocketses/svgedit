/**
 * Recalculate dimensions and transformations of SVG elements.
 * @module recalculate
 * @license MIT
 */


import { convertToNum } from './units.js'
import {
  getRotationAngle,
  getBBox,
  getRefElem,
  findDefs,
  snapToGrid
} from './utilities.js'
import { BatchCommand, ChangeElementCommand } from './history.js'
import { canMirrorGeometry, readPositions, remapElement } from './coords.js'
import {
  isIdentity,
  getRotationCenter,
  matrixMultiply,
  transformPoint,
  transformListToTransform,
  getTransformList
} from './math.js'
import { mergeDeep } from '../common/util.js'

import type { CommandAttributes } from './history.js'
import type { ISvgCanvas } from './svgcanvas-types.js'

let svgCanvas = null as unknown as ISvgCanvas

/**
 * Initialize the recalculate module with the SVG canvas.
 * @function module:recalculate.init
 */
export const init = (canvas: ISvgCanvas): void => {
  svgCanvas = canvas
}

/**
 * Translate every "x,y" coordinate pair in a polyline/polygon `points`
 * attribute by (tx, ty) and write the result back; a no-op for an empty value.
 * Shared by the two clipPath point-shifting branches in {@link updateClipPath}.
 * Point coordinates are unitless user-space numbers, so plain `Number()` (not
 * `convertToNum`, which resolves units against a named attribute) is correct.
 */
const translatePolyPoints = (poly: Element, tx: number, ty: number): void => {
  const points = (poly.getAttribute('points') ?? '').trim()
  if (!points) return
  const updated = points.split(/\s+/).map((pair) => {
    const [x, y] = pair.split(',')
    return `${Number(x) + tx},${Number(y) + ty}`
  })
  poly.setAttribute('points', updated.join(' '))
}

/**
 * Updates a `<clipPath>` element's values based on the given translation.
 * @function module:recalculate.updateClipPath
 * @param attr - The clip-path attribute value containing the clipPath's ID
 * @param [elem] - The element referencing the clipPath
 */
export const updateClipPath = (attr: string, tx: number, ty: number, elem?: Element): string | undefined => {
  const clipPath = getRefElem(attr)
  if (!clipPath) return undefined
  if (elem && clipPath.id) {
    const svgContent = svgCanvas.getSvgContent?.() as Element | null
    if (svgContent) {
      const users = [...svgContent.querySelectorAll('[clip-path]')]
        .filter((user) => getRefElem(user.getAttribute('clip-path')) === clipPath)
      if (users.length > 1) {
        const newClipPath = clipPath.cloneNode(true) as Element
        newClipPath.id = svgCanvas.getNextId()
        findDefs().append(newClipPath)
        elem.setAttribute('clip-path', `url(#${newClipPath.id})`)
        return updateClipPath(`url(#${newClipPath.id})`, tx, ty)
      }
    }
  }
  const path = clipPath.firstElementChild
  if (!path) return attr
  const cpXform = getTransformList(path)
  if (!cpXform) {
    const tag = (path.tagName || '').toLowerCase()
    if (tag === 'rect') {
      const x = convertToNum('x', path.getAttribute('x') ?? '0') + tx
      const y = convertToNum('y', path.getAttribute('y') ?? '0') + ty
      path.setAttribute('x', String(x))
      path.setAttribute('y', String(y))
    } else if (tag === 'circle' || tag === 'ellipse') {
      const cx = convertToNum('cx', path.getAttribute('cx') ?? '0') + tx
      const cy = convertToNum('cy', path.getAttribute('cy') ?? '0') + ty
      path.setAttribute('cx', String(cx))
      path.setAttribute('cy', String(cy))
    } else if (tag === 'line') {
      path.setAttribute('x1', String(convertToNum('x1', path.getAttribute('x1') ?? '0') + tx))
      path.setAttribute('y1', String(convertToNum('y1', path.getAttribute('y1') ?? '0') + ty))
      path.setAttribute('x2', String(convertToNum('x2', path.getAttribute('x2') ?? '0') + tx))
      path.setAttribute('y2', String(convertToNum('y2', path.getAttribute('y2') ?? '0') + ty))
    } else if (tag === 'polyline' || tag === 'polygon') {
      translatePolyPoints(path, tx, ty)
    } else {
      path.setAttribute('transform', `translate(${tx},${ty})`)
    }
    return attr
  }
  if (cpXform.numberOfItems) {
    const translate = svgCanvas.getSvgRoot().createSVGMatrix()
    translate.e = tx
    translate.f = ty
    const combined = matrixMultiply(transformListToTransform(cpXform).matrix, translate)
    const merged = svgCanvas.getSvgRoot().createSVGTransform()
    merged.setMatrix(combined)
    cpXform.clear()
    cpXform.appendItem(merged)
    return attr
  }
  const tag = (path.tagName || '').toLowerCase()
  if ((tag === 'polyline' || tag === 'polygon') && !(path as SVGPolygonElement | SVGPolylineElement).points?.numberOfItems) {
    translatePolyPoints(path, tx, ty)
    return attr
  }
  const newTranslate = svgCanvas.getSvgRoot().createSVGTransform()
  newTranslate.setTranslate(tx, ty)

  cpXform.appendItem(newTranslate)
  recalculateDimensions(path)
  return attr
}

/** Whether a matrix mirrors what it is used on, or turns it by more than a right angle. */
const turnsOver = ({ a, b, c, d }: SVGMatrix): boolean => a < 0 || d < 0 || a * d < b * c

/** The move that, made after the transforms from `first` to `last`, looks like `move` made before them. */
const moveBehind = (move: SVGMatrix, tlist: SVGTransformList, first: number, last: number): SVGMatrix => {
  const result = svgCanvas.getSvgRoot().createSVGMatrix()
  if (first > last) { return Object.assign(result, { e: move.e, f: move.f }) }
  const between = transformListToTransform(tlist, first, last).matrix
  const { e, f } = matrixMultiply(between.inverse(), move, between)
  return Object.assign(result, { e, f })
}

const GEOMETRY_ATTRS: Record<string, string[]> = {
  line: ['x1', 'y1', 'x2', 'y2'],
  circle: ['cx', 'cy', 'r'],
  ellipse: ['cx', 'cy', 'rx', 'ry'],
  foreignObject: ['width', 'height', 'x', 'y'],
  rect: ['width', 'height', 'x', 'y'],
  image: ['width', 'height', 'x', 'y']
}

/** An element's geometry by attribute name, in the form `remapElement` takes. */
export const readGeometry = (elem: Element): Record<string, unknown> => {
  if (elem.tagName === 'path') return { d: elem.getAttribute('d') }
  if (elem.tagName === 'polygon' || elem.tagName === 'polyline') {
    const list = (elem as SVGPolygonElement | SVGPolylineElement).points
    return {
      points: Array.from({ length: list.numberOfItems }, (_, i) => {
        const { x, y } = list.getItem(i)
        return { x, y }
      })
    }
  }
  if (elem.tagName === 'text' || elem.tagName === 'tspan') {
    return Object.fromEntries((['x', 'y'] as const).map(attr => [attr, readPositions(elem, attr)[0] ?? 0]))
  }
  return Object.fromEntries((GEOMETRY_ATTRS[elem.tagName] ?? []).map(attr =>
    [attr, convertToNum(attr, elem.getAttribute(attr) ?? '')]
  ))
}

/** What `remapElement` can change on a text and the parts in it, with the text first; empty for any other element. */
const readTextAttributes = (elem: Element): Array<{ elem: Element, attrs: CommandAttributes }> =>
  ['text', 'tspan'].includes(elem.tagName)
    ? [elem, ...elem.querySelectorAll('tspan, a')].map(elem => ({
        elem,
        attrs: Object.fromEntries(['x', 'y', 'dx', 'dy', 'font-size'].map(attr => [attr, elem.getAttribute(attr)]))
      }))
    : []

/** Whether moves of the element snap to the grid: only in a layer itself, not inside a group. */
const isSnapping = ({ parentNode }: Element): boolean =>
  Boolean(svgCanvas.getGridSnapping?.()) &&
  parentNode?.parentNode instanceof Element && parentNode.parentNode.localName === 'svg'

/**
 * Changes the move at the start of a list so that it takes the element's own `x` and `y` to the grid.
 * All of the element moves by that much. Its size, its other points and the parts of a text need not
 * lie on the grid.
 */
const snapMove = (tlist: SVGTransformList, rotationIndex: number, geometry: Record<string, unknown>): void => {
  const [x, y] = [['x', 'cx', 'x1'], ['y', 'cy', 'y1']].map(names =>
    names.map(name => geometry[name]).find(value => Number.isFinite(value)) as number | undefined)
  if (x === undefined || y === undefined) { return }
  // The rotation does not count: its center moves along with the element.
  const behind = matrixMultiply(...Array.from({ length: tlist.numberOfItems }, (_, i) => i)
    .filter(i => i > 0 && i !== rotationIndex)
    .map(i => tlist.getItem(i).matrix))
  const move = matrixMultiply(behind.inverse(), tlist.getItem(0).matrix, behind)
  Object.assign(move, { e: snapToGrid(x + move.e) - x, f: snapToGrid(y + move.f) - y })
  const { e, f } = matrixMultiply(behind, move, behind.inverse())
  const snapped = svgCanvas.getSvgRoot().createSVGTransform()
  snapped.setTranslate(e, f)
  tlist.removeItem(0)
  if (tlist.numberOfItems) {
    tlist.insertItemBefore(snapped, 0)
  } else {
    tlist.appendItem(snapped)
  }
}

/**
 * Recalculates the dimensions and transformations of a selected element.
 * @function module:recalculate.recalculateDimensions
 * @param isMoved - Whether the first transform is a move that the user just made. With snapping on, it goes to the grid
 * @returns Undo command object with the resulting change, or null if no change
 */
export const recalculateDimensions = (selected: Element, isMoved = false): InstanceType<typeof BatchCommand> | null => {
  if (!selected) return null

  // Don't recalculate dimensions for groups - this would push their transforms down to children
  // Groups should maintain their transform attribute on the group element itself
  if (selected.tagName === 'g' || selected.tagName === 'a') {
    return null
  }

  if (
    (selected.getAttribute?.('clip-path')) &&
    selected.querySelector?.('[clip-path]')
  ) {
    // Keep transforms when clip-paths are present to avoid mutating defs.
    return null
  }
  const svgroot = svgCanvas.getSvgRoot()
  const dataStorage = svgCanvas.getDataStorage()
  const tlistMaybe = getTransformList(selected)

  // Remove any unnecessary transforms (identity matrices, zero-degree rotations)
  if (tlistMaybe && tlistMaybe.numberOfItems > 0) {
    const tlistCleaning = tlistMaybe
    let k = tlistCleaning.numberOfItems
    const noi = k
    while (k--) {
      const xform = tlistCleaning.getItem(k)
      if (xform.type === SVGTransform.SVG_TRANSFORM_MATRIX) {
        if (isIdentity(xform.matrix)) {
          if (noi === 1) {
            // Remove the 'transform' attribute if only identity matrix remains
            selected.removeAttribute('transform')
            return null
          }
          tlistCleaning.removeItem(k)
        }
      } else if (
        xform.type === SVGTransform.SVG_TRANSFORM_ROTATE &&
        xform.angle === 0
      ) {
        tlistCleaning.removeItem(k) // Remove zero-degree rotations
      } else if (
        xform.type === SVGTransform.SVG_TRANSFORM_TRANSLATE &&
        xform.matrix.e === 0 &&
        xform.matrix.f === 0
      ) {
        tlistCleaning.removeItem(k) // Remove zero translations
      }
    }

    // End here if all it has is a rotation
    if (tlistCleaning.numberOfItems === 1 && getRotationAngle(selected)) {
      return null
    }
  }
  const tlist = tlistMaybe

  // If this element had no transforms, we are done
  if (!tlist || tlist.numberOfItems === 0) {
    selected.removeAttribute('transform')
    return null
  }

  // Avoid remapping transforms on <use> to preserve referenced positioning/rotation
  if (selected.tagName === 'use') {
    return null
  }

  // Set up undo command
  const batchCmd = new BatchCommand('Transform')

  // Handle special cases for specific elements
  switch (selected.tagName) {
    // Ignore these elements, as they can absorb the [M] transformation
    case 'line':
    case 'polyline':
    case 'polygon':
    case 'path':
      break
    default:
      // For elements like 'use', ensure transforms are handled correctly
      if (
        (tlist.numberOfItems === 1 &&
          tlist.getItem(0).type === SVGTransform.SVG_TRANSFORM_MATRIX) ||
        (tlist.numberOfItems === 2 &&
          tlist.getItem(0).type === SVGTransform.SVG_TRANSFORM_MATRIX &&
          tlist.getItem(1).type === SVGTransform.SVG_TRANSFORM_ROTATE)
      ) {
        return null
      }
  }

  // Grouped SVG element (special handling for 'gsvg')
  const gsvg: Element | undefined = dataStorage.has(selected, 'gsvg')
    ? dataStorage.get(selected, 'gsvg') as Element
    : undefined

  // Store initial values affected by reducing the transform list
  let changes: Record<string, unknown> = readGeometry(selected)
  let initial: Record<string, unknown> | null = null

  if ('points' in changes) {
    initial = { points: selected.getAttribute('points') }
  } else if ('d' in changes) {
    initial = { d: selected.getAttribute('d') }
  } else if (gsvg && !Object.keys(changes).length) {
    // Special case for GSVG elements
    changes = {
      x: Number(gsvg.getAttribute('x')) || 0,
      y: Number(gsvg.getAttribute('y')) || 0
    }
  }

  // If initial values were not set for polygon/polyline/path, create a copy
  if (!initial) {
    initial = mergeDeep({}, changes)
    for (const [attr, val] of Object.entries(initial)) {
      initial[attr] = convertToNum(attr, typeof val === 'string' ? val : (typeof val === 'number' ? String(val) : ''))
    }
  }
  const [text, ...parts] = readTextAttributes(selected)
  Object.assign(initial, text?.attrs)
  // Save the start transform value
  initial.transform = svgCanvas.getStartTransform() || ''
  const paint = { fill: selected.getAttribute('fill'), stroke: selected.getAttribute('stroke') }

  /** Where the middle of the element is drawn. */
  let middle: { x: number; y: number } | undefined
  /** The element's rotation, as it is when made after the move in front of it. */
  let rotation: SVGTransform | undefined

  // Non-group elements

  // Get the bounding box of the element
  const box = getBBox(selected)

  // Handle elements without a bounding box (e.g., <defs>, <metadata>)
  if (!box && selected.tagName !== 'path') return null

  let m: SVGMatrix | undefined

  // Adjust for elements with x and y attributes
  let x = 0
  let y = 0
  if (['use', 'image', 'text', 'tspan'].includes(selected.tagName)) {
    x = convertToNum('x', selected.getAttribute('x') ?? '0')
    y = convertToNum('y', selected.getAttribute('y') ?? '0')
  }

  // Handle rotation transformations. The code below takes the rotation out and puts it back in
  // front, so only one that is first, or right behind the move being applied, goes that way.
  let rotationIndex = 0
  while (rotationIndex < tlist.numberOfItems &&
    tlist.getItem(rotationIndex).type !== SVGTransform.SVG_TRANSFORM_ROTATE) { rotationIndex++ }
  const startsWithMove = tlist.getItem(0).type === SVGTransform.SVG_TRANSFORM_TRANSLATE
  const staysInPlace = rotationIndex < tlist.numberOfItems && rotationIndex > (startsWithMove ? 1 : 0)
  if (isMoved && startsWithMove && isSnapping(selected)) { snapMove(tlist, rotationIndex, changes) }
  const angle = staysInPlace ? 0 : getRotationAngle(selected)
  if (angle) {
    if (selected.localName === 'image') {
      const xAttr = convertToNum('x', selected.getAttribute('x') ?? '0')
      const yAttr = convertToNum('y', selected.getAttribute('y') ?? '0')
      const width = convertToNum('width', selected.getAttribute('width') ?? '0')
      const height = convertToNum('height', selected.getAttribute('height') ?? '0')
      const cx = xAttr + width / 2
      const cy = yAttr + height / 2
      const transform = transformListToTransform(tlist).matrix
      middle = transformPoint(cx, cy, transform)
    } else if (selected.localName === 'text') {
      if (box) {
        const cx = box.x + box.width / 2
        const cy = box.y + box.height / 2
        middle = transformPoint(cx, cy, transformListToTransform(tlist).matrix)
      }
    } else {
      if (box) {
        middle = transformPoint(
          box.x + box.width / 2 + x,
          box.y + box.height / 2 + y,
          transformListToTransform(tlist).matrix
        )
      }
    }

    // Its center need not be the middle of the element
    const center = getRotationCenter(tlist.getItem(rotationIndex))
    const move = tlist.getItem(0).matrix
    rotation = svgroot.createSVGTransform()
    rotation.setRotate(angle, center.x + (startsWithMove ? move.e : 0), center.y + (startsWithMove ? move.f : 0))
    tlist.removeItem(rotationIndex)
  }

  const N = tlist.numberOfItems

  // Handle specific transformation cases
  if (staysInPlace) {
    // The rotation stays where it is in the list, and its center moves along with the geometry
    if (!startsWithMove || tlist.getItem(1).type === SVGTransform.SVG_TRANSFORM_SCALE) { return null }
    const rotation = tlist.getItem(rotationIndex)
    const center = getRotationCenter(rotation)
    const centerMove = moveBehind(tlist.getItem(0).matrix, tlist, 1, rotationIndex - 1)
    m = moveBehind(centerMove, tlist, rotationIndex + 1, N - 1)
    const newRot = svgroot.createSVGTransform()
    newRot.setRotate(rotation.angle, center.x + centerMove.e, center.y + centerMove.f)
    tlist.removeItem(rotationIndex)
    tlist.insertItemBefore(newRot, rotationIndex)
    tlist.removeItem(0)

    remapElement(selected, changes, m)
  } else if (
    N >= 3 &&
    tlist.getItem(N - 3).type === SVGTransform.SVG_TRANSFORM_TRANSLATE &&
    tlist.getItem(N - 2).type === SVGTransform.SVG_TRANSFORM_SCALE &&
    tlist.getItem(N - 1).type === SVGTransform.SVG_TRANSFORM_TRANSLATE
  ) {
    // Scaling operation
    m = transformListToTransform(tlist, N - 3, N - 1).matrix
    tlist.removeItem(N - 1)
    tlist.removeItem(N - 2)
    tlist.removeItem(N - 3)

    if (turnsOver(m) && !canMirrorGeometry(selected)) {
      // Mirrored geometry would leave the rest of its look, such as a pattern, as it was
      const rest = matrixMultiply(transformListToTransform(tlist).matrix, m)
      tlist.clear()
      if (rotation && middle) {
        const unturned = transformPoint(middle.x, middle.y, rotation.matrix.inverse())
        rest.e += middle.x - unturned.x
        rest.f += middle.y - unturned.y
        rotation.setRotate(angle, middle.x, middle.y)
        tlist.appendItem(rotation)
      }
      const mirroring = svgroot.createSVGTransform()
      mirroring.setMatrix(rest)
      tlist.appendItem(mirroring)
      batchCmd.addSubCommand(new ChangeElementCommand(selected, { transform: svgCanvas.getStartTransform() || '' }))
      return batchCmd
    }

    remapElement(selected, changes, m)

    if (rotation) {
      const matrix = transformListToTransform(tlist).matrix
      const newRotation = svgroot.createSVGTransform()
      newRotation.setRotate(angle, middle?.x ?? 0, middle?.y ?? 0)
      const newRotInvMatrix = newRotation.matrix.inverse()
      const matrixInv = matrix.inverse()
      const extraTransform = matrixMultiply(
        matrixInv,
        newRotInvMatrix,
        rotation.matrix,
        matrix
      )

      remapElement(selected, changes, extraTransform)

      if (tlist.numberOfItems) {
        tlist.insertItemBefore(newRotation, 0)
      } else {
        tlist.appendItem(newRotation)
      }
    }
  } else if (
    (N === 1 ||
      (N > 1 &&
        tlist.getItem(1).type !== SVGTransform.SVG_TRANSFORM_SCALE)) &&
    tlist.getItem(0).type === SVGTransform.SVG_TRANSFORM_TRANSLATE
  ) {
    // Translation operation
    const oldTranslate = tlist.getItem(0).matrix
    const remainingTransforms = transformListToTransform(tlist, 1).matrix
    const remainingTransformsInv = remainingTransforms.inverse()
    m = matrixMultiply(
      remainingTransformsInv,
      oldTranslate,
      remainingTransforms
    )
    tlist.removeItem(0)

    remapElement(selected, changes, m)

    if (rotation) {
      if (tlist.numberOfItems) {
        tlist.insertItemBefore(rotation, 0)
      } else {
        tlist.appendItem(rotation)
      }
    }
  } else if (
    N === 1 &&
    tlist.getItem(0).type === SVGTransform.SVG_TRANSFORM_MATRIX &&
    !angle
  ) {
    // Matrix operation
    m = transformListToTransform(tlist).matrix
    // New points alone would lose the mirroring of the rest of its look
    if (turnsOver(m) && !canMirrorGeometry(selected)) { return null }
    tlist.clear()

    remapElement(selected, changes, m)
  } else {
    // Rotation or other transformations
    if (rotation) {
      if (tlist.numberOfItems) {
        tlist.insertItemBefore(rotation, 0)
      } else {
        tlist.appendItem(rotation)
      }
    }
    if (tlist.numberOfItems === 0) {
      selected.removeAttribute('transform')
    }
    return null
  }

  // Remove the 'transform' attribute if no transforms remain
  if (tlist.numberOfItems === 0) {
    selected.removeAttribute('transform')
  }

  // A mirroring matrix makes remapElement point fill or stroke at a mirrored gradient
  for (const [attr, value] of Object.entries(paint)) {
    if (selected.getAttribute(attr) !== value) initial[attr] = value
  }

  // Record the changes for undo functionality
  batchCmd.addSubCommand(new ChangeElementCommand(selected, initial as Record<string, string | null>))
  for (const { elem, attrs } of parts) {
    const changed = Object.entries(attrs).filter(([attr, value]) => elem.getAttribute(attr) !== value)
    if (changed.length) batchCmd.addSubCommand(new ChangeElementCommand(elem, Object.fromEntries(changed)))
  }

  return batchCmd
}
