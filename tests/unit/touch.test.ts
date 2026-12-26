import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { init as initTouch } from '../../packages/svgcanvas/core/touch.js'
import type { ISvgCanvas } from '../../packages/svgcanvas/core/svgcanvas-types.js'

interface SyntheticTouchPoint {
  target: EventTarget
  clientX: number
  clientY: number
  screenX: number
  screenY: number
}

interface SyntheticTouchEvent {
  type: string
  changedTouches: SyntheticTouchPoint[]
  preventDefault: () => void
}

type TouchEventHandler = (event: SyntheticTouchEvent) => void

const createSvgRoot = () => {
  const listeners: Record<string, TouchEventHandler> = {}
  return {
    listeners,
    addEventListener (type: string, handler: TouchEventHandler) { listeners[type] = handler },
    dispatch (type: string, event: SyntheticTouchEvent) { listeners[type]?.(event) }
  }
}

const OriginalMouseEvent = global.MouseEvent

beforeAll(() => {
  // JSDOM's MouseEvent requires a real Window; a lightweight stub keeps the adapter logic testable.
  global.MouseEvent = class extends Event {
    declare clientX: number | undefined
    declare clientY: number | undefined
    declare screenX: number | undefined
    declare screenY: number | undefined
    declare button: number
    declare buttons: number
    declare relatedTarget: EventTarget | null
    constructor (type: string, init: MouseEventInit = {}) {
      super(type, init)
      this.clientX = init.clientX
      this.clientY = init.clientY
      this.screenX = init.screenX
      this.screenY = init.screenY
      this.button = init.button ?? 0
      this.buttons = init.buttons ?? 0
      this.relatedTarget = init.relatedTarget ?? null
    }
  } as unknown as typeof MouseEvent
})

afterAll(() => {
  global.MouseEvent = OriginalMouseEvent
})

describe('touch adapter', () => {
  it('translates single touch to mouse event on target', () => {
    const svgroot = createSvgRoot()
    const svgCanvas = { svgroot }
    initTouch(svgCanvas as unknown as ISvgCanvas)

    const target = document.createElement('div')
    const received: Array<{ type: string; clientX: number; clientY: number; screenX: number; screenY: number }> = []
    target.addEventListener('mousedown', (ev) => {
      received.push({
        type: ev.type,
        clientX: ev.clientX,
        clientY: ev.clientY,
        screenX: ev.screenX,
        screenY: ev.screenY
      })
    })

    const preventDefault = vi.fn()
    svgroot.dispatch('touchstart', {
      type: 'touchstart',
      changedTouches: [{
        target,
        clientX: 12,
        clientY: 34,
        screenX: 56,
        screenY: 78
      }],
      preventDefault
    })

    expect(preventDefault).toHaveBeenCalled()
    expect(received).toEqual([{
      type: 'mousedown',
      clientX: 12,
      clientY: 34,
      screenX: 56,
      screenY: 78
    }])
  })

  it('maps move events and ignores multi-touch gestures', () => {
    const svgroot = createSvgRoot()
    initTouch({ svgroot } as unknown as ISvgCanvas)

    const target = document.createElement('div')
    let mouseDown = 0
    let mouseMove = 0
    target.addEventListener('mousedown', () => { mouseDown++ })
    target.addEventListener('mousemove', () => { mouseMove++ })

    svgroot.dispatch('touchstart', {
      type: 'touchstart',
      changedTouches: [
        { target, clientX: 1, clientY: 2, screenX: 3, screenY: 4 },
        { target, clientX: 5, clientY: 6, screenX: 7, screenY: 8 }
      ],
      preventDefault: vi.fn()
    })

    expect(mouseDown).toBe(0)

    svgroot.dispatch('touchmove', {
      type: 'touchmove',
      changedTouches: [
        { target, clientX: 9, clientY: 10, screenX: 11, screenY: 12 }
      ],
      preventDefault: vi.fn()
    })

    expect(mouseMove).toBe(1)

    // a multi-touch move must be ignored (changedTouches.length >= 2)
    svgroot.dispatch('touchmove', {
      type: 'touchmove',
      changedTouches: [
        { target, clientX: 13, clientY: 14, screenX: 15, screenY: 16 },
        { target, clientX: 17, clientY: 18, screenX: 19, screenY: 20 }
      ],
      preventDefault: vi.fn()
    })

    expect(mouseMove).toBe(1)
  })

  it('says that the button is down until the touch ends', () => {
    const svgroot = createSvgRoot()
    initTouch({ svgroot } as unknown as ISvgCanvas)
    const target = document.createElement('div')
    const received: Array<[string, number]> = []
    for (const type of ['mousedown', 'mousemove', 'mouseup'] as const) {
      target.addEventListener(type, (ev) => { received.push([ev.type, ev.buttons]) })
    }
    for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) {
      svgroot.dispatch(type, {
        type,
        changedTouches: [{ target, clientX: 0, clientY: 0, screenX: 0, screenY: 0 }],
        preventDefault: vi.fn()
      })
    }
    expect(received).toEqual([['mousedown', 1], ['mousemove', 1], ['mouseup', 0], ['mouseup', 0]])
  })

  it('maps touchcancel to mouseup so an interrupted drag ends', () => {
    const svgroot = createSvgRoot()
    initTouch({ svgroot } as unknown as ISvgCanvas)
    const target = document.createElement('div')
    const received: string[] = []
    target.addEventListener('mouseup', (ev) => { received.push(ev.type) })

    const preventDefault = vi.fn()
    svgroot.dispatch('touchcancel', {
      type: 'touchcancel',
      changedTouches: [{ target, clientX: 0, clientY: 0, screenX: 0, screenY: 0 }],
      preventDefault
    })

    expect(preventDefault).toHaveBeenCalled()
    expect(received).toEqual(['mouseup'])
  })
})
