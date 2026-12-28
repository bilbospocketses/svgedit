/**
 * @file ext-markers.js
 *
 * @license Apache-2.0
 *
 *
 * This extension provides for the addition of markers to the either end
 * or the middle of a line, polyline, path, polygon.
 *
 * Markers are graphics
 *
 * to simplify the coding and make the implementation as robust as possible,
 * markers are not shared - every object has its own set of markers.
 * this relationship is maintained by a naming convention between the
 * ids of the markers and the ids of the object
 *
 * The following restrictions exist for simplicty of use and programming
 *    objects and their markers to have the same color
 *    marker size is fixed
 *    an application specific attribute - se_type - is added to each marker element
 *        to store the type of marker
 *
 * @todo
 *    remove some of the restrictions above
 *
*/

import { getSvgEditor } from '../../svgEditorInstance.js'
import { NS } from '@svgedit/svgcanvas/core/namespaces.js'
import { getUsedIds } from '@svgedit/svgcanvas/core/used-ids.js'
import { isSafeDomId } from '@svgedit/svgcanvas/core/validators.js'
import type { BatchCommand as UndoStep, Command } from '@svgedit/svgcanvas/core/history.js'

const name = 'markers'

export default {
  name,
  init () {
    const svgEditor = getSvgEditor()
    const svgCanvas = svgEditor.svgCanvas
    const { BatchCommand, ChangeElementCommand, RemoveElementCommand, InsertElementCommand } = svgCanvas.history
    const { $id, addSVGElementsFromJson: addElem } = svgCanvas
    const mtypes = ['start', 'mid', 'end']
    const markerElems = ['line', 'path', 'polyline', 'polygon']
    const withMarkers = mtypes.map((pos) => `[marker-${pos}]`).join()

    // note - to add additional marker types add them below with a unique id
    // and add the associated icon(s) to marker-icons.svg
    // the geometry is normalized to a 100x100 box with the origin at lower left
    // Safari did not like negative values for low left of viewBox
    // remember that the coordinate system has +y downward
    const markerTypes: Record<string, { element: string; attr: Record<string, string | number> } | Record<string, never>> = {
      nomarker: {},
      leftarrow:
        { element: 'path', attr: { d: 'M0,50 L100,90 L70,50 L100,10 Z' } },
      rightarrow:
        { element: 'path', attr: { d: 'M100,50 L0,90 L30,50 L0,10 Z' } },
      box:
        { element: 'path', attr: { d: 'M20,20 L20,80 L80,80 L80,20 Z' } },
      mcircle:
        { element: 'circle', attr: { r: 30, cx: 50, cy: 50 } }
    };

    // duplicate shapes to support unfilled (open) marker types with an _o suffix
    ['leftarrow', 'rightarrow', 'box', 'mcircle'].forEach((v) => {
      // structuredClone so the open (_o) variant is an independent copy rather than
      // an alias of the filled marker (the "duplicate shapes" comment above intends this).
      markerTypes[v + '_o'] = structuredClone(markerTypes[v]!)
    })

    /**
    * @param elem - A graphic element will have an attribute like marker-start
    */
    const getLinked = (elem: Element, attr: string) => svgCanvas.getRefElem(elem.getAttribute(attr))

    /**
     * Whether something other than this line draws the marker. It runs for each line that gets a new
     * color, so it reads only what can draw one, and reads that in full only if it may name this one.
     */
    const isDrawnElsewhere = (line: Element, marker: Element): boolean => {
      const { id } = marker
      const mayName = (value: string | null): boolean => value !== null && (value.includes(id) || /[\\%]/.test(value))
      const content = svgCanvas.getSvgContent()
      for (const user of [content, ...content.querySelectorAll(`${withMarkers},[style],style`)]) {
        if (user === line) continue
        if (user.localName !== 'style' && !mayName(user.getAttribute('style')) &&
          !mtypes.some((pos) => mayName(user.getAttribute('marker-' + pos)))) continue
        if (!marker.contains(user) && getUsedIds(user).includes(id)) return true
      }
      return false
    }

    /** Whether the id is one that {@link getFreeMarkerId} gives to a marker of this line. */
    const isNamedFor = (id: string, pos: string, line: Element): boolean => {
      const prefix = `mkr_${pos}_`
      if (!id.startsWith(prefix)) return false
      const rest = id.slice(prefix.length)
      return rest === line.id || (rest.endsWith(`_${line.id}`) && /^\d+$/.test(rest.slice(0, -line.id.length - 1)))
    }

    /** Whether the marker is one made for this line, at any of its ends. */
    const isMadeFor = (marker: Element, line: Element): boolean => mtypes.some((pos) => isNamedFor(marker.id, pos, line))

    /**
     * An id for a new marker of the line that nothing has: no element in the drawing, and no removed
     * def that undo can bring back. It always ends in the line's id, which is how
     * {@link isNamedFor} knows the line's own marker.
     */
    const getFreeMarkerId = (pos: string, line: Element): string => {
      let id = `mkr_${pos}_${line.id}`
      for (let n = 2; svgCanvas.removedIds.has(id) || svgCanvas.getElement(id); n++) id = `mkr_${pos}_${n}_${line.id}`
      return id
    }

    /**
     * Gives the line a marker of its own, within the undo step. `make` gets the id for it. Without
     * `make`, the line has none afterwards. The old marker stays, because a copy of the line that is
     * still to be pasted names it. A save drops it once nothing uses it.
     */
    const giveOwnMarker = (line: Element, pos: string, step: UndoStep, make: ((id: string) => Element | undefined) | null) => {
      const attr = 'marker-' + pos
      const oldValue = line.getAttribute(attr)
      const id = getFreeMarkerId(pos, line)
      if (make) { line.setAttribute(attr, 'url(#' + id + ')') } else { line.removeAttribute(attr) }
      if (oldValue !== line.getAttribute(attr)) {
        step.addSubCommand(new ChangeElementCommand(line, { [attr]: oldValue }))
      }
      const marker = make?.(id)
      if (marker) { step.addSubCommand(new InsertElementCommand(marker)) }
    }

    /**
     * Toggles context tool panel off/on.
    */
    const showPanel = (on: boolean, elem?: Element) => {
      $id('marker_panel')!.style.display = (on) ? 'block' : 'none'
      if (on && elem) {
        mtypes.forEach((pos) => {
          const marker = getLinked(elem, 'marker-' + pos)
          const seType = marker?.getAttribute('se_type')
          if (seType) {
            $id(`${pos}_marker_list_opts`)!.setAttribute('value', seType)
          } else {
            $id(`${pos}_marker_list_opts`)!.setAttribute('value', 'nomarker')
          }
        })
      }
    }

    const addMarker = (id: string, seType: string) => {
      const selElems = svgCanvas.getSelectedElements()
      let marker = svgCanvas.getElement(id)
      if (marker) { return undefined }
      if (seType === '' || seType === 'nomarker') { return undefined }
      const el = selElems[0]
      if (!el) return undefined
      const color = el.getAttribute('stroke')
      const strokeWidth = 10
      const refX = 50
      const refY = 50
      const viewBox = '0 0 100 100'
      const markerWidth = 5
      const markerHeight = 5

      if (!markerTypes[seType]) {
        console.error(`unknown marker type: ${seType}`)
        return undefined
      }

      // create a generic marker
      marker = addElem({
        element: 'marker',
        attr: {
          id,
          markerUnits: 'strokeWidth',
          orient: 'auto',
          style: 'pointer-events:none',
          se_type: seType
        }
      })

      const mel = addElem(markerTypes[seType] as { element: string; attr: Record<string, string | number> })
      const fillcolor = isOpenType(seType) ? 'none' : color

      mel.setAttribute('fill', fillcolor ?? '')
      mel.setAttribute('stroke', color ?? '')
      mel.setAttribute('stroke-width', String(strokeWidth))
      marker.append(mel)

      marker.setAttribute('viewBox', viewBox)
      marker.setAttribute('markerWidth', String(markerWidth))
      marker.setAttribute('markerHeight', String(markerHeight))
      marker.setAttribute('refX', String(refX))
      marker.setAttribute('refY', String(refY))
      svgCanvas.findDefs().append(marker)

      return marker
    }

    /** Where an end of a line lies, in the units of the drawing. The browser knows what a percentage or a unit comes to. */
    const placeOf = (line: SVGLineElement, name: 'x1' | 'y1' | 'x2' | 'y2'): number => {
      const number = Number(line.getAttribute(name) || NaN)
      return isNaN(number) ? line[name].baseVal.value : number
    }

    /**
     * Puts a polyline in the place of the line, within the undo step, as browsers draw no marker in the middle of a
     * line. It has a point there, and all else that the line has.
     */
    const convertline = (line: SVGLineElement, step: UndoStep) => {
      const [x1, y1, x2, y2] = [placeOf(line, 'x1'), placeOf(line, 'y1'), placeOf(line, 'x2'), placeOf(line, 'y2')]
      const pline = document.createElementNS(NS.SVG, 'polyline')
      for (const attr of line.attributes) {
        if (!['x1', 'y1', 'x2', 'y2'].includes(attr.name)) pline.setAttributeNodeNS(attr.cloneNode() as Attr)
      }
      // A line paints none, whatever it has. This one would, as soon as its middle is moved.
      pline.setAttribute('fill', 'none')
      pline.setAttribute('points', `${x1},${y1} ${(x1 + x2) / 2},${(y1 + y2) / 2} ${x2},${y2}`)
      // Copies, as Undo brings the line back with its own.
      pline.append(...[...line.childNodes].map((node) => node.cloneNode(true)))

      svgCanvas.clearSelection()
      step.addSubCommand(new RemoveElementCommand(line, line.nextSibling, line.parentNode!))
      line.replaceWith(pline)
      step.addSubCommand(new InsertElementCommand(pline))
      svgCanvas.addToSelection([pline])
    }

    const setMarker = (pos: string, markerType: string) => {
      const el = svgCanvas.getSelectedElements()[0]
      if (!el) return
      const val = markerType === '' ? 'nomarker' : markerType
      if (val !== 'nomarker' && el.id && !isSafeDomId(el.id)) { return }
      const batchCmd = new BatchCommand('Change marker')
      giveOwnMarker(el, pos, batchCmd, val === 'nomarker' ? null : (id) => addMarker(id, val))
      if (val !== 'nomarker' && el.tagName === 'line' && pos === 'mid') { convertline(el as SVGLineElement, batchCmd) }
      if (!batchCmd.isEmpty()) { svgCanvas.addCommandToHistory(batchCmd) }
      svgCanvas.call('changed', svgCanvas.getSelectedElements())
    }

    /** Whether only the outline of this kind of marker is drawn. */
    const isOpenType = (seType: string | null): boolean => Boolean(seType?.endsWith('_o'))

    /**
     * The names of the attributes of a marker's shape that have the color of its line. The kind of marker
     * tells them, and not their value: a line without a color leaves none in them. A save drops an outline
     * without a color, and only its width still shows that the shape has one.
     */
    const coloredAttrs = (marker: Element): string[] => {
      const shape = marker.lastElementChild
      return (isOpenType(marker.getAttribute('se_type')) ? ['stroke'] : ['fill', 'stroke'])
        .filter((name) => shape?.hasAttribute(name) || (name === 'stroke' && shape?.hasAttribute('stroke-width')))
    }

    const setColors = (marker: Element, attrs: string[], color: string): void => {
      attrs.forEach((name) => { marker.lastElementChild!.setAttribute(name, color) })
    }

    /** The paint of a marker's shape from before its line, which had no color attribute, got one. */
    const bare = new WeakMap<Element, Map<string, string | null>>()

    /** Remembers that paint. Only then has the outline no value: a line set to no color leaves `none` in it. */
    const keepBare = (marker: Element): void => {
      const shape = marker.lastElementChild!
      if (shape.getAttribute('stroke')) { return }
      bare.set(marker, new Map(coloredAttrs(marker).map((name) => [name, shape.getAttribute(name)])))
    }

    /**
     * Undo has taken the color attribute from the line, so its marker gets that paint back. Without such
     * paint it stays as it is: the line has only moved, or a save dropped the attribute of a line without a color.
     */
    const restoreBare = (marker: Element): void => {
      const shape = marker.lastElementChild!
      bare.get(marker)?.forEach((value, name) => {
        if (value === null) { shape.removeAttribute(name) } else { shape.setAttribute(name, value) }
      })
      bare.delete(marker)
    }

    /**
     * Gives the line's markers its color. Only a marker of its own changes: with an undo step to add
     * it to, the line gets a copy in place of a marker that is made for another line, or that another
     * line uses too. A line whose id no marker can be named after gets no copy.
     */
    const updateMarkers = (line: Element, step?: UndoStep) => {
      const canName = isSafeDomId(line.id)
      const color = line.getAttribute('stroke')
      mtypes.forEach((pos) => {
        const marker = getLinked(line, 'marker-' + pos)
        if (!marker?.getAttribute('se_type')) { return } // not created by this extension
        if (!canName || isMadeFor(marker, line)) {
          if (color === null) {
            if (bare.has(marker) && !isDrawnElsewhere(line, marker)) { restoreBare(marker) }
            return
          }
          const attrs = coloredAttrs(marker)
            .filter((name) => (marker.lastElementChild!.getAttribute(name) ?? '') !== color)
          if (!attrs.length) { return }
          if (!isDrawnElsewhere(line, marker)) {
            keepBare(marker)
            setColors(marker, attrs, color)
            return
          }
        }
        if (!step || !canName) { return }
        giveOwnMarker(line, pos, step, (id) => {
          const copy = marker.cloneNode(true) as Element
          copy.id = id
          copy.querySelectorAll('[id]').forEach((part) => { part.id = svgCanvas.getNextId() })
          if (color) { setColors(copy, coloredAttrs(copy), color) }
          svgCanvas.findDefs().append(copy)
          return copy
        })
      })
    }

    /** The elements with markers that an undo step changes, or adds to the drawing. */
    const markedElements = (step: UndoStep): Set<Element> => {
      const marked = new Set<Element>()
      const content = svgCanvas.getSvgContent()
      const add = (elem: Element) => { if (elem.matches(withMarkers)) { marked.add(elem) } }
      const look = (cmd: Command) => {
        if (cmd instanceof BatchCommand) {
          cmd.stack.forEach(look)
        } else if (cmd.elem && content.contains(cmd.elem) && !cmd.elem.closest('defs')) {
          add(cmd.elem)
          if (cmd instanceof InsertElementCommand) { cmd.elem.querySelectorAll(withMarkers).forEach(add) }
        }
      }
      look(step)
      return marked
    }

    return {
      // The callback should be used to load the DOM with the appropriate UI items
      callback () {
        // Add the context panel and its handler(s)
        const panelTemplate = document.createElement('template')
        // create the marker panel
        let innerHTML = '<div id="marker_panel">'
        mtypes.forEach((pos) => {
          innerHTML += `<se-list id="${pos}_marker_list_opts" title="tools.${pos}_marker_list_opts" label="" width="22px" height="22px">`
          Object.entries(markerTypes).forEach(([marker]) => {
            innerHTML += `<se-list-item id="mkr_${pos}_${marker}" value="${marker}" title="tools.mkr_${marker}" src="${marker}.svg" img-height="22px"></se-list-item>`
          })
          innerHTML += '</se-list>'
        })
        innerHTML += '</div>'
        panelTemplate.innerHTML = innerHTML
        $id('tools_top')!.appendChild(panelTemplate.content.cloneNode(true))
        // don't display the panels on start
        showPanel(false)
        mtypes.forEach((pos) => {
          $id(`${pos}_marker_list_opts`)!.addEventListener('change', (evt: Event) => {
            setMarker(pos, (evt as CustomEvent<{ value: string }>).detail.value)
          })
        })
      },
      selectedChanged (opts: { elems: (Element | null)[]; selectedElement?: Element | null; multiselected?: boolean }) {
        // Use this to update the current selected elements
        if (opts.elems.length === 0) showPanel(false)
        opts.elems.forEach((elem: Element | null) => {
          if (elem && markerElems.includes(elem.tagName)) {
            if (opts.selectedElement && !opts.multiselected) {
              showPanel(true, elem)
            } else {
              showPanel(false)
            }
          } else {
            showPanel(false)
          }
        })
      },
      elementChanged (opts: { elems: (Element | null)[] }) {
        opts.elems.forEach((elem) => {
          if (elem?.matches(withMarkers)) { updateMarkers(elem) }
          // Undo took the marker out. A copy of its line that is still to be pasted names it.
          if (elem?.tagName === 'marker' && !elem.isConnected) { svgCanvas.setRemovedElements(elem.id, elem) }
        })
      },
      beforeUndoStep ({ cmd }: { cmd: Command }) {
        if (!(cmd instanceof BatchCommand)) { return }
        // Undo runs backwards. A line that shares the marker made for it goes first here, so it gets that
        // one back last, when the other lines have it again, and its color does not reach it.
        const hasOwn = (line: Element) => mtypes.some((pos) => {
          const marker = getLinked(line, 'marker-' + pos)
          return marker !== null && isMadeFor(marker, line)
        })
        const lines = [...markedElements(cmd)]
        const own = new Set(lines.filter(hasOwn))
        for (const line of new Set([...own, ...lines])) { updateMarkers(line, cmd) }
      }
    }
  }
}
