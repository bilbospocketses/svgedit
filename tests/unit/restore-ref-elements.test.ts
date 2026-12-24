// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import type SvgCanvas from '../../packages/svgcanvas/svgcanvas.js'
import { NS } from '../../packages/svgcanvas/core/namespaces.js'
import { createSvgCanvasFixture } from './helpers/createSvgCanvasFixture.js'

// Saving removes the defs nothing uses. Undoing a delete must bring back every one the shape needs.
describe('undoing a delete after a save', () => {
  let svgCanvas: SvgCanvas

  beforeEach(() => { svgCanvas = createSvgCanvasFixture() })

  const deleteSaveUndo = (defs: string, shape: string): Element => {
    svgCanvas.setSvgString(
      `<svg xmlns="${NS.SVG}" width="100" height="100"><defs>${defs}</defs><g class="layer"><title>Layer 1</title>${shape}</g></svg>`
    )
    svgCanvas.selectOnly([svgCanvas.getElement('r')!])
    svgCanvas.deleteSelectedElements()
    svgCanvas.getSvgString()
    svgCanvas.undoMgr.undo()
    expect(svgCanvas.getElement('r')).not.toBeNull()
    return svgCanvas.getSvgContent()
  }
  const STOP = '<stop offset="0" stop-color="#ff0000"/>'

  it('restores a gradient and the templates it builds on', () => {
    const content = deleteSaveUndo(
      `<linearGradient id="a">${STOP}</linearGradient><linearGradient id="b" href="#a"/><linearGradient id="c" href="#b"/>`,
      '<rect id="r" width="9" height="9" fill="url(#c)"/>'
    )
    expect(['a', 'b', 'c'].filter((id) => !content.querySelector(`[id="${id}"]`))).toEqual([])
  })

  it('restores the symbol a use draws, and what the symbol uses', () => {
    const content = deleteSaveUndo(
      `<linearGradient id="a">${STOP}</linearGradient><symbol id="s"><rect width="9" height="9" fill="url(#a)"/></symbol>`,
      '<use id="r" href="#s"/>'
    )
    expect(content.querySelector('symbol[id="s"]')).not.toBeNull()
    expect(content.querySelector('linearGradient[id="a"]')).not.toBeNull()
  })

  it('restores the symbol that holds the shape a use draws', () => {
    const content = deleteSaveUndo('<symbol id="s"><path id="p" d="M0,0L9,9"/></symbol>', '<use id="r" href="#p"/>')
    expect(content.querySelector('symbol[id="s"] path[id="p"]')).not.toBeNull()
  })

  it.each([['url(#a%20b)', 'a b'], ['url(#a\\:b)', 'a:b']])('restores a def named by %s', (fill, id) => {
    const content = deleteSaveUndo(
      `<linearGradient id="${id}">${STOP}</linearGradient>`, `<rect id="r" width="9" height="9" fill="${fill}"/>`
    )
    expect([...content.querySelectorAll('linearGradient')].map((grad) => grad.id)).toEqual([id])
  })

  it.each(['gone', 'constructor'])('adds nothing for a reference to a missing def named %s', (id) => {
    const content = deleteSaveUndo('', `<rect id="r" width="9" height="9" fill="url(#${id})"/>`)
    expect(content.querySelector('defs')?.textContent ?? '').toBe('')
  })
})
