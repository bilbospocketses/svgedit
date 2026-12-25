import { vi } from 'vitest'
import SvgCanvas from '../../packages/svgcanvas/svgcanvas.js'

describe('SvgCanvas destroy()', () => {
  const makeCanvas = (id = 'svgcanvas') => {
    document.body.textContent = ''
    return addCanvas(id)
  }

  const addCanvas = (id: string) => {
    const svgEditor = document.createElement('div')
    svgEditor.id = 'svg_editor'
    const svgcanvas = document.createElement('div')
    svgcanvas.id = id
    const workarea = document.createElement('div')
    workarea.id = 'workarea'
    workarea.append(svgcanvas)
    const toolsLeft = document.createElement('div')
    toolsLeft.id = 'tools_left'
    svgEditor.append(workarea, toolsLeft)
    document.body.append(svgEditor)
    return new SvgCanvas(svgcanvas, {
      canvas_expansion: 3,
      dimensions: [640, 480],
      initFill: { color: 'FF0000', opacity: 1 },
      initStroke: { width: 5, color: '000000', opacity: 1 },
      initOpacity: 1,
      imgPath: '../editor/images',
      langPath: 'locale/',
      extPath: 'extensions/',
      extensions: [],
      initTool: 'select',
      wireframe: false
    })
  }

  afterEach(() => {
    vi.restoreAllMocks()
    document.body.textContent = ''
  })

  it('detaches the global storage listener and the container listeners on destroy()', () => {
    const canvas = makeCanvas()
    const container = document.getElementById('svgcanvas')!
    const containerRemove = vi.spyOn(container, 'removeEventListener')
    const windowRemove = vi.spyOn(window, 'removeEventListener')

    canvas.destroy()

    // The global 'storage' listener is the real leak: window outlives the instance
    // and its handler closes over `this`.
    assert.ok(windowRemove.mock.calls.some((c) => c[0] === 'storage'))
    assert.ok(windowRemove.mock.calls.some((c) => c[0] === 'mouseup' && c[2] === true))

    // Every container listener wired by the constructor is detached too.
    const removed = (containerRemove.mock.calls as unknown as Array<Parameters<HTMLElement['removeEventListener']>>).map((c) => c[0])
    for (const type of ['mousedown', 'mousemove', 'click', 'touchend', 'dblclick', 'mouseup', 'mouseleave', 'mousewheel', 'DOMMouseScroll']) {
      assert.ok(removed.includes(type), `expected the ${type} listener to be removed`)
    }
  })

  /** Lets go of an open drag on the page around the canvases and counts the releases `canvas` hears. */
  const releaseOutside = (canvas: SvgCanvas) => {
    const heard = vi.fn((evt: Event) => { evt.stopImmediatePropagation() })
    // Ahead of the canvas's own listener, which needs a real layout.
    canvas.getContainer().addEventListener('mouseup', heard, true)
    canvas.setMode('select')
    canvas.setStarted(true)
    document.body.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }))
    canvas.setStarted(false)
    return heard.mock.calls.length
  }

  it('leaves another canvas its own listener for a release outside it', () => {
    const first = makeCanvas()
    const second = addCanvas('second')
    first.destroy()
    expect(releaseOutside(second)).toBe(1)
    second.destroy()
    expect(releaseOutside(second)).toBe(0)
  })

  it('a canvas hears a release outside it whatever id its container has', () => {
    const canvas = makeCanvas('editorContainer')
    expect(releaseOutside(canvas)).toBe(1)
    canvas.destroy()
  })

  it('mouseOutEvent() ends a drag whatever id the container has', () => {
    const canvas = makeCanvas('editorContainer')
    const heard = vi.fn((evt: Event) => { evt.stopImmediatePropagation() })
    canvas.getContainer().addEventListener('mouseup', heard, true)
    canvas.setMode('rect')
    canvas.setStarted(true)
    canvas.mouseOutEvent(new MouseEvent('mouseleave'))
    expect(heard).toHaveBeenCalledTimes(1)
    canvas.destroy()
  })

  it('is idempotent -- a second destroy() detaches nothing more', () => {
    const canvas = makeCanvas()
    canvas.destroy()

    const windowRemove = vi.spyOn(window, 'removeEventListener')
    canvas.destroy()

    assert.equal(windowRemove.mock.calls.length, 0)
  })
})
