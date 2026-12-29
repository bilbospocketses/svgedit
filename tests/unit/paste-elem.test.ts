import { NS } from '../../packages/svgcanvas/core/namespaces.js'
import { createSvgCanvasFixture } from './helpers/createSvgCanvasFixture'

describe('paste-elem', () => {
  let svgCanvas: ReturnType<typeof createSvgCanvasFixture>

  beforeEach(() => {
    svgCanvas = createSvgCanvasFixture()
    sessionStorage.clear()
  })

  afterEach(() => {
    document.body.textContent = ''
    sessionStorage.clear()
  })

  it('pastes copied elements and assigns new IDs', () => {
    const rect = svgCanvas.addSVGElementsFromJson({
      element: 'rect',
      attr: {
        id: 'rect-original',
        x: 10,
        y: 20,
        width: 30,
        height: 40
      }
    })

    svgCanvas.selectOnly([rect], true)
    svgCanvas.copySelectedElements()

    const undoSize = svgCanvas.undoMgr.getUndoStackSize()
    svgCanvas.pasteElements('in_place')

    expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(undoSize + 1)
    const pasted = svgCanvas.getSelectedElements()[0]!
    expect(pasted).toBeTruthy()
    expect(pasted.tagName).toBe('rect')
    expect(pasted.id).not.toBe('rect-original')

    expect(svgCanvas.getSvgContent().querySelector('#rect-original')).toBeTruthy()
    expect(svgCanvas.getSvgContent().querySelector('#' + pasted.id)).toBe(pasted)
  })

  it.each([
    ['rect', true, 0], ['fhpath', true, 0], ['rect', false, 1],
    // No press makes a shape here: the pen is between two points, or the mouse draws a frame.
    ['path', true, 1], ['zoom', true, 1]
  ])('while the tool is %s and the mouse is at work: %s, pastes %i shapes', (mode, isStarted, count) => {
    const rect = svgCanvas.addSVGElementsFromJson({ element: 'rect', attr: { id: 'original', width: 30, height: 40 } })
    svgCanvas.selectOnly([rect], true)
    svgCanvas.copySelectedElements()
    svgCanvas.setCurrentMode(mode)
    svgCanvas.setStarted(isStarted)
    const steps = svgCanvas.undoMgr.getUndoStackSize()
    svgCanvas.pasteElements('in_place')
    expect(svgCanvas.getSvgContent().querySelectorAll('rect')).toHaveLength(1 + count)
    expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(steps + count)
  })

  it('remaps internal url(#id) references when pasting', () => {
    const group = svgCanvas.addSVGElementsFromJson({
      element: 'g',
      attr: { id: 'group-original' }
    })

    const defs = document.createElementNS(NS.SVG, 'defs')
    const gradient = document.createElementNS(NS.SVG, 'linearGradient')
    gradient.id = 'grad-original'
    const stop = document.createElementNS(NS.SVG, 'stop')
    stop.setAttribute('offset', '0%')
    stop.setAttribute('stop-color', '#000')
    gradient.append(stop)
    defs.append(gradient)

    const rect = document.createElementNS(NS.SVG, 'rect')
    rect.id = 'rect-with-fill'
    rect.setAttribute('x', '0')
    rect.setAttribute('y', '0')
    rect.setAttribute('width', '10')
    rect.setAttribute('height', '10')
    rect.setAttribute('fill', 'url(#grad-original)')
    group.append(defs, rect)

    svgCanvas.selectOnly([group], true)
    svgCanvas.copySelectedElements()
    svgCanvas.pasteElements('in_place')

    const pastedGroup = svgCanvas.getSelectedElements()[0]!
    const pastedGradient = pastedGroup.querySelector('linearGradient')!
    const pastedRect = pastedGroup.querySelector('rect')!

    expect(pastedGradient).toBeTruthy()
    expect(pastedRect).toBeTruthy()
    expect(pastedGradient.id).not.toBe('grad-original')
    expect(pastedRect.getAttribute('fill')).toBe('url(#' + pastedGradient.id + ')')
  })

  it('does not throw on invalid clipboard JSON', () => {
    sessionStorage.setItem(svgCanvas.getClipboardID(), 'not-json')
    const undoSize = svgCanvas.undoMgr.getUndoStackSize()

    expect(() => svgCanvas.pasteElements('in_place')).not.toThrow()
    expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(undoSize)
  })

  it('does not throw on empty clipboard', () => {
    sessionStorage.setItem(svgCanvas.getClipboardID(), '[]')
    const undoSize = svgCanvas.undoMgr.getUndoStackSize()

    expect(() => svgCanvas.pasteElements('in_place')).not.toThrow()
    expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(undoSize)
  })

  describe('after a save dropped the gradient of the cut shape', () => {
    const file = (shape: string, defs = '<linearGradient id="svg_1"><stop offset="0" stop-color="#00aa00"/></linearGradient>'): string =>
      `<svg xmlns="${NS.SVG}" width="100" height="100"><defs>${defs}</defs><g class="layer"><title>Layer 1</title>${shape}</g></svg>`
    const draw = (): Element =>
      svgCanvas.addSVGElementsFromJson({ element: 'rect', attr: { id: svgCanvas.getNextId(), width: 5, height: 5 } })
    const cutAndSave = (): void => {
      svgCanvas.selectOnly([svgCanvas.getElement('svg_2')!])
      svgCanvas.cutSelectedElements()
      svgCanvas.getSvgString()
    }
    /** Pastes, and returns what paints the pasted shape. */
    const pastedWith = (): Element | null => {
      svgCanvas.pasteElements('in_place')
      return svgCanvas.getRefElem(svgCanvas.getSelectedElements()[0]!.getAttribute('fill'))
    }

    it.each([0, 1, 3])('pasting it after drawing %i shapes brings the gradient back', (shapes) => {
      expect(svgCanvas.setSvgString(file('<rect id="svg_2" width="9" height="9" fill="url(#svg_1)"/>'))).toBe(true)
      cutAndSave()
      for (let i = 0; i < shapes; i++) draw()
      expect(pastedWith()?.tagName).toBe('linearGradient')
      const ids = [...svgCanvas.getSvgContent().querySelectorAll('[id]')].map(({ id }) => id)
      expect(new Set(ids).size).toBe(ids.length)
    })

    it('pasting it into a new drawing brings the gradient back too', () => {
      expect(svgCanvas.setSvgString(file('<rect id="svg_2" width="9" height="9" fill="url(#svg_1)"/>'))).toBe(true)
      cutAndSave()
      svgCanvas.clear()
      draw()
      expect(pastedWith()?.tagName).toBe('linearGradient')
    })

    it('a new shape takes no id from inside a dropped symbol either', () => {
      expect(svgCanvas.setSvgString(file('<use id="svg_2" href="#s"/>', '<symbol id="s"><path id="svg_1" d="M0,0L9,9"/></symbol>'))).toBe(true)
      cutAndSave()
      expect(draw().id).toBe('svg_2')
      svgCanvas.pasteElements('in_place')
      expect(svgCanvas.getElement('svg_1')?.tagName).toBe('path')
    })

    it('a released id that a dropped gradient has is passed over, and the next ids go on from the last one', () => {
      expect(svgCanvas.setSvgString(file('<rect id="svg_2" width="9" height="9" fill="url(#svg_1)"/>'))).toBe(true)
      const drawing = svgCanvas.getCurrentDrawing()
      expect(svgCanvas.getNextId()).toBe('svg_3')
      cutAndSave()
      expect(drawing.releaseId('svg_1')).toBe(true)
      expect([svgCanvas.getNextId(), drawing.getId()]).toEqual(['svg_4', 'svg_4'])
      expect(drawing.releaseId('svg_4')).toBe(true)
      expect([svgCanvas.getNextId(), drawing.getId(), svgCanvas.getNextId()]).toEqual(['svg_4', 'svg_4', 'svg_5'])
    })

    it('giving out ids looks neither through the dropped defs nor at the ids passed over before', () => {
      const DEFS = 50
      const defs = Array.from({ length: DEFS }, (_, i) => `<symbol id="svg_${i + 1}"/>`).join('')
      expect(svgCanvas.setSvgString(file('', defs))).toBe(true)
      svgCanvas.getSvgString()
      const removed = Object.values(svgCanvas.removedElements)
      expect(removed).toHaveLength(DEFS)
      let looks = 0
      const count = <K extends 'querySelector' | 'querySelectorAll' | 'getElementsByTagName'>(elem: Element, name: K): void => {
        const method = elem[name] as (selector: string) => unknown
        elem[name] = ((selector: string) => { looks++; return method.call(elem, selector) }) as Element[K]
      }
      for (const def of removed) for (const name of ['querySelector', 'querySelectorAll', 'getElementsByTagName'] as const) count(def, name)
      expect(svgCanvas.getNextId()).toBe(`svg_${DEFS + 1}`)
      expect(looks).toBe(0)
      count(svgCanvas.getSvgContent(), 'querySelector')
      for (let i = 2; i <= 101; i++) expect(svgCanvas.getNextId()).toBe(`svg_${DEFS + i}`)
      expect(looks).toBe(100)
    })
  })
})
