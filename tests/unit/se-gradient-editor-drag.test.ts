// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SeGradientEditor } from '../../src/editor/components/jgraduate/se-gradient-editor.js'
import '../../src/editor/components/jgraduate/se-gradient-editor.js'

const SVG_NS = 'http://www.w3.org/2000/svg'

type Paint = NonNullable<SeGradientEditor['paint']>

const linearPaint = (): Paint => {
  const grad = document.createElementNS(SVG_NS, 'linearGradient')
  for (const [name, value] of Object.entries({ x1: '0.1', y1: '0.1', x2: '0.9', y2: '0.9' })) grad.setAttribute(name, value)
  for (const [offset, color] of [['0', '#000000'], ['1', '#ffffff']] as const) {
    const stop = document.createElementNS(SVG_NS, 'stop')
    stop.setAttribute('offset', offset)
    stop.setAttribute('stop-color', color)
    stop.setAttribute('stop-opacity', '1')
    grad.append(stop)
  }
  return { type: 'linearGradient', alpha: 100, linearGradient: grad } as unknown as Paint
}

describe('se-gradient-editor while dragging', () => {
  let el: SeGradientEditor
  let frames: FrameRequestCallback[]
  let renders: number

  const settle = async (): Promise<void> => { for (let i = 0; i < 10; i++) await Promise.resolve() }
  const nextFrame = async (): Promise<void> => {
    await settle() // a browser finishes queued work before it draws
    frames.splice(0).forEach((cb) => { cb(0) })
    await settle()
  }
  const inShadow = (selector: string): HTMLElement => el.shadowRoot!.querySelector<HTMLElement>(selector)!
  const marker = (): HTMLElement => inShadow('.coord-marker')
  const fire = (target: Element, type: string, x: number, y = 0): void => {
    target.dispatchEvent(new PointerEvent(type, { pointerId: 1, buttons: 1, bubbles: true, composed: true, clientX: x, clientY: y }))
  }
  /** The gradient that OK would hand to the drawing. */
  const okResult = (): Element => {
    let paint: { linearGradient: Element } | undefined
    el.addEventListener('ok', (e) => { paint = (e as CustomEvent<{ paint: { linearGradient: Element } }>).detail.paint }, { once: true })
    inShadow('.buttons input').click()
    return paint!.linearGradient
  }

  beforeEach(async () => {
    frames = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb))
    document.body.textContent = ''
    el = document.createElement('se-gradient-editor') as SeGradientEditor
    el.paint = linearPaint()
    document.body.append(el)
    await settle()
    // jsdom has no pointer capture and no layout.
    for (const target of [marker(), inShadow('se-gradient-stop').shadowRoot!.querySelector('svg')!]) {
      Object.assign(target, { setPointerCapture () {}, releasePointerCapture () {} })
    }
    inShadow('.stop-track').getBoundingClientRect = () => new DOMRect(0, 0, 100, 40)
    renders = 0
    const { render } = el as unknown as { render: () => unknown }
    Object.assign(el, { render () { renders++; return render.call(el) } })
  })

  afterEach(() => {
    document.body.textContent = ''
    vi.unstubAllGlobals()
  })

  it('opens without waiting for a frame', () => {
    expect(marker()).not.toBeNull()
    expect(frames).toHaveLength(0)
  })

  it('draws a coordinate drag once per frame', async () => {
    fire(marker(), 'pointerdown', 0)
    for (let i = 1; i <= 10; i++) {
      fire(marker(), 'pointermove', i * 12.8, i * 12.8)
      await settle()
    }
    await nextFrame()
    expect(renders).toBe(1)
    expect(marker().style.left).toBe('128px')
  })

  it('draws a stop drag once per frame', async () => {
    const stop = inShadow('se-gradient-stop').shadowRoot!.querySelector('svg')!
    fire(stop, 'pointerdown', 0)
    await nextFrame()
    renders = 0
    for (let i = 1; i <= 10; i++) {
      fire(stop, 'pointermove', i * 3)
      await settle()
    }
    await nextFrame()
    expect(renders).toBe(1)
    expect(inShadow('.grad-container stop').getAttribute('offset')).toBe('0.3')
  })

  it('keeps the last position when the pointer is released before the frame', async () => {
    fire(marker(), 'pointerdown', 0)
    fire(marker(), 'pointermove', 64, 64)
    fire(marker(), 'pointermove', 192, 128)
    fire(marker(), 'pointerup', 192, 128)
    expect(okResult().getAttribute('x1')).toBe('0.75')
    expect(okResult().getAttribute('y1')).toBe('0.5')
    await nextFrame()
    expect(marker().style.left).toBe('192px')
    expect(marker().style.top).toBe('128px')
  })

  it('keeps the last stop position when the pointer is released before the frame', () => {
    const stop = inShadow('se-gradient-stop').shadowRoot!.querySelector('svg')!
    fire(stop, 'pointerdown', 0)
    fire(stop, 'pointermove', 10)
    fire(stop, 'pointermove', 40)
    fire(stop, 'pointerup', 40)
    expect(okResult().querySelector('stop')!.getAttribute('offset')).toBe('0.4')
  })

  it('draws the next change at once after a drag has ended', async () => {
    fire(marker(), 'pointerdown', 0)
    fire(marker(), 'pointermove', 64, 64)
    fire(marker(), 'pointerup', 64, 64)
    await settle()
    await nextFrame()
    renders = 0
    el._opacity = 50
    await settle()
    expect(renders).toBe(1)
    expect(frames).toHaveLength(0)
  })
})
