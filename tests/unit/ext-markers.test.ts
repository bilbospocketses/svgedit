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
      svgCanvas.getSvgString()
      expect(markerIds()).toHaveLength(2)
      pick(changed, 'nomarker')
      expectState('taken away', undefined)
      svgCanvas.getSvgString()
      expect(markerIds()).toEqual(['mkr_end_x'])
    })
  })

  it('a line that is the only user of its marker gets a new one, and a save drops the old one', () => {
    load(line('x'))
    pick('x', 'box')
    expect(markerIds()).toEqual(['mkr_end_x', 'mkr_end_2_x'])
    svgCanvas.getSvgString()
    expect(markerIds()).toEqual(['mkr_end_2_x'])
    expect(kindOf('x')).toBe('box')
  })

  it('a line that uses one marker at both ends keeps it at the end that did not change', () => {
    load(line('x', 'marker-start="url(#mkr_end_x)" marker-end="url(#mkr_end_x)"'))
    pick('x', 'box')
    expect(markerOf('x', 'start')).toBe(byId('mkr_end_x'))
    expect(markerOf('x', 'start')!.getAttribute('se_type')).toBe('mcircle')
    expect(kindOf('x')).toBe('box')
    pick('x', 'nomarker')
    svgCanvas.getSvgString()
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

describe('a line that loses its color and gets one again', () => {
  let svgCanvas: SvgCanvas
  let extension: ReturnType<typeof markers.init>

  beforeEach(() => {
    svgCanvas = createSvgCanvasFixture()
    editor.svgCanvas = svgCanvas
    const panel = document.createElement('div')
    panel.id = 'tools_top'
    document.body.append(panel)
    extension = markers.init()
    extension.callback()
    svgCanvas.extensions.markers = extension
    svgCanvas.bind('changed', (_window: unknown, elems: Element[]) => { extension.elementChanged({ elems }) })
    expect(svgCanvas.setSvgString(`<svg xmlns="${NS.SVG}" width="100" height="100"><g class="layer"><title>Layer 1</title>
      <path id="x" d="M0,0L9,9" stroke="#ff0000"/></g></svg>`)).toBe(true)
  })

  const colorsOf = (line: Element): (string | null)[] => {
    const shape = svgCanvas.getRefElem(line.getAttribute('marker-end'))!.lastElementChild!
    return [shape.getAttribute('fill'), shape.getAttribute('stroke')]
  }

  it.each([['box', false], ['mcircle', false], ['box_o', true], ['leftarrow_o', true]])('has it in its marker too: %s', (kind, isOpen) => {
    const line = svgCanvas.getElement('x')!
    const colors = (color: string): string[] => [isOpen ? 'none' : color, color]
    svgCanvas.selectOnly([line])
    document.getElementById('end_marker_list_opts')!.dispatchEvent(new CustomEvent('change', { detail: { value: kind } }))
    expect(colorsOf(line)).toEqual(colors('#ff0000'))
    svgCanvas.copySelectedElements()

    svgCanvas.setColor('stroke', 'none')
    expect(colorsOf(line)).toEqual(['none', 'none'])
    svgCanvas.undoMgr.undo()
    expect(colorsOf(line), 'undone').toEqual(colors('#ff0000'))
    svgCanvas.undoMgr.redo()
    svgCanvas.pasteElements('in_place')
    const copy = [...svgCanvas.getSvgContent().querySelectorAll('path[marker-end]')].find((path) => path !== line)!
    expect(colorsOf(copy), 'a copy from before').toEqual(colors('#ff0000'))
    expect(colorsOf(line), 'beside the copy').toEqual(['none', 'none'])

    svgCanvas.selectOnly([line])
    svgCanvas.setColor('stroke', '#00ff00')
    expect(colorsOf(line), 'another color').toEqual(colors('#00ff00'))
    expect(colorsOf(copy), 'the copy').toEqual(colors('#ff0000'))
  })
})

describe('a line that loses its color, is saved, and gets a color again', () => {
  it.each([['box', false], ['mcircle', false], ['box_o', true], ['leftarrow_o', true]])('has it in its marker too, and in the file: %s', (kind, isOpen) => {
    const svgCanvas = createSvgCanvasFixture()
    editor.svgCanvas = svgCanvas
    const panel = document.createElement('div')
    panel.id = 'tools_top'
    document.body.append(panel)
    const extension = markers.init()
    extension.callback()
    svgCanvas.extensions.markers = extension
    svgCanvas.bind('changed', (_window: unknown, elems: Element[]) => { extension.elementChanged({ elems }) })
    expect(svgCanvas.setSvgString(`<svg xmlns="${NS.SVG}" width="100" height="100"><g class="layer"><title>Layer 1</title>
      <path id="x" d="M0,0L9,9" stroke="#ff0000"/></g></svg>`)).toBe(true)
    const line = svgCanvas.getElement('x')!
    svgCanvas.selectOnly([line])
    document.getElementById('end_marker_list_opts')!.dispatchEvent(new CustomEvent('change', { detail: { value: kind } }))
    const colors = (): (string | null)[] => {
      const shape = svgCanvas.getRefElem(line.getAttribute('marker-end'))!.lastElementChild!
      return [shape.getAttribute('fill'), shape.getAttribute('stroke')]
    }
    const steps = svgCanvas.undoMgr.getUndoStackSize()
    const withColor = (color: string): string[] => [isOpen ? 'none' : color, color]
    /** Takes the color away and saves, twice: a save drops an outline without a color. */
    const loseColor = (): void => {
      svgCanvas.setColor('stroke', 'none')
      svgCanvas.getSvgString()
      expect(svgCanvas.getSvgString()).not.toMatch(/<marker[^>]*>[^<]*<[^>]* stroke="/)
    }

    loseColor()
    svgCanvas.undoMgr.undo()
    expect(colors(), 'undone').toEqual(withColor('#ff0000'))
    expect(svgCanvas.getSvgString()).toMatch(/<marker[^>]*>[^<]*<[^>]* stroke="#ff0000"/)
    svgCanvas.undoMgr.redo()
    expect(colors()[0], 'redone').toBe('none')
    svgCanvas.undoMgr.undo()

    svgCanvas.selectOnly([line])
    loseColor()
    svgCanvas.setColor('stroke', '#00ff00')
    expect(colors(), 'another color').toEqual(withColor('#00ff00'))
    expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(steps + 2)
  })
})

describe('the marker of a line without a color', () => {
  let svgCanvas: SvgCanvas

  beforeEach(() => {
    svgCanvas = createSvgCanvasFixture()
    editor.svgCanvas = svgCanvas
    const extension = markers.init()
    svgCanvas.extensions.markers = extension
    svgCanvas.bind('changed', (_window: unknown, elems: Element[]) => { extension.elementChanged({ elems }) })
  })

  /** Opens a drawing with such a line, selects the line, and returns the shape of its marker. */
  const load = (paint: string): Element => {
    expect(svgCanvas.setSvgString(`<svg xmlns="${NS.SVG}" width="100" height="100">
      <defs><marker id="mkr_end_x" se_type="box"><path d="M0,0L9,9" ${paint} stroke-width="10"/></marker></defs>
      <g class="layer"><title>Layer 1</title><path id="x" d="M0,0L9,9" marker-end="url(#mkr_end_x)"/></g></svg>`)).toBe(true)
    svgCanvas.selectOnly([svgCanvas.getElement('x')!])
    return svgCanvas.getElement('mkr_end_x')!.lastElementChild!
  }

  it('keeps the color it has when the line moves', () => {
    const shape = load('fill="#ff0000" stroke="#ff0000"')
    const before = shape.outerHTML
    svgCanvas.moveSelectedElements(5, 0)
    expect(shape.outerHTML).toBe(before)
  })

  it.each([['fill="none", as a save leaves it', 'fill="none"'], ['no fill', '']])('stays as it is with a move, and with a color that undo takes back: %s', (_what, paint) => {
    const shape = load(paint)
    const before = shape.outerHTML
    svgCanvas.moveSelectedElements(5, 0)
    expect(shape.outerHTML, 'moved').toBe(before)
    for (const color of ['#00ff00', 'none', '#0000ff']) {
      svgCanvas.setColor('stroke', color)
      expect(shape.getAttribute('stroke')).toBe(color)
    }
    for (let i = 0; i < 3; i++) svgCanvas.undoMgr.undo()
    expect(shape.outerHTML, 'undone').toBe(before)
  })
})

describe('a new color for a line whose marker another line uses too', () => {
  let svgCanvas: SvgCanvas

  beforeEach(() => {
    svgCanvas = createSvgCanvasFixture()
    editor.svgCanvas = svgCanvas
    const extension = markers.init()
    svgCanvas.extensions.markers = extension
    svgCanvas.bind('changed', (_window: unknown, elems: Element[]) => { extension.elementChanged({ elems }) })
  })

  const [BLACK, BLUE] = ['#000000', '#0000ff']
  const marker = (id: string): string => `<marker id="${id}" se_type="box"><path d="M0,0L9,9" fill="${BLACK}" stroke="${BLACK}"/></marker>`
  const line = (id: string, attrs: string): string => `<path id="${id}" d="M0,0L9,9" stroke="${BLACK}" ${attrs}/>`
  const load = (lines: string, defs: string): void => {
    expect(svgCanvas.setSvgString(
      `<svg xmlns="${NS.SVG}" width="100" height="100"><defs>${defs}</defs><g class="layer"><title>Layer 1</title>${lines}</g></svg>`
    )).toBe(true)
  }
  const byId = (id: string): Element => svgCanvas.getElement(id)!
  /** The marker at an end of the line, and its color. */
  const look = (id: string, pos = 'end'): (string | null | undefined)[] => {
    const found = svgCanvas.getRefElem(byId(id).getAttribute(`marker-${pos}`))
    return [found?.id, found?.firstElementChild!.getAttribute('stroke')]
  }
  const recolor = (...ids: string[]): void => {
    svgCanvas.selectOnly(ids.map(byId))
    svgCanvas.setColor('stroke', BLUE)
  }
  const drawing = (): string => svgCanvas.getSvgContent().outerHTML

  /** Recolors the lines, and expects one step that undo and redo take back and bring back whole. */
  const recolorInOneStep = (ids: string[], expected: Record<string, unknown>): void => {
    const [before, steps] = [drawing(), svgCanvas.undoMgr.getUndoStackSize()]
    const now = (): Record<string, unknown> => Object.fromEntries(Object.keys(expected).map((id) => [id, look(id)]))
    recolor(...ids)
    expect(now()).toEqual(expected)
    expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(steps + 1)
    svgCanvas.clearSelection()
    const after = drawing()
    svgCanvas.undoMgr.undo()
    expect(drawing()).toBe(before)
    svgCanvas.undoMgr.redo()
    expect(drawing()).toBe(after)
  }

  it.each<[string[], Record<string, unknown>]>([
    [['x'], { x: ['mkr_end_2_x', BLUE], y: ['mkr_end_x', BLACK] }],
    [['y'], { x: ['mkr_end_x', BLACK], y: ['mkr_end_y', BLUE] }],
    [['x', 'y'], { x: ['mkr_end_2_x', BLUE], y: ['mkr_end_y', BLUE] }],
    [['y', 'x'], { x: ['mkr_end_2_x', BLUE], y: ['mkr_end_y', BLUE] }]
  ])('coloring %j gives them their own first, in one step', (ids, expected) => {
    for (const order of [['x', 'y'], ['y', 'x']]) {
      load(order.map((id) => line(id, 'marker-end="url(#mkr_end_x)"')).join(''), marker('mkr_end_x'))
      recolorInOneStep(ids, expected)
    }
  })

  it('a line keeps the marker it got, whatever its number, through more changes and for its copies', () => {
    load(['x', 'y'].map((id) => line(id, 'marker-end="url(#mkr_end_x)"')).join(''), marker('mkr_end_x'))
    recolor('x')
    svgCanvas.moveSelectedElements(5, 0)
    svgCanvas.setColor('stroke', '#00ff00')
    expect([look('x'), look('y')]).toEqual([['mkr_end_2_x', '#00ff00'], ['mkr_end_x', BLACK]])
    svgCanvas.selectOnly([byId('x')])
    svgCanvas.cloneSelectedElements(5, 5)
    const copy = svgCanvas.getSelectedElements()[0]!.id
    expect(look(copy)).toEqual([`mkr_end_${copy}`, '#00ff00'])
    recolor('x')
    expect([look('x'), look(copy)]).toEqual([['mkr_end_2_x', BLUE], [`mkr_end_${copy}`, '#00ff00']])
  })

  it('moving a line leaves the marker made for it, also when another line uses it', () => {
    load(['x', 'y'].map((id) => line(id, 'marker-end="url(#mkr_end_x)"')).join(''), marker('mkr_end_x'))
    svgCanvas.selectOnly([byId('x')])
    svgCanvas.moveSelectedElements(5, 0)
    expect([look('x'), look('y')]).toEqual([['mkr_end_x', BLACK], ['mkr_end_x', BLACK]])
  })

  it('a moved point of a line leaves its marker alone, also one that is made for another line', () => {
    load(['x', 'y'].map((id) => line(id, 'marker-end="url(#mkr_end_x)"')).join(''), marker('mkr_end_x'))
    byId('y').setAttribute('stroke', BLUE)
    const d = byId('y').getAttribute('d')
    byId('y').setAttribute('d', 'M0,0L9,20')
    const steps = svgCanvas.undoMgr.getUndoStackSize()
    // A path records it as a single change, and not in a batch.
    svgCanvas.addCommandToHistory(new svgCanvas.history.ChangeElementCommand(byId('y'), { d }))
    expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(steps + 1)
    expect([look('x'), look('y')]).toEqual([['mkr_end_x', BLACK], ['mkr_end_x', BLACK]])
  })

  it('a line with one marker at both ends that nothing else uses keeps it, and colors it', () => {
    load(line('x', 'marker-start="url(#mkr_end_x)" marker-end="url(#mkr_end_x)"'), marker('mkr_end_x'))
    recolorInOneStep(['x'], { x: ['mkr_end_x', BLUE] })
    expect(look('x', 'start')).toEqual(['mkr_end_x', BLUE])
  })

  it('a color that is only tried out leaves the marker of the other line', () => {
    load(['x', 'y'].map((id) => line(id, 'marker-end="url(#mkr_end_x)"')).join(''), marker('mkr_end_x'))
    svgCanvas.selectOnly([byId('x')])
    svgCanvas.setColor('stroke', BLUE, true)
    svgCanvas.call('changed', [byId('x')])
    expect(look('y')).toEqual(['mkr_end_x', BLACK])
  })

  it('a line whose id no marker can be named after does not color a marker another line uses', () => {
    load(['a b', 'y'].map((id) => line(id, 'marker-end="url(#mkr_end_y)"')).join(''), marker('mkr_end_y'))
    recolor('a b')
    expect([look('a b'), look('y')]).toEqual([['mkr_end_y', BLACK], ['mkr_end_y', BLACK]])
  })

  it('a marker that a rule names too stays as it is', () => {
    load(line('x', 'marker-end="url(#mkr_end_x)"') + `<style>.a{marker-end:url(#mkr\\_end_x)}</style>`, marker('mkr_end_x'))
    recolorInOneStep(['x'], { x: ['mkr_end_2_x', BLUE] })
    expect(byId('mkr_end_x').firstElementChild!.getAttribute('stroke')).toBe(BLACK)
  })
})

describe('a line that was copied before its marker changed', () => {
  let svgCanvas: SvgCanvas

  beforeEach(() => {
    sessionStorage.clear()
    svgCanvas = createSvgCanvasFixture()
    editor.svgCanvas = svgCanvas
    const panel = document.createElement('div')
    panel.id = 'tools_top'
    document.body.append(panel)
    const extension = markers.init()
    extension.callback()
    svgCanvas.extensions.markers = extension
    svgCanvas.bind('changed', (_window: unknown, elems: Element[]) => { extension.elementChanged({ elems }) })
  })

  const markerOf = (line: Element): Element | null => svgCanvas.getRefElem(line.getAttribute('marker-end'))
  const pick = (choice: string): void => {
    svgCanvas.selectOnly([svgCanvas.getElement('x')!])
    document.getElementById('end_marker_list_opts')!.dispatchEvent(new CustomEvent('change', { detail: { value: choice } }))
  }

  describe.each([['mcircle'], ['nomarker']])('to %s', (choice) => {
    it.each([['x', false], ['x', true], ['2_x', false], ['2_x', true]])('is pasted with the marker it had, mkr_end_%s, saved in between: %s', (name, saved) => {
      expect(svgCanvas.setSvgString(`<svg xmlns="${NS.SVG}" width="100" height="100"><defs>` +
        `<marker id="mkr_end_${name}" se_type="box"><path d="M0,0L9,9" fill="#000000" stroke="#000000"/></marker></defs>` +
        `<g class="layer"><title>Layer 1</title><path id="x" d="M0,0L9,9" stroke="#000000" marker-end="url(#mkr_end_${name})"/></g></svg>`)).toBe(true)
      svgCanvas.selectOnly([svgCanvas.getElement('x')!])
      svgCanvas.copySelectedElements()
      pick(choice)
      if (saved) svgCanvas.getSvgString()
      const steps = svgCanvas.undoMgr.getUndoStackSize()
      svgCanvas.pasteElements('in_place')
      const pasted = svgCanvas.getSelectedElements()[0]!
      const kinds = (): (string | null | undefined)[] => [svgCanvas.getElement('x')!, pasted].map((line) => markerOf(line)?.getAttribute('se_type'))
      const changed = choice === 'nomarker' ? undefined : choice
      expect(kinds()).toEqual([changed, 'box'])
      expect(markerOf(pasted)!.id).toBe(`mkr_end_${pasted.id}`)
      expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(steps + 1)
      svgCanvas.getSvgString()
      expect(kinds()).toEqual([changed, 'box'])
      expect(svgCanvas.getSvgContent().querySelectorAll('marker')).toHaveLength(changed ? 2 : 1)
      svgCanvas.undoMgr.undo()
      svgCanvas.undoMgr.undo()
      expect(markerOf(svgCanvas.getElement('x')!)!.getAttribute('se_type')).toBe('box')
    })
  })

  const kindOf = (line: Element): string | null | undefined => markerOf(line)?.getAttribute('se_type')
  const load = (): void => {
    expect(svgCanvas.setSvgString(`<svg xmlns="${NS.SVG}" width="100" height="100">` +
      '<g class="layer"><title>Layer 1</title><path id="x" d="M0,0L9,9" stroke="#000000"/></g></svg>')).toBe(true)
  }

  it.each([
    [undefined, false], [undefined, true], ['mcircle', false], ['mcircle', true]
  ])('is pasted with the marker it had after an undo took that away, then chosen: %s, saved in between: %s', (choice, saved) => {
    load()
    pick('box')
    svgCanvas.selectOnly([svgCanvas.getElement('x')!])
    svgCanvas.copySelectedElements()
    svgCanvas.undoMgr.undo()
    expect(kindOf(svgCanvas.getElement('x')!)).toBeUndefined()
    if (saved) svgCanvas.getSvgString()
    if (choice) pick(choice)
    svgCanvas.pasteElements('in_place')
    const pasted = svgCanvas.getSelectedElements()[0]!
    const expected = [choice, 'box', `mkr_end_${pasted.id}`]
    const now = (): unknown[] => [kindOf(svgCanvas.getElement('x')!), kindOf(pasted), markerOf(pasted)?.id]
    expect(now()).toEqual(expected)
    svgCanvas.getSvgString()
    expect(now()).toEqual(expected)
    expect(svgCanvas.getSvgContent().querySelectorAll('marker')).toHaveLength(choice ? 2 : 1)
  })

  it.each([[false], [true]])('every one of many markers comes back with undo and redo, saved after each step: %s', (saved) => {
    load()
    const choices = ['box', 'mcircle', 'nomarker', 'leftarrow', 'box', 'nomarker', 'rightarrow', 'mcircle_o']
    const kinds = [undefined, ...choices.map((choice) => choice === 'nomarker' ? undefined : choice)]
    const x = svgCanvas.getElement('x')!
    const markerCount = (): number => svgCanvas.getSvgContent().querySelectorAll('marker').length
    choices.forEach(pick)
    // Those that were replaced stay until a save, which drops them all.
    expect(markerCount()).toBe(6)
    svgCanvas.getSvgString()
    expect(markerCount()).toBe(1)
    for (let round = 0; round < 2; round++) {
      for (const kind of kinds.slice(0, -1).reverse()) {
        svgCanvas.undoMgr.undo()
        expect(kindOf(x)).toBe(kind)
        if (saved) svgCanvas.getSvgString()
      }
      for (const kind of kinds.slice(1)) {
        svgCanvas.undoMgr.redo()
        expect(kindOf(x)).toBe(kind)
        if (saved) svgCanvas.getSvgString()
      }
    }
    svgCanvas.getSvgString()
    expect(markerCount()).toBe(1)
  })
})
