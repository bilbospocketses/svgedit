/* Coordinate remapping for SVG elements. */
/**
 * Manipulating coordinates.
 * @module coords
 * @license MIT
 */

import { warn } from '../common/logger.js'

import {
  snapToGrid,
  assignAttributes,
  getBBox,
  getHref,
  getRefElem,
  getShownValue,
  findDefs
} from './utilities.js'
import {
  transformPoint,
  transformListToTransform,
  matrixMultiply,
  transformBox,
  getTransformList
} from './math.js'
import { convertToNum } from './units.js'
import { getPathDataReadonly } from './path-data.js'

import type { ISvgCanvas } from './svgcanvas-types.js'

let svgCanvas = null as unknown as ISvgCanvas

// Monotonic counter for fallback mirrored-gradient ids when no drawing/getNextId
// is available -- avoids Date.now() collisions and duplicate `<id>-mirrored` ids.
let mirrorGradCounter = 0

/** A path segment entry with type + optional coordinate fields. */
interface PathSegEntry {
  type: number
  x?: number
  y?: number
  x1?: number
  y1?: number
  x2?: number
  y2?: number
  r1?: number
  r2?: number
  angle?: number
  largeArcFlag?: number | boolean
  sweepFlag?: number | boolean
}

/** The changes dict used in remapElement. */
interface RemapChanges {
  x?: number
  y?: number
  width?: number
  height?: number
  cx?: number
  cy?: number
  rx?: number
  ry?: number
  r?: number
  x1?: number
  y1?: number
  x2?: number
  y2?: number
  points?: Array<{ x: number; y: number }>
  d?: PathSegEntry[]
  'font-size'?: number
  [key: string]: unknown
}

const flipBoxCoordinate = (value: string | null | undefined): string | null => {
  if (value === null || value === undefined) return null
  const str = String(value).trim()
  if (!str) return null

  if (str.endsWith('%')) {
    const num = Number.parseFloat(str.slice(0, -1))
    return Number.isNaN(num) ? str : `${100 - num}%`
  }

  const num = Number.parseFloat(str)
  return Number.isNaN(num) ? str : String(1 - num)
}

/** `initial` is what the attribute means when neither the gradient nor an href sets it. */
const flipAttributeInBoxUnits = (elem: Element, attr: string, initial?: string): void => {
  const value = elem.getAttribute(attr) ?? (getHref(elem) ? undefined : initial)
  if (value === null || value === undefined) return

  const flipped = flipBoxCoordinate(value)
  if (flipped !== null && flipped !== undefined) {
    elem.setAttribute(attr, flipped)
  }
}

/**
 * Initialize the coords module with the SVG canvas.
 */
export const init = (canvas: ISvgCanvas): void => {
  svgCanvas = canvas
}

// Map path segment types to their corresponding commands
const pathMap: Array<number | string> = [
  0, 'z', 'M', 'm', 'L', 'l', 'C', 'c', 'Q', 'q', 'A', 'a', 'H', 'h', 'V', 'v', 'S', 's', 'T', 't'
]

/** The radii and tilt, in degrees, of the ellipse that `m` turns an arc's ellipse into. */
const remapEllipse = (r1: number, r2: number, angle: number, m: SVGMatrix): { r1: number; r2: number; angle: number } => {
  const cos = Math.cos(angle * Math.PI / 180)
  const sin = Math.sin(angle * Math.PI / 180)
  // Where m sends the two radii. They need not stay perpendicular, so the new axes come
  // from the eigenvectors of the matrix they form times its transpose.
  const [ux, uy] = [(m.a * cos + m.c * sin) * r1, (m.b * cos + m.d * sin) * r1]
  const [vx, vy] = [(m.c * cos - m.a * sin) * r2, (m.d * cos - m.b * sin) * r2]
  const xx = ux * ux + vx * vx
  const yy = uy * uy + vy * vy
  const xy = ux * uy + vx * vy
  const major = Math.sqrt((xx + yy) / 2 + Math.hypot((xx - yy) / 2, xy))
  return {
    r1: major,
    r2: major ? Math.abs(ux * vy - uy * vx) / major : 0,
    angle: Math.atan2(2 * xy, xx - yy) * 90 / Math.PI
  }
}

/**
 * Whether {@link remapElement} can mirror the element's fill and stroke along with its
 * geometry. It copies a box-relative gradient with flipped ends; patterns, user-space
 * gradients, gradients with a transform or an href, and paint that does not come from the
 * element's own attribute only follow the element's transform.
 */
export const canMirrorPaint = (elem: Element): boolean =>
  ['fill', 'stroke'].every(type => {
    const paint = getRefElem(getShownValue(elem, type))
    return !paint || (
      getRefElem(elem.getAttribute(type)) === paint &&
      !(elem as SVGElement).style.getPropertyValue(type) &&
      ['linearGradient', 'radialGradient'].includes(paint.tagName) &&
      paint.getAttribute('gradientUnits') !== 'userSpaceOnUse' &&
      !paint.hasAttribute('gradientTransform') &&
      !getHref(paint)
    )
  })

/**
 * Applies coordinate changes to an element based on the given matrix.
 * Pass `snap: false` to keep the exact result while grid snapping is on.
 */
export const remapElement = (selected: Element, changes: RemapChanges, m: SVGMatrix, snap = true): void => {
  const remap = (x: number, y: number) => transformPoint(x, y, m)
  const scalew = (w: number): number => m.a * w
  const scaleh = (h: number): number => m.d * h
  const doSnapping: boolean = snap &&
    Boolean(svgCanvas.getGridSnapping?.()) &&
    (selected?.parentNode as Element | null)?.parentNode instanceof Element &&
    (selected?.parentNode?.parentNode as Element | null)?.localName === 'svg'

  const finishUp = (): void => {
    if (doSnapping) {
      for (const [attr, value] of Object.entries(changes)) {
        if (typeof value === 'number') {
          changes[attr] = snapToGrid(value)
        }
      }
    }
    assignAttributes(selected, changes as Record<string, string | number>, 1000, true)
  }

  const box = getBBox(selected)

  // Handle gradients and patterns
  ;['fill', 'stroke'].forEach(type => {
    const attrVal = selected.getAttribute(type)
    if (attrVal?.startsWith('url(') && (m.a < 0 || m.d < 0)) {
      const grad = getRefElem(attrVal)
      if (!grad) return

      const tagName = (grad.tagName || '').toLowerCase()
      if (!['lineargradient', 'radialgradient'].includes(tagName)) return

      // userSpaceOnUse gradients do not need object-bounding-box correction.
      if (grad.getAttribute('gradientUnits') === 'userSpaceOnUse') return

      const newgrad = grad.cloneNode(true) as Element
      if (m.a < 0) {
        // Flip x
        if (tagName === 'lineargradient') {
          flipAttributeInBoxUnits(newgrad, 'x1', '0%')
          flipAttributeInBoxUnits(newgrad, 'x2', '100%')
        } else {
          flipAttributeInBoxUnits(newgrad, 'cx')
          flipAttributeInBoxUnits(newgrad, 'fx')
        }
      }

      if (m.d < 0) {
        // Flip y
        if (tagName === 'lineargradient') {
          flipAttributeInBoxUnits(newgrad, 'y1', '0%')
          flipAttributeInBoxUnits(newgrad, 'y2', '0%')
        } else {
          flipAttributeInBoxUnits(newgrad, 'cy')
          flipAttributeInBoxUnits(newgrad, 'fy')
        }
      }

      const drawing = svgCanvas.getCurrentDrawing?.() || svgCanvas.getDrawing?.()
      const generatedId = drawing?.getNextId?.() ?? `mirrored-grad-${++mirrorGradCounter}`
      if (!generatedId) {
        warn('Unable to mirror gradient: no drawing context available', null, 'coords')
        return
      }
      newgrad.id = generatedId
      findDefs().append(newgrad)
      selected.setAttribute(type, `url(#${newgrad.id})`)
    }
  })

  const elName = selected.tagName

  // Skip remapping for '<use>' elements
  if (elName === 'use') {
    // Do not remap '<use>' elements; transformations are handled via 'transform' attribute
    return
  }

  // Now we have a set of changes and an applied reduced transform list
  // We apply the changes directly to the DOM
  switch (elName) {
    case 'foreignObject':
    case 'rect':
    case 'image': {
      // Allow images to be inverted (give them matrix when flipped)
      if (elName === 'image' && (m.a < 0 || m.d < 0)) {
        // Convert to matrix if flipped
        const chlist = getTransformList(selected)
        if (chlist) {
          const mt = svgCanvas.getSvgRoot().createSVGTransform()
          mt.setMatrix(matrixMultiply(transformListToTransform(chlist).matrix, m))
          chlist.clear()
          chlist.appendItem(mt)
        }
      } else {
        const pt1 = remap(changes.x ?? 0, changes.y ?? 0)
        changes.width = scalew(changes.width ?? 0)
        changes.height = scaleh(changes.height ?? 0)
        changes.x = pt1.x + Math.min(0, changes.width)
        changes.y = pt1.y + Math.min(0, changes.height)
        changes.width = Math.abs(changes.width)
        changes.height = Math.abs(changes.height)
      }
      finishUp()
      break
    }
    case 'ellipse': {
      const c = remap(changes.cx ?? 0, changes.cy ?? 0)
      changes.cx = c.x
      changes.cy = c.y
      changes.rx = Math.abs(scalew(changes.rx ?? 0))
      changes.ry = Math.abs(scaleh(changes.ry ?? 0))
      finishUp()
      break
    }
    case 'circle': {
      const c = remap(changes.cx ?? 0, changes.cy ?? 0)
      changes.cx = c.x
      changes.cy = c.y
      // Take the minimum of the new dimensions for the new circle radius
      const tbox = transformBox(box?.x ?? 0, box?.y ?? 0, box?.width ?? 0, box?.height ?? 0, m)
      const w = tbox.tr.x - tbox.tl.x
      const h = tbox.bl.y - tbox.tl.y
      changes.r = Math.min(Math.abs(w / 2), Math.abs(h / 2))
      finishUp()
      break
    }
    case 'line': {
      const pt1 = remap(changes.x1 ?? 0, changes.y1 ?? 0)
      const pt2 = remap(changes.x2 ?? 0, changes.y2 ?? 0)
      changes.x1 = pt1.x
      changes.y1 = pt1.y
      changes.x2 = pt2.x
      changes.y2 = pt2.y
      finishUp()
      break
    }
    case 'text': {
      const rawX = changes.x ?? 0
      const rawY = changes.y ?? 0
      const pt = remap(rawX, rawY)
      changes.x = pt.x
      changes.y = pt.y

      // Scale font-size
      let fontSize = selected.getAttribute('font-size')
      if (!fontSize) {
        // If not directly set, try computed style
        fontSize = window.getComputedStyle(selected).fontSize
      }
      const fontSizeNum = parseFloat(fontSize)
      if (!isNaN(fontSizeNum)) {
        // Assume uniform scaling and use m.a
        changes['font-size'] = fontSizeNum * Math.abs(m.a)
      }

      finishUp()

      // Handle child 'tspan' elements
      const childNodes = selected.childNodes
      for (let i = 0; i < childNodes.length; i++) {
        const child = childNodes[i] as Element
        if (child.nodeType === 1 && child.tagName === 'tspan') {
          const childChanges: RemapChanges = {}
          const hasX = child.hasAttribute('x')
          const hasY = child.hasAttribute('y')
          // Remap the tspan's own point through the full matrix, falling back to
          // the parent text's raw coord for an axis the tspan does not set. Both
          // axes must pass through remap together: under a rotated/skewed matrix
          // the x output depends on y (and vice versa), so the previous code that
          // mixed a raw coord with the parent's already-remapped coord was wrong.
          if (hasX || hasY) {
            const childX = hasX ? convertToNum('x', child.getAttribute('x') ?? '0') : rawX
            const childY = hasY ? convertToNum('y', child.getAttribute('y') ?? '0') : rawY
            const childPt = remap(childX, childY)
            if (hasX) {
              childChanges.x = childPt.x
            }
            if (hasY) {
              childChanges.y = childPt.y
            }
          }

          let tspanFS = child.getAttribute('font-size')
          if (!tspanFS) {
            tspanFS = window.getComputedStyle(child).fontSize
          }
          const tspanFSNum = parseFloat(tspanFS)
          if (!isNaN(tspanFSNum)) {
            childChanges['font-size'] = tspanFSNum * Math.abs(m.a)
          }

          if (hasX || hasY || childChanges['font-size'] !== undefined) {
            assignAttributes(child, childChanges as Record<string, string | number>, 1000, true)
          }
        }
      }
      break
    }
    case 'tspan': {
      const pt = remap(changes.x ?? 0, changes.y ?? 0)
      changes.x = pt.x
      changes.y = pt.y

      // Handle tspan font-size scaling
      let tspanFS = selected.getAttribute('font-size')
      if (!tspanFS) {
        tspanFS = window.getComputedStyle(selected).fontSize
      }
      const tspanFSNum = parseFloat(tspanFS)
      if (!isNaN(tspanFSNum)) {
        changes['font-size'] = tspanFSNum * Math.abs(m.a)
      }

      finishUp()
      break
    }
    case 'g': {
      const dataStorage = svgCanvas.getDataStorage()
      const gsvg = dataStorage.get(selected, 'gsvg')
      if (gsvg) {
        assignAttributes(gsvg as Element, changes as Record<string, string | number>, 1000, true)
      }
      break
    }
    case 'polyline':
    case 'polygon': {
      changes.points?.forEach(pt => {
        const { x, y } = remap(pt.x, pt.y)
        pt.x = x
        pt.y = y
      })
      const pstr = (changes.points ?? []).map(pt => `${pt.x},${pt.y}`).join(' ')
      selected.setAttribute('points', pstr)
      break
    }
    case 'path': {
      const selectedPath = selected as SVGPathElement

      // Handle path segments
      const pathDataSegments = getPathDataReadonly(selectedPath)
      const len: number = pathDataSegments.length
      const det = m.a * m.d - m.b * m.c
      const shouldToggleArcSweep = det < 0
      changes.d = []
      for (let i = 0; i < len; ++i) {
        const seg = pathDataSegments[i]
        if (!seg) continue
        // Normalize 'Z' -> 'z': pathMap only contains lowercase 'z' (SVG spec
        // treats Z and z as equivalent for closepath -- no operands, no
        // absolute/relative distinction), but Firefox's native getPathData()
        // returns the literal letter as written in the source path.
        const t = seg.type === 'Z' ? 'z' : seg.type
        const type = pathMap.indexOf(t)
        if (type === -1) continue
        const values: number[] = seg.values || []
        const entry: PathSegEntry = { type }
        // Use ?? 0 fallbacks for noUncheckedIndexedAccess (values[] is a well-typed number array
        // populated from seg.values which is always the correct length per SVG path spec)
        switch (t.toUpperCase()) {
          case 'M':
          case 'L':
          case 'T':
            entry.x = values[0] ?? 0; entry.y = values[1] ?? 0
            break
          case 'H':
            entry.x = values[0] ?? 0
            break
          case 'V':
            entry.y = values[0] ?? 0
            break
          case 'C':
            entry.x1 = values[0] ?? 0; entry.y1 = values[1] ?? 0; entry.x2 = values[2] ?? 0; entry.y2 = values[3] ?? 0; entry.x = values[4] ?? 0; entry.y = values[5] ?? 0
            break
          case 'S':
            entry.x2 = values[0] ?? 0; entry.y2 = values[1] ?? 0; entry.x = values[2] ?? 0; entry.y = values[3] ?? 0
            break
          case 'Q':
            entry.x1 = values[0] ?? 0; entry.y1 = values[1] ?? 0; entry.x = values[2] ?? 0; entry.y = values[3] ?? 0
            break
          case 'A':
            entry.r1 = values[0] ?? 0; entry.r2 = values[1] ?? 0; entry.angle = values[2] ?? 0
            entry.largeArcFlag = values[3] ?? 0; entry.sweepFlag = values[4] ?? 0; entry.x = values[5] ?? 0; entry.y = values[6] ?? 0
            break
          default:
            break
        }
        changes.d[i] = entry
      }

      const remapOffset = (x: number, y: number) => ({ x: m.a * x + m.c * y, y: m.b * x + m.d * y })
      const isTilted = m.b !== 0 || m.c !== 0
      let pen = { x: 0, y: 0 }
      let subpathStart = pen
      changes.d.forEach((seg, i) => {
        const { type } = seg
        if (type === 1) {
          pen = subpathStart
          return
        }
        // A path's first command is absolute even when it is written 'm'.
        const isRelative = type % 2 === 1 && i > 0
        const map = isRelative ? remapOffset : remap
        // H and V leave one coordinate where the pen is.
        const end = {
          x: seg.x ?? (isRelative ? 0 : pen.x),
          y: seg.y ?? (isRelative ? 0 : pen.y)
        }
        pen = isRelative ? { x: pen.x + end.x, y: pen.y + end.y } : end
        if (type === 2 || type === 3) subpathStart = pen

        const pt = map(end.x, end.y)
        seg.x = pt.x
        seg.y = pt.y
        // A tilted horizontal or vertical line is neither, so it becomes L or l.
        if (isTilted && type >= 12 && type <= 15) seg.type = isRelative ? 5 : 4
        if (seg.x1 !== undefined && seg.y1 !== undefined) {
          const pt1 = map(seg.x1, seg.y1)
          seg.x1 = pt1.x
          seg.y1 = pt1.y
        }
        if (seg.x2 !== undefined && seg.y2 !== undefined) {
          const pt2 = map(seg.x2, seg.y2)
          seg.x2 = pt2.x
          seg.y2 = pt2.y
        }
        if (type === 10 || type === 11) {
          if (isTilted) {
            Object.assign(seg, remapEllipse(seg.r1 ?? 0, seg.r2 ?? 0, seg.angle ?? 0, m))
          } else {
            seg.r1 = Math.abs(scalew(seg.r1 ?? 0))
            seg.r2 = Math.abs(scaleh(seg.r2 ?? 0))
            if (shouldToggleArcSweep) seg.angle = -(seg.angle ?? 0)
          }
          if (shouldToggleArcSweep) seg.sweepFlag = Number(seg.sweepFlag) ? 0 : 1
        }
      })

      let dstr = ''
      ;(changes.d ?? []).forEach((seg: PathSegEntry) => {
        const { type } = seg
        const letter = pathMap[type] ?? ''
        dstr += letter
        switch (type) {
          case 1: // closepath (z) -- no operands
            break
          case 13: // relative horizontal line (h)
          case 12: // absolute horizontal line (H)
            dstr += `${seg.x} `
            break
          case 15: // relative vertical line (v)
          case 14: // absolute vertical line (V)
            dstr += `${seg.y} `
            break
          case 3: // relative move (m)
          case 5: // relative line (l)
          case 19: // relative smooth quad (t)
          case 2: // absolute move (M)
          case 4: // absolute line (L)
          case 18: // absolute smooth quad (T)
            dstr += `${seg.x},${seg.y} `
            break
          case 7: // relative cubic (c)
          case 6: // absolute cubic (C)
            dstr += `${seg.x1},${seg.y1} ${seg.x2},${seg.y2} ${seg.x},${seg.y} `
            break
          case 9: // relative quad (q)
          case 8: // absolute quad (Q)
            dstr += `${seg.x1},${seg.y1} ${seg.x},${seg.y} `
            break
          case 11: // relative elliptical arc (a)
          case 10: // absolute elliptical arc (A)
            dstr +=
              seg.r1 +
              ',' +
              seg.r2 +
              ' ' +
              seg.angle +
              ' ' +
              Number(seg.largeArcFlag) +
              ' ' +
              Number(seg.sweepFlag) +
              ' ' +
              seg.x +
              ',' +
              seg.y +
              ' '
            break
          case 17: // relative smooth cubic (s)
          case 16: // absolute smooth cubic (S)
            dstr += `${seg.x2},${seg.y2} ${seg.x},${seg.y} `
            break
          default:
            break
        }
      })

      const d = dstr.trim()
      // setAttribute('d', ...) is the authoritative write; use it directly for the
      // carefully comma-formatted dstr rather than going through setPathData() which
      // would re-serialise in its own whitespace-only format.
      selected.setAttribute('d', d)
      break
    }
    default:
      break
  }
}
