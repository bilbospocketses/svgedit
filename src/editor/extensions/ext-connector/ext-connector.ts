/**
 * @file ext-connector.js
 *
 * @license MIT
 *
 *
 */

import { error } from '@svgedit/svgcanvas/common/logger.js'
import type { ChangeElementCommand as Change, Command } from '@svgedit/svgcanvas/core/history.js'
import { getMatrix, matrixMultiply, transformBox } from '@svgedit/svgcanvas/core/math.js'
import { isConnector } from '@svgedit/svgcanvas/core/namespaces.js'
import { getSvgEditor } from '../../svgEditorInstance.js'
import { loadExtensionTranslation } from '../loadExtensionTranslation.js'
import enLocale from './locale/en.js'

const name = 'connector'

/** Bounding-box shape used throughout the connector extension. */
interface ConnBB { x: number; y: number; width: number; height: number }

export default {
  name,
  async init (S: { svgroot: SVGSVGElement; selectorManager: ReturnType<typeof import('@svgedit/svgcanvas')['default']['prototype']['getSelectorManager']> }) {
    const svgEditor = getSvgEditor()
    const svgCanvas = svgEditor.svgCanvas
    const { getElement, $id, $click, addSVGElementsFromJson } = svgCanvas
    const { svgroot, selectorManager } = S
    const seNs = svgCanvas.getEditorNS()
    await loadExtensionTranslation(name, enLocale)

    const { BatchCommand, ChangeElementCommand } = svgCanvas.history

    /** The line that is begun, until it is finished or dropped, and the shape that it starts at. */
    let curLine: SVGPolylineElement | undefined
    let startElem: Element | undefined
    /** Whether the button is pressed for the second time since the line was begun. */
    let isSecondPress = false

    type Place = Record<'points' | 'transform', string | null>
    /**
     * What each line had before the edit that is going on, for its undo step. Every edit empties this at its
     * end, with a step or without one, so that no later step takes it.
     */
    const oldValues = new Map<Element, Place>()

    // svgCanvas event-bus subscription replaces the historical monkey-patching of
    // svgCanvas.groupSelectedElements + svgCanvas.moveSelectedElements (audit input #1,
    // closed 2026-05-21 via PR-B). chain-to-previous pattern matches the existing
    // svgCanvas.bind() replace-semantics — if another extension binds the same event later
    // it can chain to ours via the same idiom.
    type BusHandler = (...args: unknown[]) => unknown
    const prevBeforeGroup: BusHandler | undefined = svgCanvas.bind('before-group', (...args: unknown[]) => {
      if (prevBeforeGroup) prevBeforeGroup(...args)
      // Remove connectors from selection so they're not pulled into the group
      svgCanvas.removeFromSelection(svgCanvas.getSelectedElements().filter((elem): elem is Element => !!elem && isConnector(elem)))
    })
    const prevBeforeMove: BusHandler | undefined = svgCanvas.bind('before-move', (...args: unknown[]) => {
      if (prevBeforeMove) prevBeforeMove(...args)
      // A selected line moves itself, so afterwards it is too late to ask where it was.
      for (const elem of svgCanvas.getSelectedElements()) if (elem && isConnector(elem)) remember(elem)
    })
    const prevAfterMove: BusHandler | undefined = svgCanvas.bind('after-move', (...args: unknown[]) => {
      if (prevAfterMove) prevAfterMove(...args)
      const [, moved] = args
      const isGoingOn = Boolean(svgCanvas.dragStartTransforms) || svgCanvas.undoMgr.isChangeOpen()
      // Otherwise the lines have come along with the step already, or nothing has moved.
      if (isGoingOn || moved instanceof BatchCommand) followShapes(svgCanvas.getSelectedElements())
      // The caller makes these changes part of a step of its own, or of none.
      if (moved instanceof BatchCommand) addLines(moved)
      // Without a drag or an open change, the step has come already or never comes.
      if (!isGoingOn) oldValues.clear()
    })

    const getBBintersect = (x: number, y: number, bb: ConnBB, offset?: number) => {
      // Adjust bounding box if offset is provided
      if (offset) {
        // Not a spread: the box can be an SVGRect, which has no fields of its own to copy.
        bb = { x: bb.x - offset / 2, y: bb.y - offset / 2, width: bb.width + offset, height: bb.height + offset }
      }

      // Calculate center of bounding box
      const midX = bb.x + bb.width / 2
      const midY = bb.y + bb.height / 2

      // Calculate lengths from (x, y) to center
      const lenX = x - midX
      const lenY = y - midY

      // Calculate slope of line from (x, y) to center
      const slope = Math.abs(lenY / lenX)

      // Calculate ratio to find intersection point
      let ratio
      if (slope < bb.height / bb.width) {
        ratio = bb.width / 2 / Math.abs(lenX)
      } else {
        ratio = lenY ? bb.height / 2 / Math.abs(lenY) : 0
      }

      // Calculate intersection point
      return {
        x: midX + lenX * ratio,
        y: midY + lenY * ratio
      }
    }

    /**
     * getOffset
     * @param side - The side of the line ("start" or "end") where the marker may be present.
     * @returns - Returns the calculated offset if a marker is present, otherwise returns 0.
     */
    // stroke-width is scaled by this factor to approximate the marker size.
    const MARKER_SIZE_FACTOR = 5
    const getOffset = (side: string, line: Element) => {
      // Check for marker attribute on the given side ("marker-start" or "marker-end")
      const hasMarker = line.getAttribute('marker-' + side)

      // Calculate size based on stroke-width, multiplied by a constant factor (here, 5)
      // TODO: This factor should ideally be based on the actual size of the marker.
      // parseFloat handles `"2"`, `"2px"`, etc. — prior code multiplied a raw string
      // by 5 producing NaN-ish results (item #18.1 — pre-existing runtime bug).
      const size = parseFloat(line.getAttribute('stroke-width') ?? '0') * MARKER_SIZE_FACTOR

      // Return calculated size if marker is present, otherwise return 0.
      return hasMarker ? size : 0
    }

    /**
     * @param on - Determines whether to show or hide the elements.
     */
    const showPanel = (on: boolean) => {
      // Find the 'connector_rules' or create it if it doesn't exist.
      let connRules = $id('connector_rules')
      if (!connRules) {
        connRules = document.createElement('style')
        connRules.setAttribute('id', 'connector_rules')
        document.getElementsByTagName('head')[0]!.appendChild(connRules)
      }

      // Update the content of <style> element to either hide or show certain elements.
      connRules.textContent = !on
        ? ''
        : '#tool_clone, #tool_topath { display: none !important; }'

      // Update the display property of the <style> element itself based on the 'on' value.
      connRules.style.display = on ? 'block' : 'none'
    }

    /**
     * @param pos - The position index or "end".
     */
    const setPoint = (elem: SVGPolylineElement, pos: number | 'end', x: number, y: number, setMid?: boolean) => {
      // Create a new SVG point
      const pts = elem.points
      const pt = svgroot.createSVGPoint()
      pt.x = x
      pt.y = y

      // If position is "end", set it to the last index
      if (pos === 'end') {
        pos = pts.numberOfItems - 1
      }

      // Try replacing the point at the specified position
      pts.replaceItem(pt, pos)

      // Optionally, set the midpoint
      if (setMid) {
        const ptStart = pts.getItem(0)
        const ptEnd = pts.getItem(pts.numberOfItems - 1)
        setPoint(elem, 1, (ptEnd.x + ptStart.x) / 2, (ptEnd.y + ptStart.y) / 2)
      }
    }

    const isInDrawing = (id: string) => getElement(id) !== null

    /**
     * The ids of the two shapes that the mark of a line names. They stand side by side, with a space between them. An
     * id can have a space in it as well, so they are parted where both are known, or else one.
     */
    const partEnds = (mark: string, isKnown = isInDrawing): string[] => {
      const words = mark.split(' ')
      const pairs = words.slice(1).map((_, i) => [words.slice(0, i + 1).join(' '), words.slice(i + 1).join(' ')])
      return pairs.find(ends => ends.every(isKnown)) ?? pairs.find(ends => ends.some(isKnown)) ?? pairs[0] ?? words
    }

    /** The two shapes that a line connects. One that is gone is null. */
    const shapesOf = (line: Element) =>
      partEnds(line.getAttributeNS(seNs, 'connector') ?? '').map(id => id ? getElement(id) : null)

    const placeOf = (line: Element): Place =>
      ({ points: line.getAttribute('points'), transform: line.getAttribute('transform') || null })

    const remember = (line: Element, old?: Partial<Place>) => {
      if (oldValues.has(line)) return
      // A drag of the line has moved it already.
      const transform = svgCanvas.dragStartTransforms?.get(line)
      oldValues.set(line, { ...placeOf(line), ...transform !== undefined && { transform: transform || null }, ...old })
    }

    /** Gives a line back what it had before the edit, if anything has changed it. */
    const putBack = (line: Element) => {
      for (const [name, value] of Object.entries(oldValues.get(line) ?? {})) {
        if (value === null) { line.removeAttribute(name) } else { line.setAttribute(name, value) }
      }
    }

    /** The edit that is going on leaves everything as it was. So each line gets back what it had. */
    const giveBack = () => {
      for (const line of oldValues.keys()) putBack(line)
      oldValues.clear()
    }

    /** The changes of attributes in a step, in their order. */
    const changesIn = (step: Command): Change[] => step instanceof BatchCommand
      ? step.stack.flatMap(changesIn)
      : step instanceof ChangeElementCommand ? [step] : []

    /** The matrix from the inside of a layer, a group or a text to the drawing. */
    const matrixInside = (parent: Element | null): SVGMatrix => parent && parent !== svgCanvas.getSvgContent()
      ? matrixMultiply(matrixInside(parent.parentElement), getMatrix(parent))
      : svgroot.createSVGMatrix()

    /** The box of a shape in the coordinates of a line, whatever is around either of them. */
    const boxFor = (line: Element, shape: Element): ConnBB | null => {
      const bb = svgCanvas.getStrokedBBox([shape]) || null
      if (!bb || shape.parentElement === line.parentElement) return bb
      const toLine = matrixMultiply(matrixInside(line.parentElement).inverse(), matrixInside(shape.parentElement))
      if (shape instanceof SVGGeometryElement) {
        // The box of a box is too big for what is round or turned. So a copy beside the line is measured.
        const copy = shape.cloneNode() as Element
        copy.removeAttribute('id')
        const { a, b, c, d, e, f } = matrixMultiply(toLine, getMatrix(shape))
        copy.setAttribute('transform', `matrix(${[a, b, c, d, e, f].join(' ')})`)
        try {
          line.parentElement!.append(copy)
          const tight = svgCanvas.getStrokedBBox([copy])
          if (tight) return tight
        } finally { copy.remove() }
      }
      return transformBox(bb.x, bb.y, bb.width, bb.height, toLine).aabox
    }

    /** Draws a line anew between its shapes, where they are now. */
    const drawLine = (line: SVGPolylineElement) => {
      // A file can have a line without a middle.
      if (line.points.numberOfItems < 3) return
      const [start, end] = shapesOf(line)
      const startBB = start && boxFor(line, start)
      const endBB = end && boxFor(line, end)
      if (!startBB || !endBB) return
      remember(line)
      // It is drawn from shape to shape, so it cannot be moved itself.
      line.removeAttribute('transform')
      const from = getBBintersect(endBB.x + endBB.width / 2, endBB.y + endBB.height / 2, startBB, getOffset('start', line))
      setPoint(line, 0, from.x, from.y)
      const to = getBBintersect(from.x, from.y, endBB, getOffset('end', line))
      setPoint(line, 'end', to.x, to.y, true)
      // A file rounds its numbers. A line that was at its place before stays as it is written there.
      const { points, transform } = oldValues.get(line)!
      const [was, is] = [points, line.getAttribute('points')].map(text => (text ?? '').trim().split(/[\s,]+/).map(Number)) as [number[], number[]]
      if (points && !transform && was.length === is.length && was.every((n, i) => Math.abs(n - is[i]!) < 0.01)) line.setAttribute('points', points)
      if (svgCanvas.getSelectedElements().includes(line)) selectorManager.requestSelector(line)?.resize()
    }

    /** What the changes of a step have made of a line themselves, or what it was before them. */
    const placeIn = (changes: Change[], line: Element, values: 'oldValues' | 'newValues'): Partial<Place> => {
      const place: Partial<Place> = {}
      for (const cmd of values === 'oldValues' ? [...changes].reverse() : changes) {
        if (cmd.elem !== line) continue
        for (const name of ['points', 'transform'] as const) if (name in cmd[values]) place[name] = cmd[values][name] || null
      }
      return place
    }

    /** Adds to a step what has become of the lines since the edit began. */
    const addLines = (step: InstanceType<typeof BatchCommand>, changes = changesIn(step)) => {
      for (const [line, old] of oldValues) {
        // This comes after the step's own changes, so it starts from what they have made of the line.
        const from: Place = { ...old, ...placeIn(changes, line, 'newValues') }
        const { points, transform } = placeOf(line)
        if (line.isConnected && (points !== from.points || transform !== from.transform)) step.addSubCommand(new ChangeElementCommand(line, from))
      }
    }

    /** The lines of a shape that gets another id name that one, in the same step. */
    const renameEnds = (step: InstanceType<typeof BatchCommand>, changes: Change[]) => {
      // All at once, as one shape can get the id that another one had.
      const names = new Map<string, string>()
      for (const { elem, oldValues: { id } } of changes) if (id && elem.id) names.set(String(id), elem.id)
      if (!names.size) return
      for (const line of svgCanvas.getSvgContent().querySelectorAll('[id^="conn_"]')) {
        const ends = line.getAttributeNodeNS(seNs, 'connector')
        if (!ends) continue
        const old = ends.value
        ends.value = partEnds(old, id => names.has(id) || isInDrawing(id)).map(id => names.get(id) ?? id).join(' ')
        if (ends.value !== old) step.addSubCommand(new ChangeElementCommand(line, { [ends.name]: old }))
      }
    }

    /**
     * The id for a line that gets another one. It is known by how its id begins, as a copy has the same mark. If it
     * is emptied, the line keeps the one it had.
     */
    const idForLine = (line: Element, oldId: string, typed: string): string => {
      if (!oldId.startsWith('conn_') || !line.hasAttributeNS(seNs, 'connector') || typed.startsWith('conn_')) return typed
      if (!typed) return oldId
      let id = `conn_${typed}`
      while (getElement(id)) id += '_'
      return id
    }

    /** The id for a shape whose id is emptied. It keeps one that a line names, or the line would lose it. */
    const idForEmptied = (oldId: string): string => {
      const isNamed = [...svgCanvas.getSvgContent().querySelectorAll('[id^="conn_"]')].some(line =>
        partEnds(line.getAttributeNS(seNs, 'connector') ?? '', id => id === oldId || isInDrawing(id)).includes(oldId))
      return isNamed ? oldId : ''
    }

    /** Draws each line anew that is one of these elements or connects one of them, or a shape in one. */
    const followShapes = (elems: (Element | null)[]) => {
      const content = svgCanvas.getSvgContent()
      // Not a path or a plain line that a file gives such an id: they have no points to draw.
      for (const line of content.querySelectorAll<SVGPolylineElement>('polyline[id^="conn_"]')) {
        const parts = [line, ...shapesOf(line)]
        if (!elems.some(elem => elem && elem !== content && parts.some(part => part && elem.contains(part)))) continue
        try { drawLine(line) } catch (err) {
          // The shapes have moved, so their step must come, and the other lines go on.
          putBack(line)
          error('A connector line could not be drawn', err, name)
        }
      }
    }

    /** Takes a line away that is begun and not finished. */
    const dropLine = () => {
      if (!curLine) return
      curLine.remove()
      curLine = undefined
      svgCanvas.setStarted(false)
    }

    /** The line that is begun. It is dropped here if another drawing has taken the place of its own. */
    const getBegunLine = () => {
      if (!curLine?.isConnected) dropLine()
      return curLine
    }

    return {
      name: svgEditor.i18next.t(`${name}:name`),
      callback () {
        // Add the button and its handler(s)
        const buttonTemplate = document.createElement('template')
        const title = `${name}:buttons.0.title`
        buttonTemplate.innerHTML = `
         <se-button id="tool_connect" title="${title}" src="conn.svg"></se-button>
         `
        $id('tools_left')!.append(buttonTemplate.content.cloneNode(true))
        $click($id('tool_connect')!, () => {
          if (svgEditor.leftPanel.updateLeftPanel('tool_connect')) {
            svgCanvas.setMode('connector')
          }
        })
        document.addEventListener('modeChange', () => {
          if (svgCanvas.getMode() !== 'connector') dropLine()
        })
      },
      mouseDown (opts: { event: MouseEvent; start_x: number; start_y: number }) {
        if (svgCanvas.getMode() !== 'connector') return undefined
        // The release of this press ends the line.
        isSecondPress = getBegunLine() !== undefined
        if (isSecondPress) return undefined

        const mouseTarget = opts.event.target as Element
        const parents = svgCanvas.getParents(mouseTarget.parentNode) ?? []
        if (!parents.includes(svgCanvas.getSvgContent())) return undefined

        // Identify the connectable element, considering foreignObject elements
        startElem = svgCanvas.getClosest(mouseTarget.parentNode as Element, 'foreignObject') || mouseTarget
        if (isConnector(startElem)) return undefined

        // The number is free, but a line from an opened file can have it with its own prefix.
        let id: string
        do { id = 'conn_' + svgCanvas.getNextId() } while (getElement(id))

        const { initStroke } = svgEditor.configObj.curConfig
        const strokeWidth = Number(startElem.getAttribute('stroke-width'))
        curLine = addSVGElementsFromJson({
          element: 'polyline',
          attr: {
            id,
            points: Array(3).fill(`${opts.start_x},${opts.start_y}`).join(' '),
            stroke: initStroke.color === 'none' ? 'none' : `#${initStroke.color}`,
            'stroke-width': strokeWidth || initStroke.width,
            fill: 'none',
            opacity: initStroke.opacity,
            style: 'pointer-events:none'
          }
        }) as unknown as SVGPolylineElement
        // The line starts in the middle of the shape
        const bb = boxFor(curLine, startElem)
        if (bb) setPoint(curLine, 0, bb.x + bb.width / 2, bb.y + bb.height / 2, true)
        return { started: true }
      },
      mouseMove (opts: { mouse_x: number; mouse_y: number }) {
        const line = getBegunLine()
        const bb = line && startElem && boxFor(line, startElem)
        if (!line || !bb) return
        const zoom = svgCanvas.getZoom()
        const x = opts.mouse_x / zoom
        const y = opts.mouse_y / zoom
        const pt = getBBintersect(x, y, bb, getOffset('start', line))
        setPoint(line, 0, pt.x, pt.y)
        setPoint(line, 'end', x, y, true)
      },
      mouseUp (opts: { event: MouseEvent }) {
        if (svgCanvas.getMode() !== 'connector') return undefined
        const nothing = { keep: false, element: null, started: false }
        const line = getBegunLine()
        if (!line || !startElem) return nothing

        const target = opts.event.target as Element
        const endElem = svgCanvas.getClosest(target.parentNode as Element, 'foreignObject') || target
        // The line was begun by a click, and goes on until the next one.
        if (endElem === startElem && !isSecondPress) return { keep: true, element: null, started: true }

        const svgContent = svgCanvas.getSvgContent()
        const isShape = (svgCanvas.getParents(endElem.parentNode) ?? []).includes(svgContent)
        const pairs = [`${startElem.id} ${endElem.id}`, `${endElem.id} ${startElem.id}`]
        const isConnected = [...svgContent.querySelectorAll('[id^="conn_"]')]
          .some(line => pairs.includes(line.getAttributeNS(seNs, 'connector') ?? ''))
        if (endElem === startElem || !isShape || isConnector(endElem) || isConnected) {
          dropLine()
          return nothing
        }

        curLine = undefined
        line.setAttributeNS(seNs, 'se:connector', pairs[0]!)
        drawLine(line)
        // Its undo step puts it back as it is here: finished, and behind the shapes.
        oldValues.delete(line)
        line.setAttribute('opacity', '1')
        const layer = line.parentNode as Element
        layer.insertBefore(line, [...layer.children].find(({ tagName }) => !['title', 'defs', 'metadata', 'desc'].includes(tagName)) ?? null)
        svgCanvas.addToSelection([line])
        selectorManager.requestSelector(line)?.showGrips(false)
        return { keep: true, element: line, started: false }
      },
      getUnfinished: () => curLine,
      elementTransition (opts: { elems: (Element | null)[] }) {
        const starts = svgCanvas.dragStartTransforms
        if (!starts || opts.elems.some(elem => elem && starts.get(elem) !== (elem.getAttribute('transform') ?? ''))) {
          followShapes(opts.elems)
          return
        }
        // The shapes are back where the drag began, which makes no step.
        giveBack()
      },
      noUndoStep () {
        giveBack()
        // No `changed` comes, so the fields would still show what was typed for the line.
        if (svgCanvas.getSelectedElements().some(elem => elem && isConnector(elem))) svgEditor.topPanel.updateContextPanel()
      },
      beforeUndoStep ({ step }: { step: InstanceType<typeof BatchCommand> }) {
        try {
          const changes = changesIn(step)
          renameEnds(step, changes)
          for (const { elem } of changes) if (isConnector(elem)) remember(elem, placeIn(changes, elem, 'oldValues'))
          followShapes(step.elements())
          addLines(step, changes)
        } finally { oldValues.clear() }
      },
      selectedChanged (opts: { elems: (Element | null)[]; selectedElement?: Element | null; multiselected?: boolean }) {
        const { elems, selectedElement, multiselected } = opts
        // Only a connector that is selected alone hides controls. Whatever else is selected, or nothing, brings them back.
        showPanel(!!selectedElement && !multiselected && isConnector(selectedElement))

        // Exit early if there are no connectors
        if (!svgCanvas.getSvgContent().querySelector('[id^="conn_"]')) return

        // If the current mode is 'connector', switch to 'select'
        if (svgCanvas.getMode() === 'connector') {
          svgCanvas.setMode('select')
        }

        for (const elem of elems) {
          if (elem && isConnector(elem)) selectorManager.requestSelector(elem)?.showGrips(false)
        }

      },
      elementRenamed ({ renameObj: { elem, oldId, newId } }: { renameObj: { elem: Element; oldId: string; newId: string } }) {
        const id = idForLine(elem, oldId, newId) || idForEmptied(oldId)
        if (id === newId) return
        // The selection knows its elements by their ids.
        svgCanvas.clearSelection()
        elem.id = id
        svgCanvas.addToSelection([elem])
      },
      IDsUpdated (input: { elems: Array<{ attr: Record<string, string> }>; changes: Record<string, string> }) {
        const remove: string[] = []
        input.elems.forEach(function (elem) {
          if ('se:connector' in elem.attr) {
            elem.attr['se:connector'] = partEnds(elem.attr['se:connector'], id => id in input.changes || isInDrawing(id))
              .map(function (oldID) {
                return input.changes[oldID] ?? oldID
              })
              .join(' ')

            // Check validity - the field would be something like 'svg_21 svg_22', but
            // if one end is missing, it would be 'svg_21' and therefore fail this test
            if (!/. ./.test(elem.attr['se:connector'])) {
              remove.push(elem.attr.id ?? '')
            }
          }
        })
        return { remove }
      },
      toolButtonStateUpdate (opts: { nostroke: boolean }) {
        const button = $id('tool_connect') as HTMLElement & { pressed: boolean; disabled: boolean }
        if (opts.nostroke && button.pressed === true) {
          svgEditor.leftPanel.clickSelect()
        }
        button.disabled = opts.nostroke
      }
    }
  }
}
