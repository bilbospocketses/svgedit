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
import { getUsedIds } from '@svgedit/svgcanvas/core/used-ids.js'
import { isSafeDomId } from '@svgedit/svgcanvas/core/validators.js'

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
     * Whether nothing in the drawing but this line refers to the marker. With `attr`, the line may
     * do so in that attribute only, and not at another of its ends.
     */
    const isUsedOnlyBy = (line: Element, marker: Element, attr?: string): boolean => {
      const content = svgCanvas.getSvgContent()
      if ([content, ...content.querySelectorAll('*')].some((user) =>
        user !== line && !marker.contains(user) && getUsedIds(user).includes(marker.id))) return false
      if (!attr) return true
      const rest = line.cloneNode() as Element
      rest.removeAttribute(attr)
      return !getUsedIds(rest).includes(marker.id)
    }

    /** Whether the id is one that {@link getFreeMarkerId} gives to a marker of this line. */
    const isNamedFor = (id: string, pos: string, line: Element): boolean => {
      const prefix = `mkr_${pos}_`
      if (!id.startsWith(prefix)) return false
      const rest = id.slice(prefix.length)
      return rest === line.id || (rest.endsWith(`_${line.id}`) && /^\d+$/.test(rest.slice(0, -line.id.length - 1)))
    }

    /**
     * An id for a new marker of the line that nothing has: no element in the drawing, and no removed
     * def that undo can bring back. It always ends in the line's id, which is how
     * {@link updateReferences} knows the line's own marker.
     */
    const getFreeMarkerId = (pos: string, line: Element): string => {
      const removed = new Set(Object.values(svgCanvas.removedElements)
        .flatMap((def) => [def, ...def.querySelectorAll('[id]')].map(({ id }) => id)))
      let id = `mkr_${pos}_${line.id}`
      for (let n = 2; removed.has(id) || svgCanvas.getElement(id); n++) id = `mkr_${pos}_${n}_${line.id}`
      return id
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
      const fillcolor = (seType.slice(-2) === '_o')
        ? 'none'
        : color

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

    const convertline = (elem: Element) => {
      // this routine came from the connectors extension
      // it is needed because midpoint markers don't work with line elements
      if (elem.tagName !== 'line') { return elem }

      // Convert to polyline to accept mid-arrow
      const x1 = Number(elem.getAttribute('x1'))
      const x2 = Number(elem.getAttribute('x2'))
      const y1 = Number(elem.getAttribute('y1'))
      const y2 = Number(elem.getAttribute('y2'))
      const { id } = elem

      const midPt = (' ' + ((x1 + x2) / 2) + ',' + ((y1 + y2) / 2) + ' ')
      const pline = addElem({
        element: 'polyline',
        attr: {
          points: (x1 + ',' + y1 + midPt + x2 + ',' + y2),
          stroke: elem.getAttribute('stroke') ?? 'none',
          'stroke-width': elem.getAttribute('stroke-width') ?? 1,
          fill: 'none',
          opacity: elem.getAttribute('opacity') || 1
        }
      })
      mtypes.forEach((pos) => { // get any existing marker definitions
        const nam = 'marker-' + pos
        const m = elem.getAttribute(nam)
        if (m) { pline.setAttribute(nam, elem.getAttribute(nam) ?? '') }
      })

      const batchCmd = new BatchCommand()
      batchCmd.addSubCommand(new RemoveElementCommand(elem, elem.nextSibling, elem.parentNode!))
      batchCmd.addSubCommand(new InsertElementCommand(pline))

      elem.insertAdjacentElement('afterend', pline)
      elem.remove()
      svgCanvas.clearSelection()
      pline.id = id
      svgCanvas.addToSelection([pline])
      svgCanvas.addCommandToHistory(batchCmd)
      return pline
    }

    const setMarker = (pos: string, markerType: string) => {
      const selElems = svgCanvas.getSelectedElements()
      if (selElems.length === 0) return
      const markerName = 'marker-' + pos
      const el = selElems[0]
      if (!el) return
      const val = markerType === '' ? 'nomarker' : markerType
      if (val !== 'nomarker' && el.id && !isSafeDomId(el.id)) { return }
      const oldValue = el.getAttribute(markerName)
      const batchCmd = new BatchCommand('Change marker')
      const steps = []
      // Only a marker made for this line goes, and only when nothing else has come to use it.
      const old = getLinked(el, markerName)
      const own = old?.tagName === 'marker' && isNamedFor(old.id, pos, el) && isUsedOnlyBy(el, old, markerName)
        ? old
        : null
      if (own) {
        steps.push(new RemoveElementCommand(own, own.nextSibling, own.parentNode!))
        own.remove()
      }
      if (val === 'nomarker') {
        el.removeAttribute(markerName)
      } else {
        const id = own ? own.id : getFreeMarkerId(pos, el)
        const marker = addMarker(id, val)
        if (marker) { steps.push(new InsertElementCommand(marker)) }
        el.setAttribute(markerName, 'url(#' + id + ')')
      }
      // Undo runs backwards, so the line gets its old value once the old marker is back.
      if (oldValue !== el.getAttribute(markerName)) {
        batchCmd.addSubCommand(new ChangeElementCommand(el, { [markerName]: oldValue }))
      }
      steps.forEach((step) => { batchCmd.addSubCommand(step) })
      if (!batchCmd.isEmpty()) { svgCanvas.addCommandToHistory(batchCmd) }
      if (el.tagName === 'line' && pos === 'mid') {
        convertline(el)
      }
      svgCanvas.call('changed', selElems)
    }

    /**
     * Called when the main system modifies an object. This routine changes
     *   the associated markers to be the same color.
    */
    const colorChanged = (elem: Element) => {
      const color = elem.getAttribute('stroke')

      mtypes.forEach((pos) => {
        const marker = getLinked(elem, 'marker-' + pos)
        if (!marker) { return }
        if (!marker.getAttribute('se_type')) { return } // not created by this extension
        const ch = marker.lastElementChild
        if (!ch) { return }
        const curfill = ch.getAttribute('fill')
        const curstroke = ch.getAttribute('stroke')
        if (curfill && curfill !== 'none') { ch.setAttribute('fill', color ?? '') }
        if (curstroke && curstroke !== 'none') { ch.setAttribute('stroke', color ?? '') }
      })
    }

    /**
    * Called when the main system creates or modifies an object.
    * Its primary purpose is to create new markers for cloned objects.
    */
    const updateReferences = (el: Element) => {
      const selElems = svgCanvas.getSelectedElements()
      mtypes.forEach((pos) => {
        const markerName = 'marker-' + pos
        const marker = getLinked(el, markerName)
        if (!marker || !marker.getAttribute('se_type')) { return } // not created by this extension
        if (!marker.id.endsWith(el.id)) {
          if (el.id && !isSafeDomId(el.id)) { return }
          const newMarkerId = 'mkr_' + pos + '_' + el.id
          addMarker(newMarkerId, marker.getAttribute('se_type')!)
          svgCanvas.changeSelectedAttribute(markerName, 'url(#' + newMarkerId + ')')
          svgCanvas.call('changed', selElems)
        }
      })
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
        const elem = opts.elems[0]
        if (elem && (
          elem.getAttribute('marker-start') ||
          elem.getAttribute('marker-mid') ||
          elem.getAttribute('marker-end')
        )) {
          colorChanged(elem)
          updateReferences(elem)
        }
      }
    }
  }
}
