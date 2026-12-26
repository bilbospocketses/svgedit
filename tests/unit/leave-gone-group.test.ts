// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { NS } from '../../packages/svgcanvas/core/namespaces.js'
import { createSvgCanvasFixture } from './helpers/createSvgCanvasFixture.js'

// What is drawn or pasted while a group or a link is open goes into it. When a step takes it out of the
// drawing it is left, or the next shape would be missing from the file.

describe('an open link that a step takes out of the drawing', () => {
  let svgCanvas: ReturnType<typeof createSvgCanvasFixture>

  beforeEach(() => { svgCanvas = createSvgCanvasFixture() })

  const elem = (id: string): Element => svgCanvas.getElement(id)!
  const selected = (): (string | undefined)[] => svgCanvas.getSelectedElements().filter(Boolean).map(elem => elem?.id).sort()
  const saved = (): string => svgCanvas.getSvgString()
  const R = '<rect id="r" x="10" y="10" width="20" height="20"/>'
  const link = (body: string, attrs = ''): string => `<a id="l" href="https://example.org/"${attrs}>${body}</a>`

  const load = (body: string): string => {
    expect(svgCanvas.setSvgString(`<svg xmlns="${NS.SVG}" width="640" height="480"><g class="layer"><title>Layer 1</title>${body}<rect id="o" width="5" height="5"/></g></svg>`)).toBe(true)
    svgCanvas.undoMgr.resetUndoStack()
    return saved()
  }
  const draw = (): void => {
    const rect = svgCanvas.addSVGElementsFromJson({ element: 'rect', attr: { id: 'drawn', x: 1, y: 1, width: 5, height: 5 } })
    svgCanvas.addCommandToHistory(new svgCanvas.history.InsertElementCommand(rect))
  }
  /** What is drawn now stands in the layer itself and in the file. */
  const expectDrawnInLayer = (): void => {
    expect(svgCanvas.getCurrentGroup()).toBeNull()
    draw()
    expect(elem('drawn')?.parentElement).toBe(svgCanvas.getCurrentDrawing().getCurrentLayer())
    expect(saved()).toContain('id="drawn"')
  }

  const TWO = '<g id="k"><rect id="r1" width="5" height="5"/><rect id="r2" width="7" height="7"/></g>'
  const WAYS: Record<string, { body: string, inside: string, act: () => void, left: string[] }> = {
    'deleting its only shape': { body: link(R), inside: 'r', act: () => { svgCanvas.deleteSelectedElements() }, left: [] },
    'cutting its only shape': {
      body: link(R), inside: 'r', left: [], act: () => { svgCanvas.copySelectedElements(); svgCanvas.deleteSelectedElements() }
    },
    'ungrouping inside it': { body: link(R + TWO), inside: 'k', act: () => { svgCanvas.ungroupSelectedElement() }, left: ['k', 'r'] },
    'taking the link off': { body: link(R + '<rect id="r2" width="7" height="7"/>'), inside: 'r', act: () => { svgCanvas.removeHyperlink() }, left: ['r', 'r2'] },
    'deleting its only shape in a moved link': {
      body: link(R, ' transform="translate(60 40)"'), inside: 'r', act: () => { svgCanvas.deleteSelectedElements() }, left: []
    },
    'taking a moved link off': {
      body: link(R + '<rect id="r2" width="7" height="7"/>', ' transform="translate(60 40)"'),
      inside: 'r', act: () => { svgCanvas.removeHyperlink() }, left: ['r', 'r2']
    },
    'deleting the only shape of a link in a group': {
      body: `<g id="g"><rect id="q" width="9" height="9"/>${link(R)}</g>`, inside: 'r', act: () => { svgCanvas.deleteSelectedElements() }, left: []
    }
  }

  for (const [name, { body, inside, act, left }] of Object.entries(WAYS)) {
    it(`${name} leaves it: the next shape is in the drawing and in the file, and Undo and Redo work`, () => {
      const before = load(body)
      svgCanvas.setContext(elem('l'))
      svgCanvas.selectOnly([elem(inside)], true)
      act()
      expect(elem('l')).toBeNull()
      expect(selected(), 'the selection').toEqual(left)
      expectDrawnInLayer()

      svgCanvas.undoMgr.undo()
      svgCanvas.undoMgr.undo()
      expect(saved(), 'Undo').toBe(before)
      expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(0)
      svgCanvas.undoMgr.redo()
      expect(elem('l')).toBeNull()
      expectDrawnInLayer()
    })
  }

  it('what was cut from it is pasted into the layer', () => {
    load(link(R))
    svgCanvas.setContext(elem('l'))
    svgCanvas.selectOnly([elem('r')], true)
    svgCanvas.copySelectedElements()
    svgCanvas.deleteSelectedElements()
    svgCanvas.pasteElements('in_place')
    const [pasted] = svgCanvas.getSelectedElements()
    expect(pasted?.parentElement).toBe(svgCanvas.getCurrentDrawing().getCurrentLayer())
    expect(saved()).toContain(`id="${pasted?.id}"`)
  })

  it('a step that leaves it in the drawing leaves it open', () => {
    load(link(R + '<rect id="r2" width="7" height="7"/>'))
    svgCanvas.setContext(elem('l'))
    svgCanvas.selectOnly([elem('r')], true)
    svgCanvas.deleteSelectedElements()
    expect(svgCanvas.getCurrentGroup()).toBe(elem('l'))
    draw()
    expect(elem('drawn').parentElement).toBe(elem('l'))
  })
})
