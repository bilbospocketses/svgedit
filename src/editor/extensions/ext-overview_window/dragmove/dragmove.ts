// https://github.com/knadh/dragmove.js
// Kailash Nadh (c) 2020.
// MIT License.
// can't use npm version as the dragmove is different.

interface Drag {
  target: HTMLElement
  handler: HTMLElement
  parent: Element
  onStart: (target: HTMLElement, lastX: number, lastY: number) => void
  onEnd: (target: HTMLElement, parent: Element, x: number, y: number) => void
  onDrag: (target: HTMLElement, x: number, y: number) => void
  isMoving: boolean
  hasStarted: boolean
  startX: number
  startY: number
  /** Where the last drag step put the element; a step the boundary refused does not count. */
  lastX: number
  lastY: number
}

const _drags: Drag[] = []
const _isTouch = window.ontouchstart !== undefined

const pointerPosition = (e: Event): { x: number; y: number } => {
  const me = e as MouseEvent & { touches?: TouchList }
  const { clientX, clientY } = me.touches?.[0] ?? me
  return { x: clientX, y: clientY }
}

const move = (drag: Drag, x: number, y: number): void => {
  if (!drag.isMoving) {
    return
  }
  const { target } = drag

  if (!drag.hasStarted) {
    drag.hasStarted = true
    if (drag.onStart) {
      drag.onStart(target, drag.lastX, drag.lastY)
    }
  }

  const nextX = x + drag.startX
  const nextY = y + drag.startY

  // If boundary checking is on, don't let the element cross the viewport.
  if (target.dataset.dragBoundary === 'true') {
    if (nextX < 1 || nextX >= window.innerWidth - target.offsetWidth) {
      return
    }
    if (nextY < 1 || nextY >= window.innerHeight - target.offsetHeight) {
      return
    }
  }

  drag.lastX = nextX
  drag.lastY = nextY
  target.style.left = nextX + 'px'
  target.style.top = nextY + 'px'
}

const listenOnDocument = (): void => {
  document.addEventListener(_isTouch ? 'touchmove' : 'mousemove', function (e: Event) {
    const { x, y } = pointerPosition(e)
    for (const drag of _drags) {
      move(drag, x, y)
    }
    for (const { target, onDrag, hasStarted } of _drags) {
      if (onDrag && hasStarted) {
        onDrag(target, parseInt(target.style.left), parseInt(target.style.top))
      }
    }
  })

  // On leaving click, stop moving.
  document.addEventListener(_isTouch ? 'touchend' : 'mouseup', function () {
    for (const drag of _drags) {
      const { target, parent, onEnd } = drag
      if (onEnd && drag.hasStarted) {
        onEnd(target, parent, parseInt(target.style.left), parseInt(target.style.top))
      }
      drag.isMoving = false
      drag.hasStarted = false
    }
  })
}

/**
 * Attach drag-move behavior to an element, dispatching start/drag/end callbacks with boundary support.
 * A later call for the same element and handler replaces the callbacks.
 */
export const dragmove = function (
  target: HTMLElement,
  handler: HTMLElement,
  parent: Element,
  onStart: Drag['onStart'],
  onEnd: Drag['onEnd'],
  onDrag: Drag['onDrag']
): void {
  const attached = _drags.find((drag) => drag.target === target && drag.handler === handler)
  if (attached) {
    Object.assign(attached, { parent, onStart, onEnd, onDrag })
    return
  }

  if (!_drags.length) {
    listenOnDocument()
  }
  const drag: Drag = {
    target, handler, parent, onStart, onEnd, onDrag,
    isMoving: false, hasStarted: false, startX: 0, startY: 0, lastX: 0, lastY: 0
  }
  _drags.push(drag)

  // On the first click and hold, record the offset of the pointer in relation
  // to the point of click inside the element.
  handler.addEventListener(_isTouch ? 'touchstart' : 'mousedown', function (e: Event) {
    e.stopPropagation()
    e.preventDefault()
    if (target.dataset.dragEnabled === 'false') {
      return
    }

    const { x, y } = pointerPosition(e)
    drag.isMoving = true
    drag.startX = target.offsetLeft - x
    drag.startY = target.offsetTop - y
  })
}

export { dragmove as default }
