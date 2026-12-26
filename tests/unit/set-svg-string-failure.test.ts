// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type SvgCanvas from '../../packages/svgcanvas/svgcanvas.js'
import { NS } from '../../packages/svgcanvas/core/namespaces.js'
import { createSvgCanvasFixture } from './helpers/createSvgCanvasFixture.js'

let svgCanvas: SvgCanvas

const drawing = (body: string): string => `<svg xmlns="${NS.SVG}" width="200" height="100">${body}</svg>`

const state = () => ({
  content: svgCanvas.getSvgContent(),
  markup: svgCanvas.getSvgContent().outerHTML,
  place: [...svgCanvas.getSvgRoot().children].indexOf(svgCanvas.getSvgContent()),
  drawings: svgCanvas.getSvgRoot().querySelectorAll('#svgcontent').length,
  current: svgCanvas.getCurrentDrawing(),
  layer: svgCanvas.getCurrentDrawing().getCurrentLayerName(),
  size: [svgCanvas.contentW, svgCanvas.contentH],
  zoom: svgCanvas.getZoom(),
  undo: svgCanvas.undoMgr.getUndoStackSize(),
  redo: svgCanvas.undoMgr.getRedoStackSize(),
  selected: [...svgCanvas.getSelectedElements()]
})

beforeEach(() => {
  svgCanvas = createSvgCanvasFixture()
  expect(svgCanvas.setSvgString(drawing('<g><title>Old</title><rect id="old" width="5" height="5"/></g>'))).toBe(true)
  svgCanvas.setZoom(2)
  svgCanvas.selectOnly([document.getElementById('old')!])
})

describe('setSvgString leaves the drawing alone', () => {
  it.each([
    ['a text that is no XML', 'no drawing'],
    ['another kind of XML', '<note xmlns="urn:note"/>'],
    ['a shape without a drawing around it', `<rect xmlns="${NS.SVG}" id="new" width="5" height="5"/>`],
    // The address of the picture is read after the new drawing has taken the place of the old one.
    ['a drawing that fails half way', drawing('<rect id="new"/><image href="data:image/png;svgedit_url=%E0%A4%A;base64,AAAA"/>')]
  ])('when it gets %s', (_name, source) => {
    const before = state()
    expect(svgCanvas.setSvgString(source)).toBe(false)
    expect(state()).toEqual(before)
    expect(state().content).toBe(before.content)
    expect(state().current).toBe(before.current)
  })
})

it.each([
  ['a shape', `<rect xmlns="${NS.SVG}" id="new" width="5" height="5"/>`], ['another kind of XML', '<note xmlns="urn:note"/>'], ['no XML', 'no drawing']
])('a path that is being drawn is left alone when the file is %s', (_name, source) => {
  const clear = vi.spyOn(svgCanvas.pathActions, 'clear')
  try {
    expect(svgCanvas.setSvgString(source)).toBe(false)
    expect(clear).not.toHaveBeenCalled()
  } finally {
    // Every canvas has the same path actions.
    clear.mockRestore()
  }
})

it('a load that fails half way leaves the drawing its dropped defs, so undo still brings a gradient back', () => {
  svgCanvas.setSvgString(drawing('<defs><linearGradient id="g"/></defs><rect id="old" width="5" height="5" fill="url(#g)"/>'))
  svgCanvas.selectOnly([document.getElementById('old')!])
  svgCanvas.deleteSelectedElements()
  svgCanvas.getSvgString()
  const { removedElements, removedIds } = svgCanvas
  expect(removedElements.g).toBeDefined()

  expect(svgCanvas.setSvgString(drawing('<image href="data:image/png;svgedit_url=%E0%A4%A;base64,AAAA"/>'))).toBe(false)
  expect(svgCanvas.removedElements).toBe(removedElements)
  expect(svgCanvas.removedIds).toBe(removedIds)
  const gradient = removedElements.g
  svgCanvas.undoMgr.undo()
  expect(document.getElementById('old')).not.toBeNull()
  expect(svgCanvas.getSvgContent().querySelector('linearGradient')).toBe(gradient)
})

it('setSvgString says yes when only a listener fails, since the new drawing is there', () => {
  svgCanvas.bind('sourcechanged', vi.fn(() => { throw new Error('listener') }))
  expect(svgCanvas.setSvgString(drawing('<rect id="new"/>'))).toBe(true)
  expect(svgCanvas.getSvgContent().querySelector('#new')).not.toBeNull()
})
