/* Coordinate remapping for SVG elements. */
/**
 * Manipulating coordinates.
 * @module coords
 * @license MIT
 */

import { warn } from '../common/logger.js'

import {
  assignAttributes,
  getBBox,
  getHref,
  getHrefElem,
  getRefElem,
  getShownValue,
  findDefs
} from './utilities.js'
import {
  transformPoint,
  transformListToTransform,
  matrixMultiply,
  transformBox,
  getTransformList,
  tidyMatrix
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

/** `initial` is what the attribute means when the gradient does not set it. */
const flipAttributeInBoxUnits = (elem: Element, attr: string, initial?: string): void => {
  const value = elem.getAttribute(attr) ?? initial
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

/** An attribute of a gradient, or of the first one that has it along the hrefs. */
const getGradientAttribute = (gradient: Element, name: string): string | null => {
  const seen = new Set<Element>()
  for (let grad: Element | null = gradient; grad && !seen.has(grad); grad = getHrefElem(grad)) {
    if (grad.hasAttribute(name)) return grad.getAttribute(name)
    seen.add(grad)
  }
  return null
}

/**
 * Whether {@link remapElement} can mirror the element's fill and stroke along with its
 * geometry. It gives the element a mirrored copy of a box-relative gradient; patterns, user-space
 * gradients, and paint that does not come from the element's own attribute only follow the
 * element's transform.
 */
export const canMirrorPaint = (elem: Element): boolean =>
  ['fill', 'stroke'].every(type => {
    const paint = getRefElem(getShownValue(elem, type))
    return !paint || (
      getRefElem(elem.getAttribute(type)) === paint &&
      !(elem as SVGElement).style.getPropertyValue(type) &&
      ['linearGradient', 'radialGradient'].includes(paint.tagName) &&
      getGradientAttribute(paint, 'gradientUnits') !== 'userSpaceOnUse'
    )
  })

/** The font size of an element in pixels, as set by itself or by what is around it. */
const getFontSize = (elem: Element): number =>
  Number(elem.getAttribute('font-size')) || parseFloat(window.getComputedStyle(elem).fontSize)

/**
 * The numbers in an `x` or `y`, which can give each letter of a text its own place. Units of the font depend
 * on the font of this very element, so the browser has to say what they come to. It may not read all units
 * there, and draws the letters without the places then: those have no number.
 */
export const readPositions = (elem: Element, attr: 'x' | 'y'): number[] => {
  const values = (elem.getAttribute(attr) ?? '').split(/[\s,]+/).filter(Boolean)
  const lengths = (elem as Partial<SVGTextPositioningElement>)[attr]?.baseVal
  if (!lengths || !values.some(value => /[a-z]$/i.test(value))) return values.map(value => convertToNum(attr, value))
  return Array.from({ length: lengths.numberOfItems }, (_, i) =>
    values[i]?.endsWith('%') ? convertToNum(attr, values[i]) : lengths.getItem(i).value)
}

/** The units that hang on the font size of the element itself. Those of the root, as rem, do not grow with it. */
const FONT_UNITS = new Set(['em', 'ex', 'cap', 'ch', 'ic', 'lh'])

/** The lengths in a `dx` or `dy` times a factor. Those in a unit of the font grow with its size by themselves. */
const scaleLengths = (lengths: string, factor: number): string =>
  lengths.replace(/([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)([a-z%]*)/gi, (length, value: string, unit: string) =>
    FONT_UNITS.has(unit.toLowerCase()) ? length : `${Number(value) * factor}${unit}`)

/** Shapes whose own attributes can hold their mirror image. */
const MIRRORABLE_SHAPES = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polygon', 'polyline'])

/** Shapes that draw markers. */
const MARKER_SHAPES = new Set(['path', 'line', 'polygon', 'polyline'])

/**
 * Whether new geometry alone gives the element's mirror image. A clip path, a mask, a filter, markers
 * and the start of a dash pattern would keep the side they are on.
 */
export const canMirrorGeometry = (elem: Element): boolean => {
  const shows = (name: string): boolean => !['', 'none'].includes(getShownValue(elem, name))
  return MIRRORABLE_SHAPES.has(elem.tagName) && canMirrorPaint(elem) &&
    !['clip-path', 'mask', 'filter'].some(shows) &&
    !(MARKER_SHAPES.has(elem.tagName) && ['marker-start', 'marker-mid', 'marker-end'].some(shows)) &&
    !(shows('stroke-dasharray') && shows('stroke'))
}

/** Applies coordinate changes to an element based on the given matrix. */
export const remapElement = (selected: Element, changes: RemapChanges, matrix: SVGMatrix): void => {
  // Float noise is no tilt and no change of size
  const m = tidyMatrix(matrix)
  const remap = (x: number, y: number) => transformPoint(x, y, m)
  const scalew = (w: number): number => m.a * w
  const scaleh = (h: number): number => m.d * h

  const finishUp = (): void => {
    assignAttributes(selected, changes as Record<string, string | number>, 1000, true)
  }

  const box = getBBox(selected)

  // Handle gradients and patterns
  ;['fill', 'stroke'].forEach(type => {
    if (m.a < 0 || m.d < 0) {
      const grad = getRefElem(selected.getAttribute(type))
      if (!grad) return

      const tagName = (grad.tagName || '').toLowerCase()
      if (!['lineargradient', 'radialgradient'].includes(tagName)) return

      // userSpaceOnUse gradients do not need object-bounding-box correction.
      if (getGradientAttribute(grad, 'gradientUnits') === 'userSpaceOnUse') return

      const newgrad = grad.cloneNode(true) as Element
      // Its own ends are not where it runs when it has a transform, nor all there is to it with an href
      const flipsTransform = grad.hasAttribute('gradientTransform') || Boolean(getHref(grad))
      if (flipsTransform) {
        const mirror = `matrix(${m.a < 0 ? -1 : 1},0,0,${m.d < 0 ? -1 : 1},${m.a < 0 ? 1 : 0},${m.d < 0 ? 1 : 0})`
        const before = getGradientAttribute(grad, 'gradientTransform') ?? ''
        newgrad.setAttribute('gradientTransform', before.startsWith(mirror)
          ? before.slice(mirror.length).trim()
          : `${mirror} ${before}`.trim())
      }
      if (m.a < 0 && !flipsTransform) {
        // Flip x
        if (tagName === 'lineargradient') {
          flipAttributeInBoxUnits(newgrad, 'x1', '0%')
          flipAttributeInBoxUnits(newgrad, 'x2', '100%')
        } else {
          flipAttributeInBoxUnits(newgrad, 'cx')
          flipAttributeInBoxUnits(newgrad, 'fx')
        }
      }

      if (m.d < 0 && !flipsTransform) {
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
      const isTilted = m.b !== 0 || m.c !== 0
      /** The new `x` and `y` of an element that gives its letters these places, inside one at the parent's place. */
      const remapPlaces = (xs: number[], ys: number[], parentX: number, parentY: number): Record<string, string> => {
        // A letter without a y of its own stands as high as the one before it
        const points = Array.from({ length: Math.max(xs.length, ys.length) }, (_, i) =>
          remap(xs[i] ?? xs.at(-1) ?? parentX, ys[i] ?? ys.at(-1) ?? parentY))
        const places: Record<string, string> = {}
        for (const [axis, list] of [['x', xs], ['y', ys]] as const) {
          // Under a rotated or skewed matrix, x depends on y and the other way round, so each letter needs both
          const moved = isTilted ? points : points.slice(0, list.length)
          if (moved.length) places[axis] = moved.map(point => point[axis]).join(' ')
        }
        return places
      }

      // A text that places each of its letters has a list, which the number in `changes` cannot tell
      const [xs, ys] = (['x', 'y'] as const).map((axis) => {
        const list = readPositions(selected, axis)
        return list.length > 1 ? list : [changes[axis] ?? 0]
      }) as [number[], number[]]
      for (const [axis, places] of Object.entries(remapPlaces(xs, ys, 0, 0))) {
        changes[axis] = places.includes(' ') ? places : Number(places)
      }
      /** The new `dx` and `dy` of an element that has them. */
      const growDistances = (elem: Element): Record<string, string> => {
        const distances: Record<string, string> = {}
        for (const [attr, factor] of [['dx', Math.hypot(m.a, m.b)], ['dy', Math.hypot(m.c, m.d)]] as const) {
          const lengths = elem.getAttribute(attr)
          if (lengths && factor !== 1) distances[attr] = scaleLengths(lengths, factor)
        }
        return distances
      }
      // Assume uniform scaling and use m.a
      const growth = Math.abs(m.a)
      const growFont = (elem: Element): Record<string, number> => {
        const size = getFontSize(elem)
        return growth === 1 || isNaN(size) ? {} : { 'font-size': size * growth }
      }
      Object.assign(changes, growDistances(selected), growFont(selected))

      // Read every part before anything is written: a size in em or percent depends on that of the text around it
      const parts: Array<{ part: Element, attrs: Record<string, string | number> }> = []
      const readParts = (parent: Element, parentX: number, parentY: number): void => {
        for (const child of parent.children) {
          if (child.tagName !== 'tspan' && child.tagName !== 'a') continue
          // Only a tspan has places. A part without a font size of its own follows what is around it.
          const [xs, ys] = child.tagName === 'tspan' ? [readPositions(child, 'x'), readPositions(child, 'y')] : [[], []]
          parts.push({
            part: child,
            attrs: {
              ...remapPlaces(xs, ys, parentX, parentY),
              ...growDistances(child),
              ...(child.hasAttribute('font-size') ? growFont(child) : {})
            }
          })
          readParts(child, xs[0] ?? parentX, ys[0] ?? parentY)
        }
      }
      readParts(selected, xs[0] ?? 0, ys[0] ?? 0)

      finishUp()
      for (const { part, attrs } of parts) assignAttributes(part, attrs, 1000, true)
      break
    }
    case 'tspan': {
      const pt = remap(changes.x ?? 0, changes.y ?? 0)
      changes.x = pt.x
      changes.y = pt.y

      const growth = Math.abs(m.a)
      const fontSize = getFontSize(selected)
      if (growth !== 1 && !isNaN(fontSize)) changes['font-size'] = fontSize * growth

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
          const isArcTilted = (seg.angle ?? 0) % 180 !== 0
          if (isTilted || (isArcTilted && Math.abs(m.a) !== Math.abs(m.d))) {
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
