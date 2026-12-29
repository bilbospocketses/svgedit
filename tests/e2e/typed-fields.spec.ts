import { test, expect } from './fixtures.js'
import { reach, selectionBox, setSnapping, transformOf, undoSize } from './box-helpers.js'
import { visitAndApproveStorage } from './helpers.js'
import { distance, expectDrawn, load, outlines, redo, select, undo } from './outlines.js'
import type { Outline, Point } from './outlines.js'
import type { Page } from '@playwright/test'

// A value typed into the top panel changes what it names, in one undo step.

/** Types a value over the old one, as a person does. */
async function typeInto (page: Page, field: string, value: number | string) {
  const input = page.locator(`#${field}`).locator('input')
  await input.click({ clickCount: 3 })
  await page.keyboard.type(String(value))
  await page.keyboard.press('Enter')
}

const fieldValue = (page: Page, field: string) =>
  page.locator(`#${field}`).evaluate(element => Number((element as HTMLInputElement).value))

/** How far each point of the drawing went. */
const ways = (from: Outline[], to: Outline[]): Point[] => from.flatMap(({ points }, i) =>
  points.map(([x, y], j): Point => [to[i]!.points[j]![0] - x, to[i]!.points[j]![1] - y]))

const farthest = (a: Point[], b: Point[]) => Math.max(...a.map(([x, y], i) => Math.hypot(x - b[i]![0], y - b[i]![1])))

const middle = (shape: Outline[]): Point => {
  const { left, top, right, bottom } = reach(shape)
  return [(left + right) / 2, (top + bottom) / 2]
}

const RECT = '<rect id="t" x="200" y="150" width="100" height="40" fill="#ff0000"/>'
const turned = (markup: string, transform: string) => markup.replace('id="t"', `id="t" transform="${transform}"`)

/** Types into a field, checks that it is one step, that undo and redo work, and returns the two drawings. */
async function change (page: Page, markup: string, field: string, value: number | string) {
  await load(page, markup)
  await select(page)
  const list = await transformOf(page)
  const start = await outlines(page)
  const steps = await undoSize(page)
  await typeInto(page, field, value)
  const now = await outlines(page)
  return {
    start,
    now,
    expectNoStep: async () => {
      expect(await undoSize(page), 'undo steps').toBe(steps)
      expect(await transformOf(page), 'transform').toBe(list)
    },
    expectOneStep: async () => {
      expect(await undoSize(page), 'undo steps').toBe(steps + 1)
      await undo(page)
      expect(await transformOf(page), 'undo').toBe(list)
      await expectDrawn(page, start, 'undo')
      await redo(page)
      expect(distance(await outlines(page), now), 'redo').toBeLessThan(0.1)
    }
  }
}

test.describe('Fields of the top panel', () => {
  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
    await setSnapping(page, false)
  })

  // Each shape has its middle at 250,170. With a rotation about that point the fields work well, so a
  // rotation about any other has to do the same.
  for (const [name, markup, field, value] of [
    ['x of a rectangle', RECT, 'selected_x', 210],
    ['y of a rectangle', RECT, 'selected_y', 160],
    ['width of a rectangle', RECT, 'rect_width', 110],
    ['height of a rectangle', RECT, 'rect_height', 50],
    ['corner radius of a rectangle', RECT, 'rect_rx', 8],
    ['angle of a rectangle', RECT, 'angle', 30],
    ['x of a circle', '<circle id="t" cx="250" cy="170" r="30"/>', 'circle_cx', 260],
    ['radius of a circle', '<circle id="t" cx="250" cy="170" r="30"/>', 'circle_r', 40],
    ['radius of an ellipse', '<ellipse id="t" cx="250" cy="170" rx="50" ry="20"/>', 'ellipse_rx', 60],
    ['end of a line', '<line id="t" x1="200" y1="150" x2="300" y2="190" stroke="#ff0000"/>', 'line_x2', 310],
    ['width of an image', '<image id="t" x="200" y="150" width="100" height="40" href="data:,"/>', 'image_width', 110]
  ] as Array<[string, string, string, number]>) {
    test(`the ${name} changes a shape turned about another point as one turned about its middle`, async ({ page }) => {
      const model = await change(page, turned(markup, 'rotate(20 250 170)'), field, value)
      await model.expectOneStep()
      for (const transform of ['rotate(20 200 150)', 'rotate(20 0 0)', 'translate(10 5) rotate(20 250 170)', 'translate(10 5) rotate(20 200 150)']) {
        const { start, now, expectOneStep } = await change(page, turned(markup, transform), field, value)
        expect(farthest(ways(start, now), ways(model.start, model.now)), transform).toBeLessThan(0.1)
        await expectOneStep()
      }
    })
  }

  test('the x of a turned text moves it by as much', async ({ page }) => {
    for (const transform of ['rotate(20 220 142)', 'rotate(20 0 0)']) {
      const markup = `<text id="t" x="200" y="150" font-size="24" transform="${transform}">Word</text>`
      const { start, now, expectOneStep } = await change(page, markup, 'selected_x', 210)
      expect(farthest(ways(start, now), ways(start, start).map((): Point => [10, 0])), transform).toBeLessThan(0.1)
      await expectOneStep()
    }
  })

  const PATH = '<path id="t" d="M200,150 L300,150 L300,190 L200,190 Z" fill="#ff0000"/>'
  const GROUP = '<g id="t"><rect x="200" y="150" width="100" height="40" fill="#ff0000"/></g>'
  for (const [name, transform] of Object.entries({
    'no transform': '',
    'a move': 'translate(40 30)',
    'a rotation': 'rotate(20 250 170)',
    'a rotation about another point': 'rotate(20 200 150)',
    'a move and a rotation': 'translate(40 30) rotate(20 250 170)',
    'a matrix': 'matrix(-1 0 0 1 541 0)'
  })) {
    for (const [shape, markup] of Object.entries({ path: PATH, group: GROUP })) {
      test(`the x of a ${shape} with ${name} is where its left side goes, in one step`, async ({ page }) => {
        const { start, now, expectOneStep } = await change(page, transform ? turned(markup, transform) : markup, 'selected_x', 120)
        expect(reach(now).left, 'left').toBeCloseTo(120, 0)
        const way: Point = [120 - reach(start).left, 0]
        expect(farthest(ways(start, now), ways(start, start).map(() => way)), 'it only moved').toBeLessThan(0.6)
        await expectOneStep()
      })
    }
  }

  test('the page hears once of a typed x of a group, when it is done', async ({ page }) => {
    await load(page, GROUP)
    await select(page)
    await page.evaluate(() => {
      const { svgCanvas } = window.svgEditor
      const w = window as unknown as { heard: string[] }
      w.heard = []
      const before = svgCanvas.bind('changed', (...args: unknown[]) => {
        w.heard.push((args[1] as Element[]).map(({ id }) => id).join())
        return before?.(...args)
      })
    })
    const heard = () => page.evaluate(() => (window as unknown as { heard: string[] }).heard)
    const input = page.locator('#selected_x').locator('input')
    await input.click({ clickCount: 3 })
    await page.keyboard.type('120')
    expect(await heard(), 'typing').toEqual([])
    await page.keyboard.press('Enter')
    expect(await heard(), 'Enter').toEqual(['t'])
  })

  for (const [name, transform] of Object.entries({
    'a rotation': 'rotate(20 250 170)',
    'a rotation about another point': 'rotate(20 200 150)',
    'a move and a rotation': 'translate(10 5) rotate(20 250 170)',
    'a rotation behind a mirroring': 'matrix(-1 0 0 1 541 0) rotate(20 250 170)',
    'a matrix behind a rotation': 'rotate(20 291 170) matrix(-1 0 0 1 541 0)'
  })) {
    /** Types the shown angle and this much more, and checks that the shape turned by that much in its place. */
    const expectTurn = async (page: Page, add: number | 'back to 0') => {
      await load(page, turned(RECT, transform))
      await select(page)
      const shown = await fieldValue(page, 'angle')
      const by = add === 'back to 0' ? -shown : add
      const { start, now, expectOneStep, expectNoStep } = await change(page, turned(RECT, transform), 'angle', shown + by)
      const [x, y] = middle(start)
      const [cos, sin] = [Math.cos(by * Math.PI / 180), Math.sin(by * Math.PI / 180)]
      const wanted = start.map(({ ordered, points }) => ({
        ordered,
        points: points.map(([px, py]): Point => [x + (px - x) * cos - (py - y) * sin, y + (px - x) * sin + (py - y) * cos])
      }))
      expect(distance(now, wanted), `${shown} to ${shown + by}`).toBeLessThan(0.2)
      expect(await fieldValue(page, 'angle')).toBe(shown + by)
      // Behind a mirroring the field shows 0 from the start.
      await (by ? expectOneStep() : expectNoStep())
    }

    test(`the angle turns a shape with ${name} by what was added to it`, async ({ page }) => {
      for (const add of [10, 25]) await expectTurn(page, add)
    })

    test(`the angle 0 turns a shape with ${name} back by what was shown`, async ({ page }) => {
      await expectTurn(page, 'back to 0')
    })
  }

  // Each letter is shown on the canvas: `2` turns the shape to 2 degrees before `20` is there.
  test('an angle typed again letter by letter leaves the shape as the file wrote it', async ({ page }) => {
    for (const transform of ['rotate(20 200 150)', 'translate(40 30) rotate(20 250 170)', 'rotate(20, 250, 170)']) {
      await load(page, turned(RECT, transform))
      await select(page)
      const list = () => page.locator('#t').getAttribute('transform')
      const [before, start, steps] = [await list(), await outlines(page), await undoSize(page)]
      const input = page.locator('#angle').locator('input')
      await input.click({ clickCount: 3 })
      await page.keyboard.type('2')
      expect(distance(await outlines(page), start), `${transform}: 2`).toBeGreaterThan(8)
      await page.keyboard.type('0')
      await page.keyboard.press('Enter')
      expect(await list(), transform).toBe(before)
      expect(await undoSize(page), `${transform}: undo steps`).toBe(steps)
      const { angle, sides } = await selectionBox(page)
      expect(angle, `${transform}: the selection box`).toBeCloseTo(20, 3)
      expect(Math.abs(sides.left - reach(start, 20).left), `${transform}: the selection box`).toBeLessThan(2)
    }
  })

  for (const [shape, markup, moves] of [
    ['group', GROUP, 0], ['moved group', turned(GROUP, 'translate(40 30)'), 1], ['path', PATH, 0]
  ] as const) {
    test(`an x typed letter by letter moves a ${shape} once`, async ({ page }) => {
      const { start, now, expectOneStep } = await change(page, markup, 'selected_x', 120)
      expect(reach(now).left).toBeCloseTo(120, 1)
      expect(farthest(ways(start, now), ways(start, start).map((): Point => [120 - reach(start).left, 0])), 'it only moved').toBeLessThan(0.1)
      const count = (await transformOf(page)).match(/\(/g)?.length ?? 0
      expect(count, `the transforms of ${await transformOf(page)}`).toBeLessThanOrEqual(shape === 'path' ? 0 : moves + 1)
      await expectOneStep()
    })

    test(`the x of a ${shape} typed again changes nothing`, async ({ page }) => {
      await load(page, markup)
      await select(page)
      const own = await fieldValue(page, 'selected_x')
      const { start, now, expectNoStep } = await change(page, markup, 'selected_x', own)
      expect(distance(now, start)).toBeLessThan(0.01)
      await expectNoStep()
    })
  }

  // A connector is drawn anew after each move of the shape it is tied to.
  test('extensions hear of each letter of the x of a group', async ({ page }) => {
    await load(page, GROUP)
    await select(page)
    const own = String(await fieldValue(page, 'selected_x'))
    await page.locator('#selected_x').locator('input').click({ clickCount: 3 })
    await page.evaluate(() => {
      const w = window as unknown as { places: Record<string, number> }
      w.places = { before: 0, after: 0 }
      for (const when of ['before', 'after']) {
        const previous = window.svgEditor.svgCanvas.bind(`${when}-move`, (...args: unknown[]) => {
          w.places[when] = document.getElementById('t')!.getBoundingClientRect().x
          return previous?.(...args)
        })
      }
    })
    const place = () => page.evaluate(() => ({
      now: document.getElementById('t')!.getBoundingClientRect().x,
      ...(window as unknown as { places: { before: number, after: number } }).places
    }))
    for (const letter of own) {
      const { now: old } = await place()
      await page.keyboard.type(letter)
      const { now, before, after } = await place()
      expect(now, `${letter}: it moved`).not.toBeCloseTo(old, 0)
      expect(after, `${letter}: the last that they heard`).toBeCloseTo(now, 1)
      expect(before, `${letter}: heard before it`).not.toBeCloseTo(now, 0)
    }
  })

  test('a minus sign and a point stay while a number is typed', async ({ page }) => {
    for (const typed of ['-15', '.5', '-.5', '12.25']) {
      const turn = await change(page, turned(RECT, 'rotate(20 250 170)'), 'angle', typed)
      expect(await fieldValue(page, 'angle'), `angle ${typed}`).toBe(Number(typed))
      expect(Number(/^rotate\((\S+) /.exec(await transformOf(page))?.[1]), `angle ${typed}`).toBeCloseTo(Number(typed), 4)
      await turn.expectOneStep()
      const move = await change(page, RECT, 'selected_x', typed)
      expect(await fieldValue(page, 'selected_x'), `x ${typed}`).toBe(Number(typed))
      expect(reach(move.now).left, `x ${typed}`).toBeCloseTo(Number(typed), 3)
      await move.expectOneStep()
    }
  })

  test('a field that is emptied stays empty, and the shape as it is', async ({ page }) => {
    for (const field of ['selected_x', 'rect_width', 'angle']) {
      await load(page, turned(RECT, 'rotate(20 250 170)'))
      await select(page)
      const [start, steps] = [await outlines(page), await undoSize(page)]
      const input = page.locator(`#${field}`).locator('input')
      await input.click({ clickCount: 3 })
      await page.keyboard.press('Delete')
      expect(await input.inputValue(), field).toBe('')
      expect(distance(await outlines(page), start), field).toBeLessThan(0.01)
      await page.keyboard.press('Enter')
      expect(distance(await outlines(page), start), `${field}, Enter`).toBeLessThan(0.01)
      await page.keyboard.press('Tab')
      expect(distance(await outlines(page), start), `${field}, Tab`).toBeLessThan(0.01)
      expect(await undoSize(page), `${field}: undo steps`).toBe(steps)
    }
  })

  for (const [name, transform] of Object.entries({
    'no transform': '',
    'a move': 'translate(40 30)',
    'a rotation': 'rotate(20 250 170)',
    'a move and a rotation': 'translate(40 30) rotate(20 250 170)',
    'a rotation about another point': 'rotate(20 200 150)',
    'a scaling and a rotation': 'scale(0.8 1.2) rotate(20 250 170)',
    'a matrix': 'matrix(-1 0 0 1 541 0)'
  })) {
    test(`aligning a shape with ${name} puts its sides at the edges of the page`, async ({ page }) => {
      for (const [shape, markup] of Object.entries({ rectangle: RECT, path: PATH, group: GROUP })) {
        await load(page, transform ? turned(markup, transform) : markup)
        const [list, start] = [await transformOf(page), await outlines(page)]
        for (const [how, side, value] of [['l', 'left', 0], ['r', 'right', 640], ['t', 'top', 0], ['b', 'bottom', 480]] as const) {
          const say = `${shape}, ${side}`
          await select(page)
          await page.evaluate((how) => { window.svgEditor.svgCanvas.alignSelectedElements(how, 'page') }, how)
          expect(reach(await outlines(page))[side], say).toBeCloseTo(value, 0)
          await undo(page)
          expect(await transformOf(page), `${say}: undo`).toBe(list)
          await expectDrawn(page, start, `${say}: undo`)
        }
      }
    })
  }

  test('typing the angle that is already there changes nothing', async ({ page }) => {
    // The middle of this shape is at half a pixel each way.
    const markup = '<rect id="t" x="200" y="150" width="101" height="41" transform="rotate(20 250.5 170.5)"/>'
    const { start, now, expectNoStep } = await change(page, markup, 'angle', 20)
    expect(distance(now, start)).toBeLessThan(0.01)
    await expectNoStep()
    const { start: before, now: after, expectOneStep } = await change(page, markup, 'angle', 30)
    expect(farthest([middle(after)], [middle(before)]), 'middle').toBeLessThan(0.01)
    await expectOneStep()
  })
})
