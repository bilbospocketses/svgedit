import type { Page } from '@playwright/test'

export type Place = readonly [number, number]

/** The point of the screen where a point of the drawing is shown, at its own size. */
export const onScreen = (page: Page, [x, y]: Place) => page.evaluate(([x, y]): [number, number] => {
  const root = document.getElementById('svgroot')!.getBoundingClientRect()
  const content = document.getElementById('svgcontent')!
  return [root.x + Number(content.getAttribute('x')) + x, root.y + Number(content.getAttribute('y')) + y]
}, [x, y] as const)

/** Presses at the first point of the drawing, goes through all others and lets go at the last. */
export async function pull (page: Page, points: readonly Place[], steps = 6) {
  const [first, ...others] = await Promise.all(points.map(point => onScreen(page, point)))
  await page.mouse.move(...first!)
  await page.mouse.down()
  for (const point of others) await page.mouse.move(...point, { steps })
  await page.mouse.up()
}

export const clickOn = async (page: Page, place: Place) => { await page.mouse.click(...await onScreen(page, place)) }

/** Opens a drawing with one layer, without any undo step, and waits for nothing: all of it is done at once. */
export const openDrawing = (page: Page, body: string) => page.evaluate((source) => {
  const { svgCanvas } = window.svgEditor
  if (!svgCanvas.setSvgString(source)) throw new Error('the drawing did not open')
  svgCanvas.undoMgr.resetUndoStack()
  window.svgEditor.updateCanvas()
}, `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg" xmlns:se="http://svg-edit.googlecode.com"><g class="layer"><title>Layer 1</title>${body}</g></svg>`)

/** The shapes of the saved file, each with its tag and as it is written there. */
export const savedShapes = (page: Page) => page.evaluate(() => {
  const file = new DOMParser().parseFromString(window.svgEditor.svgCanvas.getSvgString(), 'image/svg+xml')
  if (file.querySelector('parsererror')) throw new Error('the saved file is no XML')
  return [...file.querySelectorAll('svg > g > :not(title)')].filter(shape => shape.parentElement!.parentElement === file.documentElement)
    .map(shape => ({ id: shape.id, tag: shape.localName, text: shape.outerHTML }))
})
