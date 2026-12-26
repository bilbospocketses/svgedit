import type { Page } from '@playwright/test'
import type { Outline, Point } from './outlines.js'

/** How far a shape reaches to each side, along the sides of a box that may be turned. */
export interface Reach { left: number, top: number, right: number, bottom: number }

/** The sides of the upright box around a shape, or of the one turned by `angle` degrees. */
export function reach (shape: Outline[], angle = 0): Reach {
  const [cos, sin] = [Math.cos(angle * Math.PI / 180), Math.sin(angle * Math.PI / 180)]
  const points = shape.flatMap(({ points }) => points)
  const across = points.map(([x, y]) => x * cos + y * sin)
  const down = points.map(([x, y]) => y * cos - x * sin)
  return { left: Math.min(...across), top: Math.min(...down), right: Math.max(...across), bottom: Math.max(...down) }
}

/** The corners of an element's own box, in drawing coordinates. A shape without a size has one too. */
export async function boxOf (page: Page, id = 't'): Promise<Outline[]> {
  const points = await page.locator(`#${id}`).evaluate((element) => {
    const shape = element as unknown as SVGGraphicsElement
    const matrix = document.querySelector<SVGGElement>('#svgcontent g.layer')!.getScreenCTM()!.inverse()
      .multiply(shape.getScreenCTM()!)
    const { x, y, width, height } = shape.getBBox()
    return [[x, y], [x + width, y], [x + width, y + height], [x, y + height]].map(([x, y]): [number, number] => {
      const point = new DOMPoint(x, y).matrixTransform(matrix)
      return [point.x, point.y]
    })
  })
  return [{ points, ordered: true }]
}

/** The selection box as it is drawn: the angle it is turned by, and its sides along that angle. */
export async function selectionBox (page: Page): Promise<{ angle: number, sides: Reach }> {
  const { angle, points } = await page.evaluate(() => {
    const box = document.getElementById('selectedBox0') as unknown as SVGPathElement
    const toDrawing = document.querySelector<SVGGElement>('#svgcontent g.layer')!.getScreenCTM()!.inverse()
    const matrix = toDrawing.multiply(box.getScreenCTM()!)
    const { x, y, width, height } = box.getBBox()
    return {
      angle: Math.atan2(matrix.b, matrix.a) * 180 / Math.PI,
      points: [[x, y], [x + width, y], [x + width, y + height], [x, y + height]].map(([x, y]): [number, number] => {
        const point = new DOMPoint(x, y).matrixTransform(matrix)
        return [point.x, point.y]
      })
    }
  })
  return { angle, sides: reach([{ points, ordered: true }], angle) }
}

/** Takes a grip of the selected shape and moves it by whole pixels of the screen. The button stays down. */
export async function takeGrip (page: Page, grip: string, [dx, dy]: Point) {
  const box = (await page.locator(`#selectorGrip_${grip}`).boundingBox())!
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 3 })
  await page.mouse.move(x + dx, y + dy, { steps: 3 })
}

/** Turns snapping to the grid on or off, as the preferences do. */
export const setSnapping = (page: Page, isOn: boolean) => page.evaluate((isOn) => {
  window.svgEditor.svgCanvas.setConfig({ gridSnapping: isOn })
}, isOn)

export const undoSize = (page: Page) => page.evaluate(() => window.svgEditor.svgCanvas.undoMgr.getUndoStackSize())

/** The transform of an element, in one spelling: browsers differ in the commas they write. */
export const transformOf = async (page: Page, id = 't') =>
  (await page.locator(`#${id}`).getAttribute('transform') ?? '').replace(/,\s*/g, ' ')
