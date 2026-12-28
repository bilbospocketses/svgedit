/* eslint-disable @typescript-eslint/no-non-null-assertion, @typescript-eslint/no-unsafe-assignment,
   @typescript-eslint/no-unsafe-member-access,
   @typescript-eslint/no-unsafe-argument -- ISvgCanvas any-typed API; DOM traversal uses non-null assertions */
/**
 * Tools for svg.
 * @module svg
 * @license MIT
 */

import { jsPDF as JsPDF } from 'jspdf'
import 'svg2pdf.js'
import * as history from './history.js'
import { error, warn } from '../common/logger.js'
import { isSameOriginHttpUrl } from './url-policy.js'
import {
  text2xml,
  cleanupElement,
  findDefs,
  setHref,
  preventClickDefault,
  toXml,
  getStrokedBBoxDefaultVisible,
  getBBox as utilsGetBBox,
  hashCode,
  getElement,
  getHrefElem,
  getRefElem
} from './utilities.js'
import {
  transformPoint,
  transformListToTransform,
  getTransformList
} from './math.js'
import { convertUnit, shortFloat, convertToNum } from './units.js'
import { isChrome } from '../common/browser.js'
import * as pathModule from './path.js'
import { NS } from './namespaces.js'
import * as draw from './draw.js'
import { recalculateDimensions } from './recalculate.js'
import { findUnusedDefs } from './unused-defs.js'
import { findById, readHrefIds, readUrlIds, renameUrlIds } from './used-ids.js'
import { isValueTyped } from './blur-event.js'
import { getParents, getClosest } from '../common/util.js'

const { InsertElementCommand, BatchCommand } = history

import type { ISvgCanvas } from './svgcanvas-types.js'

let svgCanvas = null as unknown as ISvgCanvas

/**
 * @function module:svg-exec.init
 * Initializes the svg-exec module and registers its methods on the canvas instance.
 */
export const init = (canvas: ISvgCanvas): void => {
  svgCanvas = canvas
  svgCanvas.setSvgString = setSvgString
  svgCanvas.importSvgString = importSvgString
  svgCanvas.uniquifyElems = uniquifyElemsMethod
  svgCanvas.setUseData = setUseDataMethod
  svgCanvas.convertGradients = convertGradientsMethod
  svgCanvas.removeUnusedDefElems = removeUnusedDefElemsMethod
  svgCanvas.svgCanvasToString = svgCanvasToString
  svgCanvas.svgToString = svgToString
  svgCanvas.embedImage = embedImage
  svgCanvas.rasterExport = rasterExport
  svgCanvas.exportPDF = exportPDF
}

/**
 * Main function to set up the SVG content for output.
 * @function module:svgcanvas.SvgCanvas#svgCanvasToString
 */
const svgCanvasToString = (): string => {
  svgCanvas.removeUnusedDefElems()

  // A path that is being drawn goes on.
  if (!svgCanvas.getDrawnPath()) { svgCanvas.pathActions.clear(true) }

  // Keep generator comment on top
  const childNodesElems = svgCanvas.getSvgContent().childNodes as NodeList
  childNodesElems.forEach((node: Node, i: number) => {
    if (i && node.nodeType === 8 && (node as Comment).data.includes('Created with')) {
      svgCanvas.getSvgContent().firstChild!.before(node)
    }
  })

  if (svgCanvas.getCurrentGroup()) {
    // What is being typed for a shape in the group is an edit like any other, and whoever types it goes on.
    // So does whoever has begun something there.
    if (isValueTyped(svgCanvas) || getUnfinished().length) { return draw.withoutDisabling(writeContent) }
    // Move out of in-group editing mode
    draw.leaveContext()
    svgCanvas.selectOnly([svgCanvas.getCurrentGroup()!])
  }
  return writeContent()
}

/** What the pen and the tools of extensions have begun and not finished. It is on the screen, but in no text and no picture. */
const getUnfinished = (): Element[] =>
  [svgCanvas.getDrawnPath(), ...svgCanvas.runExtensions({ action: 'getUnfinished' }) as (Element | undefined)[] | undefined ?? []]
    .filter((elem): elem is Element => Boolean(elem?.isConnected))

/** Runs this while nothing unfinished is in the drawing. */
const withoutUnfinished = <T>(run: () => T): T => {
  const putBack = getUnfinished().map((elem) => {
    const { parentNode, nextSibling } = elem
    elem.remove()
    return () => parentNode?.insertBefore(elem, nextSibling)
  })
  try {
    return run()
  } finally {
    putBack.reverse().forEach(put => put())
  }
}

/** A copy of the drawing for a picture. An open group stays open, and what is around it is as strong as in the file. */
const copyDrawing = (): Element =>
  draw.withoutDisabling(() => withoutUnfinished(() => svgCanvas.getSvgContent().cloneNode(true) as Element))

/** The drawing as text, as it is now. */
const writeContent = (): string => {
  const nakedSvgs: Element[] = []

  // Unwrap gsvg if it has no special attributes (only id and style)
  const gsvgElems = svgCanvas.getSvgContent().querySelectorAll('g[data-gsvg]')
  Array.prototype.forEach.call(gsvgElems, (element: Element) => {
    const attrs = element.attributes
    let len = attrs.length
    for (let i = 0; i < len; i++) {
      if (attrs[i]?.nodeName === 'id' || attrs[i]?.nodeName === 'style') {
        len--
      }
    }
    // No significant attributes, so ungroup
    if (len <= 0) {
      const svg = element.firstChild as Element
      nakedSvgs.push(svg)
      element.replaceWith(svg)
    }
  })
  const output = withoutUnfinished(() => svgCanvas.svgToString(svgCanvas.getSvgContent(), 0))

  // Rewrap gsvg
  if (nakedSvgs.length) {
    Array.prototype.forEach.call(nakedSvgs, (el: Element) => {
      svgCanvas.groupSvgElem(el)
    })
  }

  return output
}

/**
 * Sub function ran on each SVG element to convert it to a string as desired.
 * @function module:svgcanvas.SvgCanvas#svgToString
 */
const svgToString = (elem: Element, indent: number): string => {
  const curConfig = svgCanvas.getCurConfig() as { baseUnit: string; dynamicOutput?: boolean }
  const nsMap = svgCanvas.getNsMap()
  const out: string[] = []
  const unit = curConfig.baseUnit
  const unitRe = new RegExp(`^-?[\\d\\.]+${unit}$`)

  if (elem) {
    cleanupElement(elem)
    const attrs = [...elem.attributes]
    const childs = elem.childNodes
    attrs.sort((a, b) => {
      return a.name > b.name ? -1 : 1
    })

    for (let i = 0; i < indent; i++) {
      out.push(' ')
    }
    out.push('<')
    out.push(elem.localName)
    if (elem.id === 'svgcontent') {
      // Process root element separately
      const res = svgCanvas.getResolution() as { w: number | string; h: number | string }

      let vb = ''
      if (curConfig.dynamicOutput) {
        vb = elem.getAttribute('viewBox') ?? ''
        if (!vb) {
          vb = [0, 0, res.w, res.h].join(' ')
        }
        out.push(` viewBox="${vb}" xmlns="${NS.SVG}"`)
      } else {
        if (unit !== 'px') {
          res.w = convertUnit(Number(res.w), unit) + unit
          res.h = convertUnit(Number(res.h), unit) + unit
        }
        out.push(
          ' width="' + res.w + '" height="' + res.h + '" xmlns="' + NS.SVG + '"'
        )
      }

      const nsuris: Record<string, boolean> = {}

      // Check elements for namespaces, add if found
      const csElements = elem.querySelectorAll('*')
      const cElements = Array.prototype.slice.call(csElements) as Element[]
      cElements.push(elem)
      Array.prototype.forEach.call(cElements, (el: Element) => {
        const uri = el.namespaceURI
        if (
          uri &&
          !nsuris[uri] &&
          nsMap[uri] &&
          nsMap[uri] !== 'xmlns' &&
          nsMap[uri] !== 'xml'
        ) {
          nsuris[uri] = true
          out.push(` xmlns:${nsMap[uri]}="${uri}"`)
        }
        if (el.attributes.length > 0) {
          for (const [, attr] of Object.entries(el.attributes)) {
            const u = (attr).namespaceURI
            if (u && !nsuris[u] && nsMap[u] !== 'xmlns' && nsMap[u] !== 'xml') {
              nsuris[u] = true
              out.push(` xmlns:${nsMap[u]}="${u}"`)
            }
          }
        }
      })

      let i = attrs.length
      const attrNames = [
        'width',
        'height',
        'xmlns',
        'x',
        'y',
        'viewBox',
        'id',
        'overflow'
      ]
      while (i--) {
        const attr = attrs[i]
        if (!attr) continue
        const attrVal = toXml(attr.value)

        // Namespaces have already been dealt with, so skip
        if (attr.nodeName.startsWith('xmlns:')) {
          continue
        }

        // only serialize attributes we don't use internally
        if (
          attrVal !== '' &&
          !attrNames.includes(attr.localName) &&
          (!attr.namespaceURI || nsMap[attr.namespaceURI])
        ) {
          out.push(' ')
          out.push(attr.nodeName)
          out.push('="')
          out.push(attrVal)
          out.push('"')
        }
      }
    } else {
      // Skip empty defs
      if (elem.nodeName === 'defs' && !elem.firstChild) {
        return ''
      }

      // Audit-flagged: preserve _moz-math-font-style removal (svg-exec.ts:252)
      const mozAttrs = ['-moz-math-font-style', '_moz-math-font-style']
      for (let i = attrs.length - 1; i >= 0; i--) {
        const attr = attrs[i]
        if (!attr) continue
        let attrVal = toXml(attr.value)
        // remove bogus attributes added by Gecko
        if (mozAttrs.includes(attr.localName)) {
          continue
        }
        if (attrVal === 'null') {
          const styleName = attr.localName.replace(/-[a-z]/g, (s: string) =>
            (s[1] ?? '').toUpperCase()
          )
          // Not only a property of its own: Firefox has them one level up.
          if (styleName in (elem as HTMLElement).style) {
            continue
          }
        }
        if (attrVal !== '') {
          if (attrVal.startsWith('pointer-events')) {
            continue
          }
          if (attr.localName === 'class' && attrVal.startsWith('se_')) {
            continue
          }
          out.push(' ')
          if (attr.localName === 'd') {
            attrVal = svgCanvas.pathActions.convertPath(elem as SVGPathElement, true)
          }
          if (!isNaN(Number(attrVal))) {
            attrVal = String(shortFloat(attrVal))
          } else if (unitRe.test(attrVal)) {
            attrVal = String(shortFloat(attrVal)) + unit
          }

          // Embed images when saving
          if (
            svgCanvas.getSvgOptionApply() &&
            elem.nodeName === 'image' &&
            attr.localName === 'href' &&
            svgCanvas.getSvgOptionImages() &&
            svgCanvas.getSvgOptionImages() === 'embed'
          ) {
            const img = svgCanvas.getEncodableImages(attrVal) as string | false
            if (img) {
              attrVal = img
            }
          }

          // map various namespaces to our fixed namespace prefixes
          if (
            !attr.namespaceURI ||
            attr.namespaceURI === NS.SVG ||
            nsMap[attr.namespaceURI]
          ) {
            out.push(attr.nodeName)
            out.push('="')
            out.push(attrVal)
            out.push('"')
          }
        }
      }
    }

    if (elem.hasChildNodes()) {
      out.push('>')
      indent++
      let bOneLine = false

      for (let i = 0; i < childs.length; i++) {
        const child = childs.item(i)
        if (!child) continue
        switch (child.nodeType) {
          case 1: // element node
            out.push('\n')
            out.push(svgCanvas.svgToString(child as Element, indent))
            break
          case 3: {
            // text node
            const str = (child.nodeValue ?? '').trim()
            if (str !== '') {
              bOneLine = true
              out.push(String(toXml(str)))
            }
            break
          }
          case 4: // cdata node
            out.push('\n')
            out.push(new Array(indent + 1).join(' '))
            out.push('<![CDATA[')
            out.push(child.nodeValue ?? '')
            out.push(']]>')
            break
          case 8: // comment
            out.push('\n')
            out.push(new Array(indent + 1).join(' '))
            out.push('<!--')
            out.push((child as Comment).data)
            out.push('-->')
            break
        } // switch on node type
      }
      indent--
      if (!bOneLine) {
        out.push('\n')
        for (let i = 0; i < indent; i++) {
          out.push(' ')
        }
      }
      out.push('</')
      out.push(elem.localName)
      out.push('>')
    } else {
      out.push('/>')
    }
  }
  return out.join('')
} // end svgToString()

/** A drawing, and what the canvas keeps about it. */
interface DrawingState {
  content: SVGSVGElement
  drawing: draw.Drawing
  removedElements: Record<string, Element>
  removedIds: Set<string>
  width: number
  height: number
}

const readDrawing = (): DrawingState => ({
  content: svgCanvas.getSvgContent(),
  drawing: svgCanvas.getCurrentDrawing(),
  removedElements: svgCanvas.removedElements,
  removedIds: svgCanvas.removedIds,
  width: svgCanvas.contentW,
  height: svgCanvas.contentH
})

/** Makes the canvas work with this drawing. Its root has to be put in the page as well. */
const writeDrawing = ({ content, drawing, removedElements, removedIds, width, height }: DrawingState): void => {
  svgCanvas.setSvgContent(content)
  svgCanvas.currentDrawing = drawing
  svgCanvas.removedElements = removedElements
  svgCanvas.removedIds = removedIds
  svgCanvas.contentW = width
  svgCanvas.contentH = height
}

const announceNonce = (): void => {
  const nonce = svgCanvas.getCurrentDrawing().getNonce() as string | null
  if (nonce) svgCanvas.call('setnonce', nonce)
  else svgCanvas.call('unsetnonce')
}

/** Puts one whole drawing in the place of another. Undo and redo both swap the two. */
class SwapDrawingCommand extends history.Command {
  override type (): string { return 'SwapDrawingCommand' }

  /** The drawing that is not on screen. */
  #other: DrawingState

  constructor (before: DrawingState, text: string) {
    super()
    this.text = text
    this.elem = svgCanvas.getSvgContent()
    this.#other = before
  }

  #swap (): void {
    const shown = readDrawing()
    const { content, width, height } = this.#other
    shown.content.replaceWith(content)
    writeDrawing(this.#other)
    // The zoom can have changed while this drawing was off screen.
    content.setAttribute('width', String(width * svgCanvas.getZoom()))
    content.setAttribute('height', String(height * svgCanvas.getZoom()))
    pathModule.clearData()
    announceNonce()
    this.#other = shown
    this.elem = content
  }

  apply (handler: history.HistoryEventHandler | null): void { super.apply(handler, () => { this.#swap() }) }

  unapply (handler: history.HistoryEventHandler | null): void { super.unapply(handler, () => { this.#swap() }) }
}

/**
 * This function sets the current drawing as the input SVG XML.
 * @function module:svgcanvas.SvgCanvas#setSvgString
 * @param [preventUndo=false] - Indicates if we want to do the
 * changes without adding them to the undo stack - e.g. for initializing a
 * drawing on page load.
 * @fires module:svgcanvas.SvgCanvas#event:setnonce
 * @fires module:svgcanvas.SvgCanvas#event:unsetnonce
 * @fires module:svgcanvas.SvgCanvas#event:changed
 * @returns This function returns `false` if the set was
 *     unsuccessful, `true` otherwise. When unsuccessful, the old drawing stays.
 */
const setSvgString = (xmlString: string, preventUndo?: boolean): boolean => {
  const curConfig = svgCanvas.getCurConfig() as { show_outside_canvas?: boolean; dimensions?: number[] }
  const dataStorage = svgCanvas.getDataStorage()
  const before = readDrawing()
  const { nextSibling } = before.content
  let isLoaded = false
  try {
    // convert string into XML document
    const newDoc = text2xml(xmlString)
    const root = newDoc.firstElementChild
    if (root && (root.namespaceURI !== NS.SVG || root.localName !== 'svg')) {
      return false
    }

    svgCanvas.prepareSvg(newDoc)

    // What is still open ends in the old drawing. Later it would reach into the new one.
    svgCanvas.endOpenActions()

    // remove old svg document
    before.content.remove()

    // set new svg document
    if (svgCanvas.getDOMDocument().adoptNode) {
      svgCanvas.setSvgContent(
        svgCanvas.getDOMDocument().adoptNode(newDoc.documentElement) as unknown as SVGSVGElement
      )
    } else {
      svgCanvas.setSvgContent(
        svgCanvas.getDOMDocument().importNode(newDoc.documentElement, true) as unknown as SVGSVGElement
      )
    }

    svgCanvas.getSvgRoot().append(svgCanvas.getSvgContent())
    const content = svgCanvas.getSvgContent() as Element

    svgCanvas.currentDrawing = new draw.Drawing(
      svgCanvas.getSvgContent(),
      svgCanvas.getIdPrefix()
    )
    // A shape on the clipboard can still need one, so the new drawing has copies of its own.
    svgCanvas.removedElements = Object.create(null) as Record<string, Element>
    svgCanvas.removedIds = new Set()
    for (const [id, def] of Object.entries(before.removedElements)) {
      svgCanvas.setRemovedElements(id, def.cloneNode(true) as Element)
    }

    // change image href vals if possible
    const elements = content.querySelectorAll('image')
    Array.prototype.forEach.call(elements, (image: Element) => {
      preventClickDefault(image)
      const val = svgCanvas.getHref(image)
      if (val) {
        if (val.startsWith('data:')) {
          const m = val.match(/svgedit_url=(.*?);/)
          if (m) {
            const url = decodeURIComponent(m[1] ?? '')
            const iimg = new Image()
            iimg.addEventListener('load', () => {
              setHref(image, val)
            })
            iimg.src = url
          }
        }
        // Add to encodableImages if it loads
        void svgCanvas.embedImage(val)
      }
    })
    // Duplicate id replace changes
    const nodes = content.querySelectorAll('[id]')
    const ids = Object.create(null) as Record<string, number>
    const totalNodes = nodes.length

    for (let i = 0; i < totalNodes; i++) {
      const node = nodes[i]
      if (!node) continue
      const currentId = node.id ? node.id : 'undefined'
      if (isNaN(ids[currentId] ?? NaN)) {
        ids[currentId] = 0
      }
      ids[currentId] = (ids[currentId] ?? 0) + 1
    }

    Object.entries(ids).forEach(([key, value]) => {
      if (value > 1) {
        // Match against the already-collected [id] nodes by id property — an
        // untrusted id interpolated into a `[id="…"]` selector throws on a quote
        // and aborts the whole import (#37).
        const dupes = Array.prototype.filter.call(nodes, (n: Element) => n.id === key) as Element[]
        for (let i = 1; i < dupes.length; i++) {
          dupes[i]?.setAttribute('id', svgCanvas.getNextId())
        }
      }
    })

    // Wrap child SVGs in group elements
    const svgElements = content.querySelectorAll('svg')
    Array.prototype.forEach.call(svgElements, (element: Element) => {
      // Skip if it's in a <defs>
      if (getClosest(element.parentNode as Element | null, 'defs')) {
        return
      }

      // Audit-flagged: uniquifyElems on svg import (svg-exec.ts:516 setUseData) — preserve
      svgCanvas.uniquifyElems(element)

      const pa = element.parentNode as Element
      if (pa.childNodes.length === 1 && pa.nodeName === 'g') {
        dataStorage.put(pa, 'gsvg', element)
        pa.id = pa.id || svgCanvas.getNextId()
      } else {
        svgCanvas.groupSvgElem(element)
      }
    })

    // Audit-flagged: setUseData on undo/redo of object addition (svg-exec.ts:516) — preserve as-is
    svgCanvas.setUseData(content)

    svgCanvas.convertGradients(content)

    const attrs: Record<string, string | number> = {
      id: 'svgcontent',
      overflow: curConfig.show_outside_canvas ? 'visible' : 'hidden'
    }

    let percs = false

    // determine proper size
    if (content.getAttribute('viewBox')) {
      const viBox = content.getAttribute('viewBox') ?? ''
      const vb = viBox.split(/[ ,]+/)
      const vbWidth = Number(vb[2])
      const vbHeight = Number(vb[3])
      if (Number.isFinite(vbWidth)) {
        attrs.width = vbWidth
      }
      if (Number.isFinite(vbHeight)) {
        attrs.height = vbHeight
      }
    } else {
      ;(['width', 'height'] as const).forEach((dim) => {
        const val = content.getAttribute(dim) ?? '100%'
        if (String(val).slice(-1) === '%') {
          percs = true
        } else {
          attrs[dim] = convertToNum(dim, val)
        }
      })
    }

    // identify layers
    draw.identifyLayers()

    // Give ID for any visible layer children missing one
    const chiElems = content.children
    Array.prototype.forEach.call(chiElems, (chiElem: Element) => {
      const visElems = chiElem.querySelectorAll(svgCanvas.getVisElems())
      Array.prototype.forEach.call(visElems, (elem: Element) => {
        if (!elem.id) {
          elem.id = svgCanvas.getNextId()
        }
      })
    })

    // Percentage width/height, so let's base it on visible elements
    if (percs) {
      const bb = getStrokedBBoxDefaultVisible()
      if (bb && typeof bb === 'object') {
        attrs.width = bb.width + bb.x
        attrs.height = bb.height + bb.y
      } else {
        if (attrs.width === null || attrs.width === undefined) {
          attrs.width = 100
        }
        if (attrs.height === null || attrs.height === undefined) {
          attrs.height = 100
        }
      }
    }

    // Just in case negative numbers are given or
    // result from the percs calculation
    if (!Number.isFinite(Number(attrs.width)) || Number(attrs.width) <= 0) {
      attrs.width = 100
    }
    if (!Number.isFinite(Number(attrs.height)) || Number(attrs.height) <= 0) {
      attrs.height = 100
    }

    for (const [key, value] of Object.entries(attrs)) {
      content.setAttribute(key, String(value))
    }
    svgCanvas.contentW = Number(attrs.width)
    svgCanvas.contentH = Number(attrs.height)

    // Nothing below depends on the file, so from here on the new drawing stays.
    isLoaded = true

    // retrieve or set the nonce
    announceNonce()

    // reset zoom
    svgCanvas.setZoom(1)

    svgCanvas.clearSelection()
    pathModule.clearData()
    svgCanvas.getSvgRoot().append(svgCanvas.selectorManager.selectorParentGroup!)

    if (!preventUndo) svgCanvas.addCommandToHistory(new SwapDrawingCommand(before, 'Change Source'))
    svgCanvas.call('sourcechanged', [svgCanvas.getSvgContent()])
  } catch (e) {
    error('Error setting SVG string', e, 'svg-exec')
    if (!isLoaded) {
      const newContent = svgCanvas.getSvgContent()
      if (newContent !== before.content) { newContent.remove() }
      if (!before.content.isConnected) { svgCanvas.getSvgRoot().insertBefore(before.content, nextSibling) }
      writeDrawing(before)
    }
  }

  return isLoaded
}

/**
 * This function imports the input SVG XML as a `<symbol>` in the `<defs>`, then adds a
 * `<use>` to the current layer.
 * @function module:svgcanvas.SvgCanvas#importSvgString
 * @param [preserveDimension] - A boolean to force to preserve initial dimension of the imported svg
 * @fires module:svgcanvas.SvgCanvas#event:changed
 * @returns This function returns null if the import was unsuccessful, or the element otherwise.
 */
const importSvgString = (xmlString: string, preserveDimension?: boolean): Element | null => {
  const dataStorage = svgCanvas.getDataStorage()
  let j: number
  let ts: string
  let useEl: Element | undefined
  try {
    // Get unique ID
    const uid = String(hashCode(xmlString))

    let useExisting = false
    // Look for symbol and make sure symbol exists in image
    if (svgCanvas.getImportIds(uid) && svgCanvas.getImportIds(uid).symbol) {
      const parents = getParents(svgCanvas.getImportIds(uid).symbol, '#svgroot')
      if (parents?.length) {
        useExisting = true
      } else {
        svgCanvas.setImportIds(uid, null)
      }
    }

    const batchCmd = new BatchCommand('Import Image')
    let symbol: Element
    if (useExisting) {
      symbol = svgCanvas.getImportIds(uid).symbol
      ts = svgCanvas.getImportIds(uid).xform
    } else {
      // convert string into XML document
      const newDoc = text2xml(xmlString)

      svgCanvas.prepareSvg(newDoc)

      // import new svg document into our document
      const svg: Element = svgCanvas.getDOMDocument().adoptNode
        ? svgCanvas.getDOMDocument().adoptNode(newDoc.documentElement)
        : svgCanvas.getDOMDocument().importNode(newDoc.documentElement, true)

      svgCanvas.uniquifyElems(svg)

      const innerw = convertToNum('width', svg.getAttribute('width') ?? '')
      const innerh = convertToNum('height', svg.getAttribute('height') ?? '')
      const innervb = svg.getAttribute('viewBox')
      // if no explicit viewbox, create one out of the width and height
      const vb: number[] = innervb ? innervb.split(/[ ,]+/).map(Number) : [0, 0, innerw, innerh]
      for (j = 0; j < 4; ++j) {
        vb[j] = Number(vb[j] ?? 0)
      }

      const rawCanvash = Number(svgCanvas.getSvgContent().getAttribute('height'))
      const canvash =
        Number.isFinite(rawCanvash) && rawCanvash > 0
          ? rawCanvash
          : (Number(svgCanvas.getCurConfig().dimensions?.[1]) || 100)

      const vbMinX = vb[0] ?? 0
      const vbMinY = vb[1] ?? 0
      const vbWidth = vb[2] ?? 0
      const vbHeight = vb[3] ?? 0
      const importW = Number.isFinite(vbWidth) && vbWidth > 0 ? vbWidth : (innerw > 0 ? innerw : 100)
      const importH = Number.isFinite(vbHeight) && vbHeight > 0 ? vbHeight : (innerh > 0 ? innerh : 100)
      const safeImportW = Number.isFinite(importW) && importW > 0 ? importW : 100
      const safeImportH = Number.isFinite(importH) && importH > 0 ? importH : 100
      const scale = safeImportH > safeImportW
        ? canvash / 3 / safeImportH
        : canvash / 3 / safeImportW

      // Account for non-zero viewBox origin + scale
      const originOffset = (vbMinX !== 0 || vbMinY !== 0)
        ? `translate(${-vbMinX},${-vbMinY}) `
        : ''
      ts = `translate(0) scale(${scale}) ${originOffset}translate(0)`

      symbol = svgCanvas.getDOMDocument().createElementNS(NS.SVG, 'symbol')
      while (svg.firstChild) {
        const first = svg.firstChild
        symbol.append(first)
      }
      const attrs = svg.attributes
      for (const attr of Array.from(attrs)) {
        symbol.setAttribute(attr.nodeName, attr.value)
      }
      symbol.id = svgCanvas.getNextId()

      // Store data
      svgCanvas.setImportIds(uid, {
        symbol,
        xform: ts
      })

      findDefs().append(symbol)
      batchCmd.addSubCommand(new InsertElementCommand(symbol))
    }

    useEl = svgCanvas.getDOMDocument().createElementNS(NS.SVG, 'use')
    useEl.id = svgCanvas.getNextId()
    svgCanvas.setHref(useEl, '#' + symbol.id)
    ;(
      svgCanvas.getCurrentGroup() ||
      svgCanvas.getCurrentDrawing().getCurrentLayer()
    )!.append(useEl)
    batchCmd.addSubCommand(new InsertElementCommand(useEl))
    svgCanvas.clearSelection()

    if (!preserveDimension) {
      useEl.setAttribute('transform', ts)
      recalculateDimensions(useEl)
    }
    dataStorage.put(useEl, 'symbol', symbol)
    dataStorage.put(useEl, 'ref', symbol)
    svgCanvas.addToSelection([useEl])

    svgCanvas.addCommandToHistory(batchCmd)
    svgCanvas.call('changed', [svgCanvas.getSvgContent()])
  } catch (e) {
    // Audit-flagged: console.error vs error() logger (svg-exec.ts:985) — preserve as-is
    error('Error importing SVG string', e, 'svg-exec')
    return null
  }

  // we want to return the element so we can automatically select it
  return useEl ?? null
}

/**
 * Converts a given image file to a data URL when possible, then runs a given callback.
 * @function module:svgcanvas.SvgCanvas#embedImage
 * @returns Resolves to a Data URL (string|false)
 */
const embedImage = (src: string): Promise<string | false> => {
  return new Promise((resolve, reject) => {
    const imgI = new Image()
    imgI.addEventListener('load', (e: Event) => {
      const target = e.currentTarget as HTMLImageElement
      const cvs = document.createElement('canvas')
      cvs.width = target.width
      cvs.height = target.height
      cvs.getContext('2d')?.drawImage(target, 0, 0)
      try {
        let urldata = ';svgedit_url=' + encodeURIComponent(src)
        urldata = cvs.toDataURL().replace(';base64', urldata + ';base64')
        svgCanvas.setEncodableImages(src, urldata)
      } catch {
        svgCanvas.setEncodableImages(src, false)
      }
      svgCanvas.setGoodImage(src)
      resolve(svgCanvas.getEncodableImages(src) as string | false)
    })
    imgI.addEventListener('error', (e: Event) => {
      const target = e.currentTarget as HTMLImageElement
      reject(
        new Error(
          `error loading image: ${target.attributes.getNamedItem('src')?.value ?? src}`
        )
      )
    })
    imgI.setAttribute('src', src)
  })
}

const getIssues = (): { issues: string[]; issueCodes: string[] } => {
  const uiStrings = svgCanvas.getUIStrings()
  // remove the selected outline before serializing. A tool that has begun something could end it with that.
  if (!getUnfinished().length) { svgCanvas.clearSelection() }

  const issues: string[] = []
  const issueCodes: string[] = []

  const issueList: Record<string, string> = {
    feGaussianBlur: uiStrings.NoBlur ?? '',
    foreignObject: uiStrings.NoforeignObject ?? '',
    '[stroke-dasharray]': uiStrings.NoDashArray ?? ''
  }
  const content = svgCanvas.getSvgContent() as Element

  // Add font/text check if Canvas Text API is not implemented
  const canvasEl = document.querySelector('canvas')
  if (canvasEl && !('font' in canvasEl.getContext('2d')!)) {
    issueList.text = uiStrings.NoText ?? ''
  }

  for (const [sel, descr] of Object.entries(issueList)) {
    if (content.querySelectorAll(sel).length) {
      issueCodes.push(sel)
      issues.push(descr)
    }
  }
  return { issues, issueCodes }
}

/**
 * Utility function to convert all external image links in an SVG element to Base64 data URLs.
 * Exported for direct testing of the export-time fetch policy (#34).
 */
export const convertImagesToBase64 = async (svgElement: Element): Promise<void> => {
  const imageElements = svgElement.querySelectorAll('image')
  const promises = Array.from(imageElements).map(async (img: Element) => {
    const href = img.getAttribute('xlink:href') ?? img.getAttribute('href')
    if (href && !href.startsWith('data:')) {
      if (!isSameOriginHttpUrl(href)) {
        warn(`skipping export-time fetch of non-same-origin <image> href (SSRF guard, #34): ${href}`, null, 'svg-exec')
        return
      }
      try {
        const response = await fetch(href)
        const blob = await response.blob()
        const reader = new FileReader()
        return new Promise<void>(resolve => {
          reader.onload = () => {
            setHref(img, reader.result as string)
            resolve()
          }
          reader.readAsDataURL(blob)
        })
      } catch (err) {
        error('Failed to fetch image', err, 'svg-exec')
      }
    }
  })
  await Promise.all(promises)
}

/** A listener that hands what it throws to `reject`. A promise around it would never end otherwise. */
const orReject = (reject: (reason: unknown) => void, listener: () => void) => (): void => {
  try {
    listener()
  } catch (err) {
    reject(err)
  }
}

/**
 * Generates a raster image (PNG, JPEG, etc.) from the SVG content.
 * @param [imgType='PNG'] - The image type to generate.
 * @param [quality=1.0] - The image quality (for JPEG).
 * @param [windowName='Exported Image'] - The window name.
 * @param [opts={}] - Additional options.
 */
const rasterExport = (
  imgType = 'PNG',
  quality = 1.0,
  windowName = 'Exported Image',
  opts: Record<string, unknown> = {}
): Promise<Record<string, unknown>> => {
  return new Promise((resolve, reject) => {
    const type = imgType === 'ICO' ? 'BMP' : imgType
    const mimeType = `image/${type.toLowerCase()}`
    const { issues, issueCodes } = getIssues()
    const svgClone = copyDrawing()

    convertImagesToBase64(svgClone)
      .then(() => {
        const svgData = new XMLSerializer().serializeToString(svgClone)
        const svgBlob = new Blob([svgData], {
          type: 'image/svg+xml;charset=utf-8'
        })
        const url = URL.createObjectURL(svgBlob)

        const canvas = document.createElement('canvas')
        const ctx = canvas.getContext('2d')
        if (!ctx) {
          reject(new Error('Canvas 2D context not available'))
          return
        }

        const res = svgCanvas.getResolution() as { w: number; h: number }
        const width = res.w
        const height = res.h
        canvas.width = width
        canvas.height = height

        const img = new Image()
        img.onload = orReject(reject, () => {
          ctx.drawImage(img, 0, 0, width, height)
          URL.revokeObjectURL(url)

          const datauri = canvas.toDataURL(mimeType, quality)
          let blobUrl: string

          const onExportComplete = (bUrl: string): void => {
            const exportObj: Record<string, unknown> = {
              datauri,
              bloburl: bUrl,
              svg: svgData,
              issues,
              issueCodes,
              type: imgType,
              mimeType,
              quality,
              windowName
            }
            if (!opts.avoidEvent) {
              svgCanvas.call('exported', exportObj)
            }
            resolve(exportObj)
          }

          canvas.toBlob(
            (blob: Blob | null) => {
              // The canvas gives none when the page is too large for it.
              if (!blob) {
                reject(new Error('The canvas gave no image'))
                return
              }
              blobUrl = URL.createObjectURL(blob)
              onExportComplete(blobUrl)
            },
            mimeType,
            quality
          )
        })

        img.onerror = (err: Event | string) => {
          // Audit-flagged: console.error vs error() logger consistency (svg-exec.ts:985) — preserve
          console.error('Failed to load SVG into image element:', err)
          reject(new Error(typeof err === 'string' ? err : 'Image load error'))
        }

        img.src = url
      })
      .catch(reject)
  })
}

/**
 * Exports the SVG content as a PDF.
 * @param [windowName='svg.pdf'] - The window name or file name.
 * @param [outputType] - The output type for jsPDF.
 */
const exportPDF = (
  windowName = 'svg.pdf',
  outputType: string = isChrome() ? 'save' : 'dataurlstring'
): Promise<Record<string, unknown>> => {
  return new Promise((resolve, reject) => {
    const res = svgCanvas.getResolution() as { w: number; h: number }
    const orientation = res.w > res.h ? 'landscape' : 'portrait'
    const unit = 'pt'
    const svgElement = copyDrawing()

    convertImagesToBase64(svgElement)
      .then(() => {
        const svgData = new XMLSerializer().serializeToString(svgElement)
        const svgBlob = new Blob([svgData], {
          type: 'image/svg+xml;charset=utf-8'
        })
        const url = URL.createObjectURL(svgBlob)

        const canvas = document.createElement('canvas')
        const ctx = canvas.getContext('2d')
        canvas.width = res.w
        canvas.height = res.h

        const img = new Image()
        img.onload = orReject(reject, () => {
          ctx?.drawImage(img, 0, 0, res.w, res.h)
          URL.revokeObjectURL(url)

          const imgData = canvas.toDataURL('image/png')
          const doc = new JsPDF({ orientation, unit, format: [res.w, res.h] })

          const docTitle = svgCanvas.getDocumentTitle() as string
          doc.setProperties({ title: docTitle })
          doc.addImage(imgData, 'PNG', 0, 0, res.w, res.h)

          const { issues, issueCodes } = getIssues()
          const obj: Record<string, unknown> = { issues, issueCodes, windowName, outputType }

          obj.output = (doc.output as (type: string, name?: string) => unknown)(
            outputType,
            outputType === 'save' ? windowName : undefined
          )

          svgCanvas.call('exportedPDF', obj)
          resolve(obj)
        })

        img.onerror = (err: Event | string) => {
          error('Failed to load SVG into image element', err, 'svg-exec')
          reject(new Error(typeof err === 'string' ? err : 'PDF image load error'))
        }

        img.src = url
      })
      .catch(reject)
  })
}

/**
 * Gives every element in `g` a new id, and points the references inside `g` at the new ids.
 * @function module:svgcanvas.SvgCanvas#uniquifyElems
 */
const uniquifyElemsMethod = (g: Element): void => {
  const refElems = [
    'a',
    'filter',
    'image',
    'linearGradient',
    'pattern',
    'radialGradient',
    'symbol',
    'textPath',
    'use'
  ]
  // Document order: of several elements with one id, browsers take the first.
  const elems = [g, ...g.querySelectorAll('*')]

  const newIds = new Map<string, string>()
  for (const el of elems) {
    if (!el.id) continue
    const newId = svgCanvas.getNextId()
    if (!newIds.has(el.id)) newIds.set(el.id, newId)
    el.id = newId
  }
  const newIdFor = (ids: string[]): string | undefined => findById(ids, (id) => newIds.get(id)) ?? undefined

  for (const el of elems) {
    svgCanvas.getRefAttrs().forEach((attr: string) => {
      const value = el.getAttribute(attr)
      if (value) el.setAttribute(attr, renameUrlIds(value, newIdFor, true))
    })
    const style = el.getAttribute('style')
    if (style) el.setAttribute('style', renameUrlIds(style, newIdFor))
    if (el.nodeName === 'style') el.textContent = renameUrlIds(el.textContent ?? '', newIdFor)
    if (refElems.includes(el.nodeName)) {
      const newId = newIdFor(readHrefIds(svgCanvas.getHref(el)))
      if (newId) svgCanvas.setHref(el, '#' + newId)
    }
  }
}

/**
 * Assigns reference data for each use element.
 * @function module:svgcanvas.SvgCanvas#setUseData
 */
const setUseDataMethod = (parent: Element): void => {
  let elems: Element | NodeListOf<Element> = parent

  if (parent.tagName !== 'use') {
    elems = parent.querySelectorAll('use')
  }

  // Audit-flagged: setUseData on undo/redo of object addition (svg-exec.ts:516 real bug) — preserve
  Array.prototype.forEach.call(elems, (el: Element) => {
    const dataStorage = svgCanvas.getDataStorage()
    const refElem = getHrefElem(el)
    if (!refElem) {
      return
    }
    dataStorage.put(el, 'ref', refElem)
    if (refElem.tagName === 'symbol' || refElem.tagName === 'svg') {
      dataStorage.put(el, 'symbol', refElem)
      dataStorage.put(el, 'ref', refElem)
    }
  })
}

/**
 * Removes every element inside `<defs>` that nothing refers to, including those that only
 * other removed elements referred to.
 * @function module:svgcanvas.SvgCanvas#removeUnusedDefElems
 * @returns The number of elements that were removed
 */
const removeUnusedDefElemsMethod = (): number => {
  const unused = findUnusedDefs(svgCanvas.getSvgContent())
  for (const elem of unused) {
    // Undo puts a removed def back when it restores an element that uses it.
    svgCanvas.setRemovedElements(elem.id, elem)
    elem.remove()
  }
  return unused.length
}

// What a gradient takes from the one its href names, and which of them its place depends on.
const GRADIENT_NUMBERS: Record<string, string[]> = {
  linearGradient: ['x1', 'y1', 'x2', 'y2'],
  radialGradient: ['cx', 'cy', 'r', 'fx', 'fy']
}
// Without these a gradient in drawing units goes by the size of the whole drawing.
const NEEDED_NUMBERS: Record<string, string[]> = { linearGradient: ['x2'], radialGradient: ['cx', 'cy', 'r'] }
// The shapes that paint only their own box. The ones inside a group, for example, each have another.
const PAINTS_ONE_BOX = 'rect, circle, ellipse, line, polyline, polygon, path, text'

/** Writes onto the gradient all that it takes from the ones its href names, so that it stands alone. */
const detachGradient = (grad: Element): void => {
  const seen = new Set([grad])
  for (let from = getHrefElem(grad); from && !seen.has(from); from = getHrefElem(from)) {
    seen.add(from)
    for (const name of [...(GRADIENT_NUMBERS[grad.tagName] ?? []), 'gradientTransform', 'spreadMethod']) {
      const value = from.getAttribute(name)
      if (value !== null && !grad.hasAttribute(name)) grad.setAttribute(name, value)
    }
    if (grad.querySelector('stop')) continue
    for (const stop of from.querySelectorAll('stop')) {
      const own = stop.cloneNode(true) as Element
      if (own.id) own.id = svgCanvas.getNextId()
      grad.append(own)
    }
  }
  grad.removeAttribute('href')
  grad.removeAttributeNS(NS.XLINK, 'href')
}

/** Whether the numbers of a gradient in drawing units say where it is, so that they can be converted. */
const hasOwnPlace = (grad: Element): boolean =>
  (NEEDED_NUMBERS[grad.tagName] ?? []).every((name) => grad.hasAttribute(name)) &&
  (GRADIENT_NUMBERS[grad.tagName] ?? []).every((name) => {
    const value = grad.getAttribute(name)
    return value === null || (value.trim() !== '' && Number.isFinite(Number(value)))
  })

/**
 * Converts gradients from userSpaceOnUse to objectBoundingBox.
 * @function module:svgcanvas.SvgCanvas#convertGradients
 */
const convertGradientsMethod = (elem: Element): void => {
  const elems = [...elem.querySelectorAll('linearGradient, radialGradient')]
    .filter((grad) => grad.getAttribute('gradientUnits') === 'userSpaceOnUse')
  if (!elems.length) return

  // One pass over the drawing, however many gradients it has.
  const svgContent = svgCanvas.getSvgContent() as Element
  const paintedWith = new Map<Element, Element[]>()
  for (const el of svgContent.querySelectorAll('[fill],[stroke]')) {
    for (const grad of new Set([getRefElem(el.getAttribute('fill')), getRefElem(el.getAttribute('stroke'))])) {
      if (!grad) continue
      const shapes = paintedWith.get(grad)
      if (shapes) shapes.push(el)
      else paintedWith.set(grad, [el])
    }
  }
  // A rule can paint any shape, so a gradient it names, or a template of one, fits no single box. It
  // stays as it is, and each shape that names it in an attribute gets a converted copy.
  const ruled = new Set<Element>()
  for (const style of svgContent.querySelectorAll('style')) {
    for (const ids of readUrlIds(style.textContent)) {
      for (let grad = findById(ids, getElement); grad && !ruled.has(grad); grad = getHrefElem(grad)) ruled.add(grad)
    }
  }
  const firstReferrer = new Map<Element, Element>()
  for (const el of svgContent.querySelectorAll('[*|href]')) {
    const target = getHrefElem(el)
    if (target && !firstReferrer.has(target)) firstReferrer.set(target, el)
  }

  /** Puts a copy of the gradient into the drawing, beside the one given. Each id in it is new. */
  const addCopy = (grad: Element, beside = grad): Element => {
    const copy = grad.cloneNode(true) as Element
    for (const part of [copy, ...copy.querySelectorAll('[id]')]) part.id = svgCanvas.getNextId()
    beside.after(copy)
    return copy
  }

  // A converted one must not take drawing units from a gradient that keeps them.
  for (const grad of elems) {
    if (ruled.has(grad)) continue
    const seen = new Set([grad])
    for (let from = getHrefElem(grad); from && !seen.has(from); from = getHrefElem(from)) {
      seen.add(from)
      if (!ruled.has(from) || from.getAttribute('gradientUnits') !== 'userSpaceOnUse') continue
      detachGradient(grad)
      break
    }
  }

  Array.prototype.forEach.call(elems, (grad: Element) => {
    if (grad.getAttribute('gradientUnits') === 'userSpaceOnUse') {
      // Audit-flagged: multi-element gradient duplication bug (svg-exec.ts:1278) — preserve
      let fillStrokeElems = paintedWith.get(grad) ?? []
      if (!fillStrokeElems.length) {
        if (ruled.has(grad)) return
        const first = firstReferrer.get(grad)
        if (
          !first ||
          !['linearGradient', 'radialGradient'].includes(first.tagName) ||
          first.getAttribute('gradientUnits') !== 'userSpaceOnUse'
        ) {
          return
        }
        fillStrokeElems = paintedWith.get(first) ?? []
      }
      const convertGradForBBox = (g: Element, bb: { x: number; y: number; width: number; height: number }): void => {
        if (g.tagName === 'linearGradient') {
          const gCoords = {
            x1: Number(g.getAttribute('x1') ?? 0),
            y1: Number(g.getAttribute('y1') ?? 0),
            x2: Number(g.getAttribute('x2') ?? 1),
            y2: Number(g.getAttribute('y2') ?? 0)
          }
          const tlist = getTransformList(g)
          if (tlist && tlist.numberOfItems > 0) {
            const m = transformListToTransform(tlist).matrix
            const pt1 = transformPoint(gCoords.x1, gCoords.y1, m)
            const pt2 = transformPoint(gCoords.x2, gCoords.y2, m)
            gCoords.x1 = pt1.x
            gCoords.y1 = pt1.y
            gCoords.x2 = pt2.x
            gCoords.y2 = pt2.y
            g.removeAttribute('gradientTransform')
          }
          g.setAttribute('x1', String((gCoords.x1 - bb.x) / bb.width))
          g.setAttribute('y1', String((gCoords.y1 - bb.y) / bb.height))
          g.setAttribute('x2', String((gCoords.x2 - bb.x) / bb.width))
          g.setAttribute('y2', String((gCoords.y2 - bb.y) / bb.height))
          g.removeAttribute('gradientUnits')
        } else if (g.tagName === 'radialGradient') {
          const getNum = (value: string | null, fallback: number): number => {
            const num = Number(value)
            return value !== null && Number.isFinite(num) ? num : fallback
          }
          let cx = getNum(g.getAttribute('cx'), 0.5)
          let cy = getNum(g.getAttribute('cy'), 0.5)
          let r = getNum(g.getAttribute('r'), 0.5)
          let fx = getNum(g.getAttribute('fx'), cx)
          let fy = getNum(g.getAttribute('fy'), cy)
          const tlist = getTransformList(g)
          if (tlist && tlist.numberOfItems > 0) {
            const m = transformListToTransform(tlist).matrix
            const cpt = transformPoint(cx, cy, m)
            const fpt = transformPoint(fx, fy, m)
            const rpt = transformPoint(cx + r, cy, m)
            cx = cpt.x
            cy = cpt.y
            fx = fpt.x
            fy = fpt.y
            r = Math.hypot(rpt.x - cpt.x, rpt.y - cpt.y)
            g.removeAttribute('gradientTransform')
          }
          if (!bb.width || !bb.height) return
          g.setAttribute('cx', String((cx - bb.x) / bb.width))
          g.setAttribute('cy', String((cy - bb.y) / bb.height))
          g.setAttribute('fx', String((fx - bb.x) / bb.width))
          g.setAttribute('fy', String((fy - bb.y) / bb.height))
          g.setAttribute('r', String(r / Math.max(bb.width, bb.height)))
          g.removeAttribute('gradientUnits')
        }
      }

      if (ruled.has(grad)) {
        const alone = grad.cloneNode(true) as Element
        detachGradient(alone)
        if (!hasOwnPlace(alone)) return
        for (const el of fillStrokeElems) {
          const box = el.matches(PAINTS_ONE_BOX) ? utilsGetBBox(el) : null
          if (!box?.width || !box.height) continue
          const copy = addCopy(alone, grad)
          convertGradForBBox(copy, box)
          for (const attr of ['fill', 'stroke']) {
            if (getRefElem(el.getAttribute(attr)) === grad) el.setAttribute(attr, `url(#${copy.id})`)
          }
        }
        return
      }

      const firstBb = fillStrokeElems[0] ? utilsGetBBox(fillStrokeElems[0]) : null
      if (!firstBb) return

      // Clone gradient per-element when multiple elements share it
      for (let idx = 1; idx < fillStrokeElems.length; idx++) {
        const el = fillStrokeElems[idx]
        if (!el) continue
        const elBb = utilsGetBBox(el)
        if (!elBb) continue
        const clone = addCopy(grad)
        convertGradForBBox(clone, elBb)
        const attr = getRefElem(el.getAttribute('fill')) === grad ? 'fill' : 'stroke'
        el.setAttribute(attr, `url(#${clone.id})`)
      }

      convertGradForBBox(grad, firstBb)
    }
  })
}
