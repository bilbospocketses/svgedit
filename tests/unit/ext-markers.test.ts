// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type SvgCanvas from '../../packages/svgcanvas/svgcanvas.js'
import { NS } from '../../packages/svgcanvas/core/namespaces.js'
import markers from '../../src/editor/extensions/ext-markers/ext-markers.js'
import { createSvgCanvasFixture } from './helpers/createSvgCanvasFixture.js'

const editor = vi.hoisted(() => ({ svgCanvas: null as unknown }))
vi.mock('../../src/editor/svgEditorInstance.js', () => ({ getSvgEditor: () => editor }))

describe('the marker panel and a marker that more than one line uses', () => {
  let svgCanvas: SvgCanvas

  beforeEach(() => {
    svgCanvas = createSvgCanvasFixture()
    editor.svgCanvas = svgCanvas
    const panel = document.createElement('div')
    panel.id = 'tools_top'
    document.body.append(panel)
    const extension = markers.init()
    extension.callback()
    svgCanvas.bind('changed', (_window: unknown, elems: Element[]) => { extension.elementChanged({ elems }) })
  })

  const byId = (id: string): Element => svgCanvas.getElement(id)!
  const SHARED = '<marker id="mkr_end_x" se_type="mcircle"><circle r="30" cx="50" cy="50" fill="#ff0000" stroke="#ff0000"/></marker>'
  const line = (id: string, attrs = 'marker-end="url(#mkr_end_x)"'): string =>
    `<path id="${id}" d="M0,0L9,9" stroke="#ff0000" ${attrs}/>`
  const load = (lines: string, defs = SHARED): void => {
    expect(svgCanvas.setSvgString(
      `<svg xmlns="${NS.SVG}" width="100" height="100"><defs>${defs}</defs><g class="layer"><title>Layer 1</title>${lines}</g></svg>`
    )).toBe(true)
    svgCanvas.getSvgString()
  }
  const pick = (id: string, choice: string, pos = 'end'): void => {
    svgCanvas.selectOnly([byId(id)])
    document.getElementById(`${pos}_marker_list_opts`)!.dispatchEvent(new CustomEvent('change', { detail: { value: choice } }))
  }
  const markerOf = (id: string, pos = 'end'): Element | null => svgCanvas.getRefElem(byId(id).getAttribute(`marker-${pos}`))
  const kindOf = (id: string): string | null | undefined => markerOf(id)?.getAttribute('se_type')
  const markerIds = (): string[] => [...svgCanvas.getSvgContent().querySelectorAll('marker')].map((marker) => marker.id)

  describe.each([['x', 'y'], ['y', 'x']])('changing line %s leaves line %s and its marker alone', (changed, other) => {
    it.each([['box', 'box'], ['nomarker', undefined]])('with the choice %s', (choice, kind) => {
      load(line('x') + line('y'))
      const start = [byId('mkr_end_x').outerHTML, byId(other).outerHTML]
      const expectState = (label: string, kindNow: string | undefined): void => {
        expect([byId('mkr_end_x')?.outerHTML, byId(other).outerHTML], label).toEqual(start)
        expect(kindOf(changed), label).toBe(kindNow)
      }

      pick(changed, choice)
      expectState('changed', kind)
      svgCanvas.getSvgString()
      expectState('saved', kind)
      svgCanvas.undoMgr.undo()
      expectState('undone', 'mcircle')
      expect(byId(changed).getAttribute('marker-end')).toBe('url(#mkr_end_x)')
      svgCanvas.getSvgString()
      svgCanvas.undoMgr.redo()
      expectState('redone', kind)

      const marker = markerOf(changed)
      svgCanvas.selectOnly([byId(changed)])
      svgCanvas.moveSelectedElements(5, 0)
      expectState('moved', kind)
      svgCanvas.setColor('stroke', '#00ff00')
      expectState('recolored', kind)
      expect(markerOf(changed)).toBe(marker)
      if (marker) expect(marker.firstElementChild!.getAttribute('stroke')).toBe('#00ff00')

      pick(changed, 'leftarrow')
      expectState('changed again', 'leftarrow')
      expect(markerIds()).toHaveLength(2)
      pick(changed, 'nomarker')
      expectState('taken away', undefined)
      expect(markerIds()).toEqual(['mkr_end_x'])
    })
  })

  it('a line that is the only user of its marker keeps the id for the next one', () => {
    load(line('x'))
    pick('x', 'box')
    expect(markerIds()).toEqual(['mkr_end_x'])
    expect(kindOf('x')).toBe('box')
  })

  it('a line that uses one marker at both ends keeps it at the end that did not change', () => {
    load(line('x', 'marker-start="url(#mkr_end_x)" marker-end="url(#mkr_end_x)"'))
    pick('x', 'box')
    expect(markerOf('x', 'start')).toBe(byId('mkr_end_x'))
    expect(markerOf('x', 'start')!.getAttribute('se_type')).toBe('mcircle')
    expect(kindOf('x')).toBe('box')
    pick('x', 'nomarker')
    expect(markerIds()).toEqual(['mkr_end_x'])
  })

  it('a new marker takes no id that is in the drawing or in a def that undo can bring back', () => {
    load(line('x') + line('y') + '<rect id="mkr_end_2_x" width="9" height="9"/>')
    const removed = (tag: string, id: string): Element => Object.assign(document.createElementNS(NS.SVG, tag), { id })
    const holder = removed('symbol', 'holder')
    holder.append(removed('path', 'mkr_end_4_x'))
    for (const def of [removed('marker', 'mkr_end_3_x'), holder]) svgCanvas.setRemovedElements(def.id, def)
    pick('x', 'box')
    expect(byId('x').getAttribute('marker-end')).toBe('url(#mkr_end_5_x)')
    expect(kindOf('x')).toBe('box')
  })
})
