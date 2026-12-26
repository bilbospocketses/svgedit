import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NS } from '../../packages/svgcanvas/core/namespaces.js'
import { init as initEvent } from '../../packages/svgcanvas/core/event.js'
import type { ISvgCanvas } from '../../packages/svgcanvas/core/svgcanvas-types.js'

const createSvgElement = (name: string) => {
  return document.createElementNS(NS.SVG, name)
}

describe('event', () => {
  let root: HTMLDivElement
  let canvas: Record<string, any>
  let svgcanvas: HTMLDivElement
  let svgcontent: SVGSVGElement
  let contentGroup: SVGGElement
  let rubberBox: SVGRectElement

  beforeEach(() => {
    root = document.createElement('div')
    root.id = 'root'
    document.body.append(root)

    svgcanvas = document.createElement('div')
    svgcanvas.id = 'svgcanvas'
    root.append(svgcanvas)

    svgcontent = createSvgElement('svg') as SVGSVGElement
    svgcontent.id = 'svgcontent'
    root.append(svgcontent)

    contentGroup = createSvgElement('g') as SVGGElement
    svgcontent.append(contentGroup)

    contentGroup.getScreenCTM = () => ({
      inverse: () => ({
        a: 1,
        b: 0,
        c: 0,
        d: 1,
        e: 0,
        f: 0
      })
    }) as unknown as DOMMatrix

    Object.defineProperty(contentGroup, 'transform', {
      value: { baseVal: { numberOfItems: 0 } },
      configurable: true
    })

    rubberBox = createSvgElement('rect') as SVGRectElement

    canvas = {
      spaceKey: false,
      started: false,
      rootSctm: { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 },
      rubberBox: null,
      selectorManager: {
        selectorParentGroup: createSvgElement('g'),
        getRubberBandBox () {
          return rubberBox
        }
      },
      $id (id: string) {
        return document.getElementById(id)
      },
      getContainer () {
        return svgcanvas
      },
      getDataStorage () {
        return { get () {} }
      },
      getSelectedElements () {
        return []
      },
      getZoom () {
        return 1
      },
      getStyle () {
        return { opacity: 1 }
      },
      getSvgRoot () {
        return svgcontent
      },
      getCurConfig () {
        return { gridSnapping: false, showRulers: false }
      },
      setRootSctm (m: SVGMatrix) {
        this.rootSctm = m
      },
      getRootSctm () {
        return this.rootSctm
      },
      getStarted () {
        return this.started
      },
      setStarted (started: boolean) {
        this.started = started
      },
      setStartX (x: number) {
        this.startX = x
      },
      setStartY (y: number) {
        this.startY = y
      },
      getStartX () {
        return this.startX
      },
      getStartY () {
        return this.startY
      },
      setRStartX (x: number) {
        this.rStartX = x
      },
      setRStartY (y: number) {
        this.rStartY = y
      },
      getMouseTarget () {
        return contentGroup
      },
      getCurrentMode () {
        return this.currentMode || 'zoom'
      },
      setCurrentMode (mode: string) {
        this.currentMode = mode
      },
      setMode () {},
      setLastClickPoint () {},
      setStartTransform () {},
      clearSelection () {},
      setCurrentResizeMode () {},
      setJustSelected () {},
      pathActions: {
        clear () {}
      },
      setRubberBox (box: Element | null) {
        this.rubberBox = box
      },
      getRubberBox () {
        return this.rubberBox
      },
      runExtensions () {
        return []
      }
    }

    initEvent(canvas as unknown as ISvgCanvas)
  })

  afterEach(() => {
    root.remove()
  })

  it('mouseDownEvent() zoom mode uses clientY for rubberbox y', () => {
    canvas.setCurrentMode('zoom')
    canvas.mouseDownEvent({
      clientX: 10,
      clientY: 20,
      button: 0,
      altKey: false,
      shiftKey: false,
      preventDefault () {},
      target: contentGroup
    })

    expect(rubberBox.getAttribute('x')).toBe('10')
    expect(rubberBox.getAttribute('y')).toBe('20')
  })

  it('mouseDownEvent() starts a new drag, also when the last one never ended', () => {
    canvas.dragStartTransforms = new Map([[rubberBox, '']])
    canvas.mouseDownEvent({
      clientX: 10,
      clientY: 20,
      button: 0,
      altKey: false,
      shiftKey: false,
      preventDefault () {},
      target: contentGroup
    })
    expect(canvas.dragStartTransforms).toBeUndefined()
  })

  it('mouseOutEvent() dispatches mouseup with coordinates', () => {
    canvas.setCurrentMode('rect')
    canvas.setStarted(true)

    /** @type {{ x: number, y: number }|null} */
    let received = null
    svgcanvas.addEventListener('mouseup', (evt) => {
      received = { x: evt.clientX, y: evt.clientY }
    })

    canvas.mouseOutEvent(new MouseEvent('mouseleave', { clientX: 15, clientY: 25 }))

    expect(received).toEqual({ x: 15, y: 25 })
  })

  it('windowMouseUpEvent() hands the canvas one release from outside it, and the panel none', () => {
    const panel = document.createElement('div')
    document.body.append(panel)
    const onCanvas = vi.fn()
    const onPanel = vi.fn()
    svgcanvas.addEventListener('mouseup', onCanvas)
    panel.addEventListener('mouseup', onPanel)
    window.addEventListener('mouseup', canvas.windowMouseUpEvent, true)
    const release = (target: Element, button = 0) =>
      target.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 15, clientY: 25, button }))
    try {
      canvas.setCurrentMode('select')
      canvas.setStarted(true)
      release(panel)
      expect(onPanel).not.toHaveBeenCalled()
      expect(onCanvas).toHaveBeenCalledTimes(1)
      expect(onCanvas.mock.calls[0]![0]).toMatchObject({ clientX: 15, clientY: 25, button: 0 })

      // Another button, a release with no drag going on, and a mode that ends at the edge are not its business.
      release(panel, 2)
      canvas.setStarted(false)
      release(panel)
      canvas.setStarted(true)
      canvas.setCurrentMode('path')
      release(panel)
      expect(onPanel).toHaveBeenCalledTimes(3)
      expect(onCanvas).toHaveBeenCalledTimes(1)
    } finally {
      window.removeEventListener('mouseup', canvas.windowMouseUpEvent, true)
      panel.remove()
    }
  })

  it('windowMouseUpEvent() leaves a release on the canvas, or on something in it, to the canvas', () => {
    const shape = document.createElement('div')
    svgcanvas.append(shape)
    const heard: Event[] = []
    svgcanvas.addEventListener('mouseup', (evt) => {
      heard.push(evt)
      canvas.setStarted(false)
    })
    window.addEventListener('mouseup', canvas.windowMouseUpEvent, true)
    try {
      canvas.setCurrentMode('select')
      for (const target of [svgcanvas, shape]) {
        heard.length = 0
        canvas.setStarted(true)
        const release = new MouseEvent('mouseup', { bubbles: true, button: 0 })
        target.dispatchEvent(release)
        expect(heard).toHaveLength(1)
        expect(heard[0]).toBe(release)
      }
    } finally {
      window.removeEventListener('mouseup', canvas.windowMouseUpEvent, true)
    }
  })

  it('mouseDownEvent() returns early if root group is missing', () => {
    while (svgcontent.firstChild) {
      svgcontent.firstChild.remove()
    }
    expect(() => {
      canvas.mouseDownEvent({ button: 0 })
    }).not.toThrow()
  })

  it('reads the workarea computed style once per shift+wheel, not twice (#73)', () => {
    const workarea = document.createElement('div')
    workarea.id = 'workarea'
    root.append(workarea)

    const gcsSpy = vi.spyOn(window, 'getComputedStyle')
    try {
      canvas.DOMMouseScrollEvent({ shiftKey: true, clientX: 10, clientY: 10, preventDefault () {}, wheelDelta: 120 })
    } catch {
      // Downstream zoom math may throw under jsdom (empty computed sizes); we
      // only care that the workarea's computed style is read once per wheel.
    }

    const workareaReads = gcsSpy.mock.calls.filter((c) => c[0] === workarea).length
    expect(workareaReads).toBe(1)
  })

  // Audit #29 perf finding #71: the multiselect mousemove was alleged to do a
  // "full selection rebuild" every tick. It does not — it diffs the new
  // intersection list against the current selection and only adds/removes the
  // difference. These pin that incremental behaviour.
  const driveMultiselectMove = (selected: Element[], intersection: Element[]) => {
    canvas.setRubberBox(createSvgElement('rect'))
    canvas.setStarted(true)
    canvas.setCurrentMode('multiselect')
    canvas.getRStartX = () => 0
    canvas.getRStartY = () => 0
    canvas.getId = () => 'svg_1'
    canvas.textActions = { init () {} }
    canvas.getSelectedElements = () => selected
    canvas.getIntersectionList = () => intersection
    canvas.addToSelection = vi.fn()
    canvas.removeFromSelection = vi.fn()
    canvas.mouseMoveEvent({ clientX: 50, clientY: 50, button: 0, preventDefault () {} })
  }

  it('does not churn the selection when the intersection is unchanged (#71)', () => {
    const elemA = createSvgElement('rect')
    driveMultiselectMove([elemA], [elemA])

    expect(canvas.addToSelection).not.toHaveBeenCalled()
    expect(canvas.removeFromSelection).not.toHaveBeenCalled()
  })

  it('adds only the newly-intersected elements to the multiselect (#71)', () => {
    const elemA = createSvgElement('rect')
    const elemB = createSvgElement('rect')
    driveMultiselectMove([elemA], [elemA, elemB])

    expect(canvas.addToSelection).toHaveBeenCalledWith([elemB])
    expect(canvas.removeFromSelection).not.toHaveBeenCalled()
  })

  // Audit #29 perf finding #72: dragging selected elements re-measured each
  // element's bbox (getBBox -> forced layout) on every move. The local bbox is
  // invariant under the drag translate, so it's cached at drag start and threaded
  // into the selector resize, avoiding the per-move re-measure.
  it('caches the element bbox at drag start and reuses it for the selector resize (#72)', () => {
    const elemA = createSvgElement('rect')
    elemA.setAttribute('x', '10')
    elemA.setAttribute('y', '10')
    elemA.setAttribute('width', '40')
    elemA.setAttribute('height', '30')
    contentGroup.append(elemA)

    canvas.setStarted(true)
    canvas.setCurrentMode('select')
    canvas.getSelectedElements = () => [elemA]
    canvas.getStartX = () => 0
    canvas.getStartY = () => 0
    canvas.getId = () => 'svg_1'
    canvas.textActions = { init () {} }
    canvas.call = vi.fn()
    const resizeSpy = vi.fn()
    canvas.selectorManager.requestSelector = () => ({ resize: resizeSpy })

    // Move well past the 4px drag threshold to trigger the selector resize loop.
    canvas.mouseMoveEvent({ clientX: 100, clientY: 100, button: 0, preventDefault () {} })

    // bbox cached at drag start, and resize() received that cached bbox (not undefined).
    expect(canvas.dragStartBBoxes?.get(elemA)).toBeDefined()
    expect(resizeSpy).toHaveBeenCalled()
    expect(resizeSpy.mock.calls[0]![0]).toBeDefined()
  })
})
