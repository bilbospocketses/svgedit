import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getMatrix, transformPoint } from '../../packages/svgcanvas/core/math.js'
import { NS } from '../../packages/svgcanvas/core/namespaces.js'
import SvgCanvas from '../../packages/svgcanvas/svgcanvas.js'
import { createSvgCanvasFixture } from './helpers/createSvgCanvasFixture'

type TransformItem = {
  type: number
  matrix: DOMMatrix
  angle?: number
  cx?: number
  cy?: number
}

/**
 * Gives a jsdom SVG element a live-synced transform.baseVal (including replaceItem)
 * matching browser behavior so drag updates, consolidation, recalculateDimensions,
 * and undo attribute restores all stay consistent in unit tests.
 */
const installLiveTransformList = (el: Element): void => {
  const serialize = (items: TransformItem[]): string => items.map((t) => {
    if (t.type === SVGTransform.SVG_TRANSFORM_TRANSLATE) {
      return `translate(${t.matrix.e} ${t.matrix.f})`
    }
    if (t.type === SVGTransform.SVG_TRANSFORM_ROTATE) {
      return `rotate(${t.angle ?? 0} ${t.cx ?? 0} ${t.cy ?? 0})`
    }
    if (t.type === SVGTransform.SVG_TRANSFORM_SCALE) {
      return `scale(${t.matrix.a} ${t.matrix.d})`
    }
    const { a, b, c, d, e, f } = t.matrix
    return `matrix(${a} ${b} ${c} ${d} ${e} ${f})`
  }).join(' ')

  const origSet = el.setAttribute.bind(el)
  const origRemove = el.removeAttribute.bind(el)

  const parse = (attr: string | null): TransformItem[] => {
    if (!attr) return []
    const items: TransformItem[] = []
    const matcher = /([a-zA-Z]+)\(([^)]+)\)/g
    let match: RegExpExecArray | null
    while ((match = matcher.exec(attr))) {
      const [, kind, raw = ''] = match
      const nums = raw.split(/[,\s]+/).filter(Boolean).map(Number)
      const t = (el as unknown as SVGSVGElement).createSVGTransform() as unknown as TransformItem & {
        setMatrix: (m: DOMMatrix) => void
        setTranslate: (x: number, y: number) => void
        setScale: (sx: number, sy?: number) => void
        setRotate: (angle: number, cx?: number, cy?: number) => void
      }
      if (kind === 'translate') {
        t.setTranslate(nums[0] ?? 0, nums[1] ?? 0)
      } else if (kind === 'rotate') {
        t.setRotate(nums[0] ?? 0, nums[1] ?? 0, nums[2] ?? 0)
      } else if (kind === 'scale') {
        t.setScale(nums[0] ?? 1, nums[1] ?? nums[0] ?? 1)
      } else if (kind === 'matrix') {
        const m = (el as unknown as SVGSVGElement).createSVGMatrix()
        Object.assign(m, {
          a: nums[0] ?? 1,
          b: nums[1] ?? 0,
          c: nums[2] ?? 0,
          d: nums[3] ?? 1,
          e: nums[4] ?? 0,
          f: nums[5] ?? 0
        })
        t.setMatrix(m)
      }
      items.push(t)
    }
    return items
  }

  let items = parse(el.getAttribute('transform'))
  const syncAttr = (): void => {
    if (items.length === 0) {
      origRemove('transform')
    } else {
      origSet('transform', serialize(items))
    }
  }

  el.setAttribute = (name: string, value: string): void => {
    origSet(name, value)
    if (name === 'transform') {
      items = parse(value)
    }
  }
  el.removeAttribute = (name: string): void => {
    origRemove(name)
    if (name === 'transform') {
      items = []
    }
  }

  const baseVal = {
    get numberOfItems () { return items.length },
    getItem (i: number) { return items[i]! },
    appendItem (item: TransformItem) {
      items.push(item)
      syncAttr()
      return item
    },
    insertItemBefore (item: TransformItem, index: number) {
      const idx = Math.max(0, Math.min(index, items.length))
      items.splice(idx, 0, item)
      syncAttr()
      return item
    },
    replaceItem (item: TransformItem, index: number) {
      items[index] = item
      syncAttr()
      return item
    },
    removeItem (index: number) {
      const [removed] = items.splice(index, 1)
      syncAttr()
      return removed
    },
    clear () {
      items = []
      syncAttr()
    },
    initialize (item: TransformItem) {
      items = [item]
      syncAttr()
      return item
    }
  }

  Object.defineProperty(el, 'transform', {
    value: { baseVal },
    configurable: true
  })
}

const visualOrigin = (el: Element): { x: number; y: number } => {
  const x = Number(el.getAttribute('x') ?? '0')
  const y = Number(el.getAttribute('y') ?? '0')
  return transformPoint(x, y, getMatrix(el))
}

describe('one end for every drag of a selection', () => {
  let svgCanvas: ReturnType<typeof createSvgCanvasFixture>
  let container: HTMLElement
  let rectA: Element
  let rectB: Element

  const addRect = (id: string, x: number, y: number): Element => {
    const el = svgCanvas.addSVGElementsFromJson({
      element: 'rect',
      attr: { id, x, y, width: 100, height: 40, fill: '#ff0000', stroke: '#000000' }
    })
    installLiveTransformList(el)
    return el
  }

  const dispatchMouse = (
    target: EventTarget,
    type: 'mousedown' | 'mousemove' | 'mouseup',
    clientX: number,
    clientY: number,
    extra: MouseEventInit = {}
  ): void => {
    target.dispatchEvent(new MouseEvent(type, {
      bubbles: true,
      cancelable: true,
      clientX,
      clientY,
      button: 0,
      buttons: type === 'mouseup' ? 0 : 1,
      ...extra
    }))
  }

  /** Takes the focus from the window, and waits for the canvas to have looked where it went. */
  const blur = async (): Promise<void> => {
    window.dispatchEvent(new Event('blur'))
    await new Promise(resolve => { setTimeout(resolve) })
  }

  const startDrag = (target: Element, fromX = 250, fromY = 170, toX = 300, toY = 190): void => {
    dispatchMouse(target, 'mousedown', fromX, fromY, { button: 0, buttons: 1 })
    dispatchMouse(target, 'mousemove', fromX + 20, fromY + 8, { button: 0, buttons: 1 })
    dispatchMouse(target, 'mousemove', toX, toY, { button: 0, buttons: 1 })
  }

  beforeEach(() => {
    svgCanvas = createSvgCanvasFixture()
    svgCanvas.setConfig({ gridSnapping: false })
    container = svgCanvas.getContainer()

    const layer = svgCanvas.getSvgContent().querySelector('g')!
    const identity = svgCanvas.getSvgRoot().createSVGMatrix()
    ;(layer as unknown as SVGGraphicsElement).getScreenCTM = () => identity as unknown as DOMMatrix

    rectA = addRect('rectA', 200, 150)
    rectB = addRect('rectB', 200, 250)
    svgCanvas.selectOnly([rectA], true)
    svgCanvas.undoMgr.resetUndoStack()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    svgCanvas.destroy()
    document.body.textContent = ''
  })

  it('arrow key in mid-drag finalizes the drag before nudging so one undo undoes only the nudge', () => {
    svgCanvas.selectOnly([rectA, rectB], true)
    startDrag(rectA, 250, 170, 300, 190)
    expect(visualOrigin(rectA)).toEqual({ x: 250, y: 170 })
    expect(visualOrigin(rectB)).toEqual({ x: 250, y: 270 })

    // Arrow key nudge while left button is still held.
    svgCanvas.moveSelectedElements(10, 0)
    expect(visualOrigin(rectA)).toEqual({ x: 260, y: 170 })
    expect(visualOrigin(rectB)).toEqual({ x: 260, y: 270 })

    // Later release of the mouse button must not add a third step or corrupt history.
    dispatchMouse(rectA, 'mouseup', 300, 190, { button: 0, buttons: 0 })

    expect(svgCanvas.getStarted()).toBe(false)
    expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(2)

    // One undo reverts the arrow key, leaving the shapes at their dragged place.
    svgCanvas.undoMgr.undo()
    expect(visualOrigin(rectA)).toEqual({ x: 250, y: 170 })
    expect(visualOrigin(rectB)).toEqual({ x: 250, y: 270 })

    // A second undo reverts the drag cleanly back to the original places.
    svgCanvas.undoMgr.undo()
    expect(visualOrigin(rectA)).toEqual({ x: 200, y: 150 })
    expect(visualOrigin(rectB)).toEqual({ x: 200, y: 250 })
    expect(rectA.hasAttribute('transform')).toBe(false)
    expect(rectB.hasAttribute('transform')).toBe(false)
  })

  it('Tab in mid-drag finalizes the dragged shape before changing selection so one undo restores it', () => {
    svgCanvas.selectOnly([rectB], true)
    startDrag(rectB, 250, 270, 300, 290)
    expect(visualOrigin(rectB)).toEqual({ x: 250, y: 270 })

    // Tab cycles selection from rectB to rectA while left button is still held.
    svgCanvas.cycleElement(0)
    expect(svgCanvas.getSelectedElements()).toEqual([rectA])
    expect(svgCanvas.getStarted()).toBe(false)

    // Further motion and release from the old press must not move rectA or add a second undo step.
    dispatchMouse(container, 'mousemove', 340, 320, { button: 0, buttons: 1 })
    dispatchMouse(container, 'mouseup', 340, 320, { button: 0, buttons: 0 })

    expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(1)
    expect(visualOrigin(rectB)).toEqual({ x: 250, y: 270 })
    expect(visualOrigin(rectA)).toEqual({ x: 200, y: 150 })

    svgCanvas.undoMgr.undo()
    expect(visualOrigin(rectB)).toEqual({ x: 200, y: 250 })
    expect(visualOrigin(rectA)).toEqual({ x: 200, y: 150 })
    expect(rectB.hasAttribute('transform')).toBe(false)
    expect(rectA.hasAttribute('transform')).toBe(false)
  })

  it('a press elsewhere after a left-over drag finalizes the drag and does not swallow the panel release', () => {
    const panel = document.createElement('button')
    panel.id = 'outside_panel'
    document.body.append(panel)
    const onPanelUp = vi.fn()
    panel.addEventListener('mouseup', onPanelUp)

    startDrag(rectA, 250, 170, 300, 190)
    // Release is lost; next user action is pressing and releasing on a panel outside the canvas.
    dispatchMouse(panel, 'mousedown', 10, 10, { button: 0, buttons: 1 })
    const startedAfterDown = svgCanvas.getStarted()
    const undoAfterDown = svgCanvas.undoMgr.getUndoStackSize()

    dispatchMouse(panel, 'mouseup', 10, 10, { button: 0, buttons: 0 })

    expect(startedAfterDown).toBe(false)
    expect(undoAfterDown).toBe(1)
    expect(onPanelUp).toHaveBeenCalledTimes(1)
    expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(1)
    expect(visualOrigin(rectA)).toEqual({ x: 250, y: 170 })

    svgCanvas.undoMgr.undo()
    expect(visualOrigin(rectA)).toEqual({ x: 200, y: 150 })
    expect(rectA.hasAttribute('transform')).toBe(false)
  })

  it('a second button pressed in mid-drag finalizes the drag with one undo step', () => {
    startDrag(rectA, 250, 170, 300, 190)

    // Right button pressed while left button is still held, then both buttons released.
    dispatchMouse(rectA, 'mousedown', 300, 190, { button: 2, buttons: 3 })
    dispatchMouse(rectA, 'mouseup', 300, 190, { button: 2, buttons: 1 })
    dispatchMouse(rectA, 'mouseup', 300, 190, { button: 0, buttons: 0 })

    expect(svgCanvas.getStarted()).toBe(false)
    expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(1)
    expect(visualOrigin(rectA)).toEqual({ x: 250, y: 170 })

    svgCanvas.undoMgr.undo()
    expect(visualOrigin(rectA)).toEqual({ x: 200, y: 150 })
    expect(rectA.hasAttribute('transform')).toBe(false)
  })

  it('a tool changed by key in mid-drag finalizes the drag at its last real position with one undo step', () => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === 'r') svgCanvas.setMode('rect')
    }
    document.addEventListener('keydown', onKey)
    try {
      startDrag(rectA, 250, 170, 300, 190)

      // Tool switched via key while primary button is still held.
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }))
      expect(svgCanvas.getCurrentMode()).toBe('rect')
      expect(svgCanvas.getStarted()).toBe(false)

      // Subsequent move and release from the old press must not corrupt rectA or add a second undo step.
      dispatchMouse(container, 'mousemove', 400, 280, { button: 0, buttons: 1 })
      dispatchMouse(container, 'mouseup', 400, 280, { button: 0, buttons: 0 })

      expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(1)
      expect(visualOrigin(rectA)).toEqual({ x: 250, y: 170 })

      svgCanvas.undoMgr.undo()
      expect(visualOrigin(rectA)).toEqual({ x: 200, y: 150 })
      expect(rectA.hasAttribute('transform')).toBe(false)
    } finally {
      document.removeEventListener('keydown', onKey)
    }
  })

  it('a move with no button held ends the drag at its last real drag position with one undo step', () => {
    startDrag(rectA, 250, 170, 300, 190)

    // Release was lost outside the window; mouse re-enters over the start pixel with no button held,
    // then moves elsewhere with no button held.
    dispatchMouse(container, 'mousemove', 250, 170, { button: 0, buttons: 0 })
    dispatchMouse(container, 'mousemove', 420, 310, { button: 0, buttons: 0 })

    expect(svgCanvas.getStarted()).toBe(false)
    expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(1)
    expect(visualOrigin(rectA)).toEqual({ x: 250, y: 170 })

    svgCanvas.undoMgr.undo()
    expect(visualOrigin(rectA)).toEqual({ x: 200, y: 150 })
    expect(rectA.hasAttribute('transform')).toBe(false)
  })

  it('a new press after a lost release commits the first drag before starting the second', () => {
    startDrag(rectA, 250, 170, 300, 190)
    // Release is lost; next input is a fresh press and second drag of rectA by (+30, +10).
    startDrag(rectA, 300, 190, 330, 200)
    dispatchMouse(rectA, 'mouseup', 330, 200, { button: 0, buttons: 0 })

    expect(svgCanvas.getStarted()).toBe(false)
    expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(2)
    expect(visualOrigin(rectA)).toEqual({ x: 280, y: 180 })

    // One undo restores the end of the first drag; a second undo restores the start.
    svgCanvas.undoMgr.undo()
    expect(visualOrigin(rectA)).toEqual({ x: 250, y: 170 })
    svgCanvas.undoMgr.undo()
    expect(visualOrigin(rectA)).toEqual({ x: 200, y: 150 })
    expect(rectA.hasAttribute('transform')).toBe(false)
  })

  it('lost window focus ends a running drag once and stays idempotent on later release', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    startDrag(rectA, 250, 170, 300, 190)

    await blur()
    expect(svgCanvas.getStarted()).toBe(false)
    expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(1)

    // Calling again and receiving a stray late release must remain a no-op.
    await blur()
    dispatchMouse(container, 'mouseup', 300, 190, { button: 0, buttons: 0 })

    expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(1)
    expect(visualOrigin(rectA)).toEqual({ x: 250, y: 170 })

    svgCanvas.undoMgr.undo()
    expect(visualOrigin(rectA)).toEqual({ x: 200, y: 150 })
    expect(rectA.hasAttribute('transform')).toBe(false)
  })

  it('a focus that only moves into a frame of the page leaves the drag running', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    startDrag(rectA, 250, 170, 300, 190)
    await blur()
    expect(svgCanvas.getStarted()).toBe(true)
    dispatchMouse(rectA, 'mousemove', 320, 210)
    dispatchMouse(rectA, 'mouseup', 320, 210)
    expect(visualOrigin(rectA)).toEqual({ x: 270, y: 190 })
    expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(1)
  })

  it('the release of a drag that a key ended clicks no panel, and the next one does', () => {
    const panel = document.createElement('button')
    document.body.append(panel)
    const onPanelUp = vi.fn()
    panel.addEventListener('mouseup', onPanelUp)

    startDrag(rectA, 250, 170, 300, 190)
    svgCanvas.moveSelectedElements(10, 0)
    dispatchMouse(panel, 'mouseup', 10, 10)
    expect(onPanelUp).not.toHaveBeenCalled()
    expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(2)

    dispatchMouse(panel, 'mousedown', 10, 10)
    dispatchMouse(panel, 'mouseup', 10, 10)
    expect(onPanelUp).toHaveBeenCalledTimes(1)
  })

  it('two canvases on one page record a drag once', () => {
    const container = document.createElement('div')
    container.id = 'second'
    document.body.append(container)
    const config = svgCanvas.getCurConfig()
    const first = svgCanvas
    // The handlers serve the canvas that was made last.
    svgCanvas = new SvgCanvas(container, { ...config, dimensions: [640, 480] } as never)
    try {
      const layer = svgCanvas.getSvgContent().querySelector('g')!
      const identity = svgCanvas.getSvgRoot().createSVGMatrix()
      ;(layer as unknown as SVGGraphicsElement).getScreenCTM = () => identity as unknown as DOMMatrix
      vi.spyOn(svgCanvas, '$id').mockImplementation(id =>
        id === 'svgcontent' ? svgCanvas.getSvgContent() as unknown as HTMLElement : document.getElementById(id))
      const rect = addRect('rectC', 200, 150)
      svgCanvas.selectOnly([rect], true)
      svgCanvas.undoMgr.resetUndoStack()
      startDrag(rect, 250, 170, 300, 190)
      dispatchMouse(document.body, 'mousedown', 5, 5, { button: 2, buttons: 3 })
      dispatchMouse(document.body, 'mouseup', 5, 5)
      expect(svgCanvas.getStarted()).toBe(false)
      expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(1)
      expect(visualOrigin(rect)).toEqual({ x: 250, y: 170 })
    } finally {
      first.destroy()
    }
  })

  for (const [name, down, move] of [
    ['a pen turned to its eraser', { button: 5, buttons: 32 }, { buttons: 32 }],
    ['a script that names no buttons', { buttons: 0 }, { buttons: 0 }]
  ] as const) {
    it(`a drag by ${name} goes on while it moves`, () => {
      dispatchMouse(rectA, 'mousedown', 250, 170, down)
      dispatchMouse(rectA, 'mousemove', 270, 178, move)
      dispatchMouse(rectA, 'mousemove', 300, 190, move)
      expect(svgCanvas.getStarted()).toBe(true)
      dispatchMouse(rectA, 'mouseup', 300, 190)
      expect(visualOrigin(rectA)).toEqual({ x: 250, y: 170 })
      expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(1)
    })
  }

  it('pointercancel ends a running drag once and stays idempotent on later release', () => {
    startDrag(rectA, 250, 170, 300, 190)

    container.dispatchEvent(new Event('pointercancel', { bubbles: true }))
    expect(svgCanvas.getStarted()).toBe(false)
    expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(1)

    // Calling again and receiving a stray late release must remain a no-op.
    container.dispatchEvent(new Event('pointercancel', { bubbles: true }))
    dispatchMouse(container, 'mouseup', 300, 190, { button: 0, buttons: 0 })

    expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(1)
    expect(visualOrigin(rectA)).toEqual({ x: 250, y: 170 })

    svgCanvas.undoMgr.undo()
    expect(visualOrigin(rectA)).toEqual({ x: 200, y: 150 })
    expect(rectA.hasAttribute('transform')).toBe(false)
  })

  it('preserves touch drag through touch.ts without prematurely ending on touchmove', () => {
    // jsdom rejects Vitest's proxied `window` in `new MouseEvent(type, { view: window })`.
    // Strip only `view` so real jsdom MouseEvent semantics (including `buttons` defaulting to 0) apply.
    const OriginalMouseEvent = globalThis.MouseEvent
    globalThis.MouseEvent = class extends OriginalMouseEvent {
      constructor (type: string, init: MouseEventInit = {}) {
        const { view: _ignored, ...rest } = init
        super(type, rest)
      }
    } as typeof MouseEvent

    const fireTouch = (type: string, clientX: number, clientY: number) => {
      const touch = { target: rectA, clientX, clientY, screenX: clientX, screenY: clientY }
      svgCanvas.getSvgRoot().dispatchEvent(Object.assign(
        new Event(type, { bubbles: true, cancelable: true }),
        { changedTouches: [touch] }
      ))
    }

    try {
      fireTouch('touchstart', 250, 170)
      fireTouch('touchmove', 270, 180)
      fireTouch('touchmove', 300, 190)
      fireTouch('touchend', 300, 190)

      expect(svgCanvas.getStarted()).toBe(false)
      expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(1)
      expect(visualOrigin(rectA)).toEqual({ x: 250, y: 170 })

      svgCanvas.undoMgr.undo()
      expect(visualOrigin(rectA)).toEqual({ x: 200, y: 150 })
    } finally {
      globalThis.MouseEvent = OriginalMouseEvent
    }
  })

  it('preserves path tool multi-click drawing with buttons=0 between clicks', () => {
    svgCanvas.setMode('path')
    dispatchMouse(container, 'mousedown', 100, 100, { button: 0, buttons: 1 })
    dispatchMouse(container, 'mouseup', 100, 100, { button: 0, buttons: 0 })
    expect(svgCanvas.getStarted()).toBe(true)
    expect(svgCanvas.getDrawnPath()).not.toBeNull()

    // Moving with no button held between path clicks must keep the path live.
    dispatchMouse(container, 'mousemove', 160, 140, { button: 0, buttons: 0 })
    expect(svgCanvas.getStarted()).toBe(true)
    expect(svgCanvas.getDrawnPath()).not.toBeNull()
  })

  it('leaves zero undo steps when a plain click or unmoved press ends', async () => {
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    dispatchMouse(rectA, 'mousedown', 250, 170, { button: 0, buttons: 1 })
    dispatchMouse(rectA, 'mouseup', 250, 170, { button: 0, buttons: 0 })
    expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(0)

    dispatchMouse(rectA, 'mousedown', 250, 170, { button: 0, buttons: 1 })
    await blur()
    expect(svgCanvas.getStarted()).toBe(false)
    expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(0)
  })

  it('a plain click on a rotated multi-transform shape leaves transform, angle, undo, and redo intact', () => {
    const origTransform = 'translate(40 30) rotate(20 250 170)'
    rectA.setAttribute('transform', origTransform)
    // Seed a redo entry so we verify plain click neither pushes undo nor clears redo.
    svgCanvas.selectOnly([rectB], true)
    svgCanvas.moveSelectedElements(5, 0)
    svgCanvas.undoMgr.undo()
    expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(0)
    expect(svgCanvas.undoMgr.getRedoStackSize()).toBe(1)

    svgCanvas.selectOnly([rectA], true)
    dispatchMouse(rectA, 'mousedown', 250, 170, { button: 0, buttons: 1 })
    dispatchMouse(rectA, 'mouseup', 250, 170, { button: 0, buttons: 0 })

    expect(rectA.getAttribute('transform')).toBe(origTransform)
    expect(svgCanvas.getRotationAngle(rectA)).toBe(20)
    expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(0)
    expect(svgCanvas.undoMgr.getRedoStackSize()).toBe(1)
  })

  it('a shape that code takes out of the selection in mid-drag keeps its undo', () => {
    startDrag(rectA, 250, 170, 300, 190)
    svgCanvas.selectOnly([rectB], true)
    dispatchMouse(rectB, 'mouseup', 300, 190)
    expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(1)
    expect(visualOrigin(rectA)).toEqual({ x: 250, y: 170 })
    svgCanvas.undoMgr.undo()
    expect(rectA.hasAttribute('transform')).toBe(false)
    expect(visualOrigin(rectA)).toEqual({ x: 200, y: 150 })
  })

  it('tells the extensions of a drag without a step, as when code removes the shape in mid-drag', () => {
    const told: string[] = []
    svgCanvas.extensions.test = {
      beforeUndoStep: () => { told.push('step') },
      noUndoStep: () => { told.push('no step') }
    }
    startDrag(rectA, 250, 170, 300, 190)
    rectA.remove()
    expect(told).toEqual([])
    dispatchMouse(container, 'mouseup', 300, 190)
    expect([told, svgCanvas.undoMgr.getUndoStackSize()]).toEqual([['no step'], 0])
    svgCanvas.selectOnly([rectB], true)
    startDrag(rectB, 250, 270, 300, 290)
    dispatchMouse(rectB, 'mouseup', 300, 290)
    expect([told, svgCanvas.undoMgr.getUndoStackSize()]).toEqual([['no step', 'step'], 1])
  })

  it.each([
    ['a connector line, which can have been drawn anew', 'conn_1', ['step', 'no step']],
    ['a copy of one, which is an ordinary line', 'svg_9', ['no step']]
  ])('offers the extensions a step without a change only for %s', (_name, id, expected) => {
    const told: string[] = []
    svgCanvas.extensions.test = {
      beforeUndoStep: () => { told.push('step') },
      noUndoStep: () => { told.push('no step') }
    }
    rectA.id = id
    rectA.setAttributeNS(NS.SE, 'se:connector', 'a b')
    startDrag(rectA, 250, 170, 300, 190)
    rectA.remove()
    dispatchMouse(container, 'mouseup', 300, 190)
    expect([told, svgCanvas.undoMgr.getUndoStackSize()]).toEqual([expected, 0])
  })

  it('dragging a rotated multi-transform shape after clicking has one undo step that restores the old transform string', () => {
    const origTransform = 'translate(40 30) rotate(20 250 170)'
    rectA.setAttribute('transform', origTransform)
    svgCanvas.selectOnly([rectA], true)
    const startOrigin = visualOrigin(rectA)

    // Plain click first, then a real drag.
    dispatchMouse(rectA, 'mousedown', 250, 170, { button: 0, buttons: 1 })
    dispatchMouse(rectA, 'mouseup', 250, 170, { button: 0, buttons: 0 })
    expect(rectA.getAttribute('transform')).toBe(origTransform)

    startDrag(rectA, 250, 170, 300, 190)
    dispatchMouse(rectA, 'mouseup', 300, 190, { button: 0, buttons: 0 })

    expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(1)
    expect(visualOrigin(rectA).x).toBeCloseTo(startOrigin.x + 50, 4)
    expect(visualOrigin(rectA).y).toBeCloseTo(startOrigin.y + 20, 4)

    svgCanvas.undoMgr.undo()
    expect(rectA.getAttribute('transform')).toBe(origTransform)
    expect(svgCanvas.getRotationAngle(rectA)).toBe(20)
    expect(visualOrigin(rectA).x).toBeCloseTo(startOrigin.x, 4)
    expect(visualOrigin(rectA).y).toBeCloseTo(startOrigin.y, 4)
  })

  it('a plain click on a resize grip leaves transform, angle, undo, and redo intact', () => {
    const origTransform = 'translate(40 30) rotate(20 250 170)'
    rectA.setAttribute('transform', origTransform)
    svgCanvas.selectOnly([rectB], true)
    svgCanvas.moveSelectedElements(5, 0)
    svgCanvas.undoMgr.undo()
    expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(0)
    expect(svgCanvas.undoMgr.getRedoStackSize()).toBe(1)

    svgCanvas.selectOnly([rectA], true)
    const grip = document.getElementById('selectorGrip_resize_se')!
    dispatchMouse(grip, 'mousedown', 300, 190, { button: 0, buttons: 1 })
    dispatchMouse(grip, 'mouseup', 300, 190, { button: 0, buttons: 0 })

    expect(rectA.getAttribute('transform')).toBe(origTransform)
    expect(svgCanvas.getRotationAngle(rectA)).toBe(20)
    expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(0)
    expect(svgCanvas.undoMgr.getRedoStackSize()).toBe(1)
  })

  it('resizing a rotated multi-transform shape via a grip after clicking has one undo step that restores the old transform string', () => {
    const origTransform = 'translate(40 30) rotate(20 250 170)'
    rectA.setAttribute('transform', origTransform)
    svgCanvas.selectOnly([rectA], true)
    const grip = document.getElementById('selectorGrip_resize_se')!

    // Plain click on the grip first, then a real resize drag.
    dispatchMouse(grip, 'mousedown', 300, 190, { button: 0, buttons: 1 })
    dispatchMouse(grip, 'mouseup', 300, 190, { button: 0, buttons: 0 })
    expect(rectA.getAttribute('transform')).toBe(origTransform)

    dispatchMouse(grip, 'mousedown', 300, 190, { button: 0, buttons: 1 })
    dispatchMouse(grip, 'mousemove', 340, 215, { button: 0, buttons: 1 })
    dispatchMouse(grip, 'mouseup', 340, 215, { button: 0, buttons: 0 })

    expect(svgCanvas.getStarted()).toBe(false)
    expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(1)
    expect(rectA.getAttribute('transform')).not.toBe(origTransform)

    svgCanvas.undoMgr.undo()
    expect(rectA.getAttribute('transform')).toBe(origTransform)
    expect(svgCanvas.getRotationAngle(rectA)).toBe(20)
  })
})
