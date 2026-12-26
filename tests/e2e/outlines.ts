import { expect } from './fixtures.js'
import { setSvgSource } from './helpers.js'
import type { Page } from '@playwright/test'

export type Point = [number, number]
export type Axis = 'h' | 'v'

/** One drawn shape as points in drawing coordinates, every transform applied. */
export interface Outline {
  points: Point[]
  /** False where a flip may start the outline at another point (rect, ellipse, circle). */
  ordered: boolean
}

const drawing = (body: string) => `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg">
  <g class="layer"><title>Layer 1</title>${body}</g>
</svg>`

export async function load (page: Page, body: string) {
  await setSvgSource(page, drawing(body))
  await page.waitForFunction(() => document.getElementById('t'))
  // Opening a drawing rewrites a path as absolute M, L, C, Q, A, S, T and Z. The canvas has to
  // flip every other segment type too, so put the path back as it was written.
  const d = /^\s*<path id="t" [^>]*?d="([^"]*)"/.exec(body)?.[1]
  if (d) await page.locator('#t').evaluate((path, d) => { path.setAttribute('d', d) }, d)
}

export async function select (page: Page, ids = ['t']) {
  await page.evaluate((ids) => {
    window.svgEditor.svgCanvas.selectOnly(ids.map(id => document.getElementById(id)!), true)
  }, ids)
}

/** Everything the element draws, in drawing coordinates. */
export async function outlines (page: Page, id = 't'): Promise<Outline[]> {
  return page.evaluate((id) => {
    const element = document.getElementById(id) as unknown as SVGGraphicsElement
    const toDrawing = (element.closest('g.layer') as SVGGElement).getScreenCTM()!.inverse()
    const leaves = element.localName === 'g'
      ? [...element.children] as SVGGraphicsElement[]
      : [element]
    return leaves.map((leaf) => {
      const matrix = toDrawing.multiply(leaf.getScreenCTM()!)
      const local: DOMPoint[] = []
      if (leaf instanceof SVGGeometryElement) {
        const length = leaf.getTotalLength()
        for (let i = 0; i <= 400; i++) local.push(leaf.getPointAtLength(length * i / 400))
      } else {
        const { x, y, width, height } = leaf.getBBox()
        local.push(new DOMPoint(x, y), new DOMPoint(x + width, y),
          new DOMPoint(x + width, y + height), new DOMPoint(x, y + height))
      }
      return {
        ordered: !(leaf === element && ['rect', 'ellipse', 'circle'].includes(leaf.localName)),
        points: local.map((point): [number, number] => {
          const { x, y } = point.matrixTransform(matrix)
          return [x, y]
        })
      }
    })
  }, id)
}

/** The center of the element's own box, in drawing coordinates. */
export async function visualCenter (page: Page, id = 't'): Promise<Point> {
  return page.evaluate((id): [number, number] => {
    const element = document.getElementById(id) as unknown as SVGGraphicsElement
    const toDrawing = (element.closest('g.layer') as SVGGElement).getScreenCTM()!.inverse()
    const box = element.getBBox()
    const center = new DOMPoint(box.x + box.width / 2, box.y + box.height / 2)
      .matrixTransform(toDrawing.multiply(element.getScreenCTM()!))
    return [center.x, center.y]
  }, id)
}

const mapPoints = (shape: Outline[], map: (point: Point) => Point): Outline[] =>
  shape.map(({ ordered, points }) => ({ ordered, points: points.map(map) }))

export const mirror = (shape: Outline[], axis: Axis, [cx, cy]: Point): Outline[] =>
  mapPoints(shape, ([x, y]) => axis === 'h' ? [2 * cx - x, y] : [x, 2 * cy - y])

export const shift = (shape: Outline[], dx: number, dy: number): Outline[] =>
  mapPoints(shape, ([x, y]) => [x + dx, y + dy])

/** The largest distance in pixels between two drawings of the same shape. */
export function distance (actual: Outline[], expected: Outline[]): number {
  const gap = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1])
  const farthest = (from: Point[], to: Point[]) =>
    Math.max(...from.map(point => Math.min(...to.map(other => gap(point, other)))))
  expect(actual).toHaveLength(expected.length)
  return Math.max(...actual.map(({ ordered, points }, i) => {
    const other = expected[i]!.points
    expect(points).toHaveLength(other.length)
    return ordered
      ? Math.max(...points.map((point, j) => gap(point, other[j]!)))
      : Math.max(farthest(points, other), farthest(other, points))
  }))
}

export async function expectDrawn (page: Page, expected: Outline[], label: string, id = 't') {
  expect(distance(await outlines(page, id), expected), label).toBeLessThan(1)
}

export const flip = (page: Page, axis: Axis) => page.locator(`#tool_flip_${axis}`).click()

export async function undo (page: Page, times = 1) {
  for (let i = 0; i < times; i++) await page.locator('#tool_undo').click()
}

export async function redo (page: Page, times = 1) {
  for (let i = 0; i < times; i++) await page.locator('#tool_redo').click()
}

/** Drags the element by 50 px, 20 px with the mouse, from a point well inside it. */
export async function drag (page: Page) {
  const from = await page.evaluate(() => {
    const element = document.getElementById('t')!
    const box = element.getBoundingClientRect()
    const isOnTop = (x: number, y: number) => element.contains(document.elementFromPoint(x, y))
    for (let row = 1; row < 40; row++) {
      for (let column = 1; column < 40; column++) {
        const x = Math.round(box.x + box.width * column / 40)
        const y = Math.round(box.y + box.height * row / 40)
        if ([[0, 0], [-2, 0], [2, 0], [0, -2], [0, 2]].every(([dx, dy]) => isOnTop(x + dx!, y + dy!))) return { x, y }
      }
    }
    throw new Error('no point of the element is on top')
  })
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x + 25, from.y + 10, { steps: 3 })
  await page.mouse.move(from.x + 50, from.y + 20, { steps: 3 })
  await page.mouse.up()
}
