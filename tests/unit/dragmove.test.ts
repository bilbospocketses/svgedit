// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'

type Dragmove = typeof import('../../src/editor/extensions/ext-overview_window/dragmove/dragmove.js').dragmove
type Spies = { onStart: Mock, onEnd: Mock, onDrag: Mock }

// dragmove picks touch or mouse events the same way when it loads.
const touch = window.ontouchstart !== undefined
const DOWN = touch ? 'touchstart' : 'mousedown'
const MOVE = touch ? 'touchmove' : 'mousemove'
const UP = touch ? 'touchend' : 'mouseup'

const fire = (target: EventTarget, type: string, x = 0, y = 0): void => {
  target.dispatchEvent(new MouseEvent(type, { clientX: x, clientY: y, bubbles: true, cancelable: true }))
}

const spies = (): Spies => ({ onStart: vi.fn(), onEnd: vi.fn(), onDrag: vi.fn() })

describe('dragmove', () => {
  let dragmove: Dragmove
  let box: HTMLElement
  let parent: HTMLElement
  let listenersAdded: number

  const attach = (s: Spies, target = box): void => {
    dragmove(target, target, parent, s.onStart, s.onEnd, s.onDrag)
  }

  beforeEach(async () => {
    // The module listens on the document once per load, so every test starts from a fresh load.
    vi.resetModules()
    ;({ dragmove } = await import('../../src/editor/extensions/ext-overview_window/dragmove/dragmove.js'))
    document.body.textContent = ''
    parent = document.createElement('div')
    box = document.createElement('div')
    parent.append(box)
    document.body.append(parent)
    listenersAdded = 0
    for (const target of [document, box]) {
      const add = target.addEventListener.bind(target) as (...args: unknown[]) => void
      vi.spyOn(target, 'addEventListener').mockImplementation((...args: unknown[]) => { listenersAdded++; add(...args) })
    }
  })

  afterEach(() => { vi.restoreAllMocks() })

  it('moves the element with the pointer and reports each step', () => {
    const s = spies()
    attach(s)
    fire(document, MOVE, 5, 5)
    expect(s.onStart).not.toHaveBeenCalled()

    fire(box, DOWN, 10, 10)
    fire(document, MOVE, 30, 40)
    expect([box.style.left, box.style.top]).toEqual(['20px', '30px'])
    expect(s.onStart.mock.calls).toEqual([[box, 0, 0]])
    expect(s.onDrag.mock.calls).toEqual([[box, 20, 30]])

    fire(document, UP)
    expect(s.onEnd.mock.calls).toEqual([[box, parent, 20, 30]])
    fire(document, MOVE, 90, 90)
    expect(box.style.left).toBe('20px')
    expect(s.onDrag).toHaveBeenCalledTimes(1)
  })

  it('a click without a move reports nothing', () => {
    const s = spies()
    attach(s)
    fire(box, DOWN, 10, 10)
    fire(document, UP)
    expect(s.onStart).not.toHaveBeenCalled()
    expect(s.onEnd).not.toHaveBeenCalled()
  })

  it('does not start while dragging is turned off', () => {
    const s = spies()
    attach(s)
    box.dataset.dragEnabled = 'false'
    fire(box, DOWN, 10, 10)
    fire(document, MOVE, 30, 40)
    expect(box.style.left).toBe('')
  })

  it('drags two elements separately', () => {
    const other = document.createElement('div')
    parent.append(other)
    const [first, second] = [spies(), spies()]
    attach(first)
    attach(second, other)
    fire(other, DOWN, 0, 0)
    fire(document, MOVE, 7, 8)
    fire(document, UP)
    expect([box.style.left, other.style.left]).toEqual(['', '7px'])
    expect(first.onDrag).not.toHaveBeenCalled()
    expect(second.onDrag).toHaveBeenCalledTimes(1)
  })

  it('stops at the boundary, and reports where the element is rather than where the pointer is', () => {
    const s = spies()
    attach(s)
    box.dataset.dragBoundary = 'true'
    fire(box, DOWN, 0, 0)
    fire(document, MOVE, 20, 30)
    fire(document, MOVE, window.innerWidth + 50, 30)
    expect(box.style.left).toBe('20px')
    expect(s.onDrag).toHaveBeenLastCalledWith(box, 20, 30)
    fire(document, UP)
    expect(s.onEnd).toHaveBeenLastCalledWith(box, parent, 20, 30)
  })

  it('the next drag starts from where the boundary held the element', () => {
    const s = spies()
    attach(s)
    box.dataset.dragBoundary = 'true'
    fire(box, DOWN, 0, 0)
    fire(document, MOVE, 20, 30)
    fire(document, MOVE, window.innerWidth + 50, 30)
    fire(document, UP)
    fire(box, DOWN, 0, 0)
    fire(document, MOVE, 21, 31)
    expect(s.onStart).toHaveBeenLastCalledWith(box, 20, 30)
  })

  it('a second call for the same element adds no listeners and replaces the callbacks', () => {
    const [first, second] = [spies(), spies()]
    attach(first)
    const once = listenersAdded
    attach(second)
    expect(listenersAdded).toBe(once)

    fire(box, DOWN, 0, 0)
    fire(document, MOVE, 5, 5)
    fire(document, UP)
    for (const spy of Object.values(first)) expect(spy).not.toHaveBeenCalled()
    for (const spy of Object.values(second)) expect(spy).toHaveBeenCalledTimes(1)
  })

  it('more elements add no more document listeners', () => {
    attach(spies())
    const once = listenersAdded
    const other = document.createElement('div')
    parent.append(other)
    attach(spies(), other)
    expect(listenersAdded).toBe(once)
  })
})
