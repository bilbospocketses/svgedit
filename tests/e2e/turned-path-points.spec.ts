import { test, expect } from './fixtures.js'
import { setSnapping, takeGrip, undoSize } from './box-helpers.js'
import { drawnColor, setRotationAngle, setSvgSource, visitAndApproveStorage } from './helpers.js'
import { distance, load, outlines, redo, select, undo, visualCenter } from './outlines.js'
import type { Outline, Point } from './outlines.js'
import type { Page } from '@playwright/test'

// Undo and redo of a changed point bring the path back to the very place where it was, on the screen and
// in the file. A rotation has a center of its own, which must not follow the points then.

const path = (transform: string) =>
  `<path id="t" d="M200,280 C230,220 270,220 300,280 L300,340 L200,340 Z" fill="#ff0000"${transform && ` transform="${transform}"`}/>`

const PATHS: Record<string, string> = {
  'a turned path': path('rotate(20 250 287.5)'),
  'a path turned about another point': path('rotate(20 200 280)'),
  'a moved and turned path': path('translate(30 10) rotate(20 250 287.5)'),
  'a path that is not turned': path('')
}

const grip = async (page: Page, index: number) => {
  const { x, y, width, height } = (await page.locator(`#pathpointgrip_${index}`).boundingBox())!
  return { x: x + width / 2, y: y + height / 2 }
}

/** A new point in the middle of a side leaves the middle of the path where it is. The other two move it. */
const EDITS: Record<string, (page: Page) => Promise<void>> = {
  'a dragged point': async (page) => {
    const { x, y } = await grip(page, 2)
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 50, y + 30, { steps: 4 })
    await page.mouse.up()
  },
  'an added point': async (page) => {
    const { x, y } = await grip(page, 2)
    await page.mouse.click(x, y)
    await page.locator('#tool_node_clone').click()
  },
  'a deleted point': async (page) => {
    const { x, y } = await grip(page, 1)
    await page.mouse.click(x, y)
    await page.locator('#tool_node_delete').click()
  }
}

const editPoints = (page: Page) => page.evaluate(() => {
  window.svgEditor.svgCanvas.pathActions.toEditMode(document.getElementById('t')!)
})

/** What the saved file draws, when it is opened again. The drawing on the canvas is replaced by it. */
async function outlinesOfFile (page: Page): Promise<Outline[]> {
  await setSvgSource(page, await page.evaluate(() => window.svgEditor.svgCanvas.getSvgString()))
  return outlines(page)
}

const expectAt = (now: Outline[], place: Outline[], label: string) => {
  expect(distance(now, place), label).toBeLessThan(0.1)
}

test.describe('Undo and redo of a change to the points of a path', () => {
  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
    await setSnapping(page, false)
  })

  for (const [name, markup] of Object.entries(PATHS)) {
    for (const [edit, change] of Object.entries(EDITS)) {
      for (const where of ['with the points open', 'after leaving the points']) {
        test(`${edit} of ${name}, ${where}`, async ({ page }) => {
          await load(page, markup)
          const [start, d, steps] = [await outlines(page), await page.locator('#t').getAttribute('d'), await undoSize(page)]
          await editPoints(page)
          await change(page)
          expect(await undoSize(page), 'one step').toBe(steps + 1)
          expect(await page.locator('#t').getAttribute('d'), 'it was changed').not.toBe(d)
          const edited = await outlines(page)
          if (where === 'after leaving the points') {
            await page.locator('#tool_select').click()
            expectAt(await outlines(page), edited, 'left')
          }
          await undo(page)
          expectAt(await outlines(page), start, 'undo')
          await redo(page)
          expectAt(await outlines(page), edited, 'redo')
          await undo(page)
          expectAt(await outlines(page), start, 'undo again')
          await redo(page)
          expectAt(await outlinesOfFile(page), edited, 'the file')
        })
      }

      test(`${edit} of ${name}, and a move after it`, async ({ page }) => {
        await load(page, markup)
        const [start, steps] = [await outlines(page), await undoSize(page)]
        await editPoints(page)
        await change(page)
        const edited = await outlines(page)
        await page.locator('#tool_select').click()
        await select(page)
        await page.keyboard.press('ArrowRight')
        const moved = await outlines(page)
        expect(distance(moved, edited), 'it was moved').toBeGreaterThan(0.5)
        expect(await undoSize(page), 'two steps').toBe(steps + 2)
        await undo(page)
        expectAt(await outlines(page), edited, 'undo the move')
        await undo(page)
        expectAt(await outlines(page), start, 'undo the change')
        await redo(page)
        expectAt(await outlines(page), edited, 'redo the change')
        await redo(page)
        expectAt(await outlines(page), moved, 'redo the move')
        expectAt(await outlinesOfFile(page), moved, 'the file')
      })
    }
  }
})

test.describe('Reorient path', () => {
  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
    await setSnapping(page, false)
  })

  for (const name of ['a turned path', 'a path turned about another point', 'a moved and turned path']) {
    test(`writes the rotation of ${name} into its points in one step, and Undo and Redo are exact`, async ({ page }) => {
      await load(page, PATHS[name]!)
      const attributes = () => page.locator('#t').evaluate(shape => ['d', 'transform'].map(name => shape.getAttribute(name)))
      const [start, before, steps] = [await outlines(page), await attributes(), await undoSize(page)]
      expect(before[1], 'at first').toContain('rotate(20')
      await select(page)
      await page.locator('#tool_reorient').click()
      const after = await attributes()
      expect(after[0], 'the points').not.toBe(before[0])
      expect(after[1], 'the transform').toBeNull()
      expectAt(await outlines(page), start, 'reoriented')
      expect(await undoSize(page), 'one step').toBe(steps + 1)
      for (const round of ['', ' again']) {
        await undo(page)
        expect(await attributes(), `undo${round}`).toEqual(before)
        await redo(page)
        expect(await attributes(), `redo${round}`).toEqual(after)
      }
      expectAt(await outlinesOfFile(page), start, 'the file')
    })
  }

  // A gradient goes by the box around the path, so it is turned along, as a copy with an id of its own.
  for (const [name, colors, place, count] of [
    ['the fill', 'fill="url(#lg)" stroke="#00ff00" stroke-width="4"', 0.12, 1],
    ['the stroke', 'fill="#00ff00" stroke="url(#lg)" stroke-width="30"', 0.03, 1],
    ['the fill and the stroke', 'fill="url(#lg)" stroke="url(#lg)" stroke-width="30"', 0.03, 2],
    ['the fill, written as a style', 'style="fill:url(#lg);stroke:#00ff00;stroke-width:4"', 0.12, 1]
  ] as const) {
    test(`turns a gradient in ${name} along, and Undo and Redo bring back the colors too`, async ({ page }) => {
      await setSvgSource(page, `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg">
        <defs><linearGradient id="lg"><stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#0000ff"/></linearGradient></defs>
        <g class="layer"><title>Layer 1</title><path id="t" d="M200,200L340,200L340,340L200,340Z" ${colors} transform="rotate(90 270 270)"/></g></svg>`)
      await page.waitForFunction(() => document.getElementById('t'))
      const file = () => page.evaluate(() => window.svgEditor.svgCanvas.getSvgString())
      const attributes = () => page.locator('#t').evaluate(shape => Object.fromEntries([...shape.attributes].map(({ name, value }) => [name, value])))
      /** The colors near the upper edge and near the lower one. */
      const colorsNow = async () => {
        await page.evaluate(() => { window.svgEditor.svgCanvas.clearSelection() })
        return [await drawnColor(page, '#t', 0.5, place), await drawnColor(page, '#t', 0.5, 1 - place)]
      }
      const [before, old, colorsBefore, steps] = [await file(), await attributes(), await colorsNow(), await undoSize(page)]
      expect(colorsBefore[0]![0], 'red at the top').toBeGreaterThan(200)
      expect(colorsBefore[1]![2], 'blue at the bottom').toBeGreaterThan(200)
      await select(page)
      await page.locator('#tool_reorient').click()
      const now = await attributes()
      expect(now.transform, 'the transform').toBeUndefined()
      expect([now.fill, now.stroke], 'a gradient of its own').not.toEqual([old.fill, old.stroke])
      expect(await colorsNow(), 'the colors stay where they were').toEqual(colorsBefore)
      expect(await undoSize(page), 'one step').toBe(steps + 1)

      // First without a save in between, which takes the gradients away that nothing uses.
      await undo(page)
      expect(await attributes(), 'Undo').toEqual(old)
      expect(await colorsNow(), 'the colors after Undo').toEqual(colorsBefore)
      await redo(page)
      expect(await attributes(), 'Redo').toEqual(now)
      expect(await colorsNow(), 'the colors after Redo').toEqual(colorsBefore)
      const after = await file()
      expect(after.match(/<linearGradient /g), 'the gradients in the file').toHaveLength(count)
      for (const round of ['', ' again']) {
        await undo(page)
        expect(await file(), `the file after Undo${round}`).toBe(before)
        expect(await colorsNow(), `the colors after Undo${round}`).toEqual(colorsBefore)
        await redo(page)
        expect(await file(), `the file after Redo${round}`).toBe(after)
        expect(await colorsNow(), `the colors after Redo${round}`).toEqual(colorsBefore)
      }
    })
  }
})

test.describe('Leaving the points of a turned path', () => {
  const ASIDE = path('rotate(20 200 280)')
  const attributes = (page: Page) => page.locator('#t').evaluate(shape => ['d', 'transform'].map(name => shape.getAttribute(name)))
  const leavePoints = (page: Page) => page.locator('#tool_select').click()

  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
    await setSnapping(page, false)
  })

  for (const [name, markup] of Object.entries({ 'its middle': PATHS['a turned path']!, 'another point': ASIDE })) {
    test(`changes nothing when no point was changed, turned about ${name}`, async ({ page }) => {
      await load(page, markup)
      const [start, before, steps] = [await outlines(page), await attributes(page), await undoSize(page)]
      await editPoints(page)
      await leavePoints(page)
      expect(await attributes(page)).toEqual(before)
      expectAt(await outlines(page), start, 'left')
      expect(await undoSize(page), 'undo steps').toBe(steps)
    })
  }

  for (const [way, turn] of Object.entries<(page: Page) => Promise<void>>({
    'the grip': async (page) => {
      await takeGrip(page, 'rotate', [80, 40])
      await page.mouse.up()
    },
    'the number': page => setRotationAngle(page, 65)
  })) {
    test(`after a changed point, ${way} turns the path about the middle that is seen`, async ({ page }) => {
      await load(page, ASIDE)
      const steps = await undoSize(page)
      await editPoints(page)
      await EDITS['a dragged point']!(page)
      const edited = await outlines(page)
      await leavePoints(page)
      expectAt(await outlines(page), edited, 'left')
      await select(page)
      const middle = await visualCenter(page)
      await turn(page)
      const [turned, now] = [await outlines(page), await visualCenter(page)]
      expect(distance(turned, edited), 'it was turned').toBeGreaterThan(10)
      expect(Math.hypot(now[0] - middle[0], now[1] - middle[1]), 'the middle').toBeLessThan(0.1)
      expect(await undoSize(page), 'two steps').toBe(steps + 2)
      await undo(page)
      expectAt(await outlines(page), edited, 'undo the turn')
      await redo(page)
      expectAt(await outlines(page), turned, 'redo the turn')
    })
  }

  for (const [name, markup] of Object.entries({ 'its middle': PATHS['a turned path']!, 'another point': ASIDE })) {
    test(`a sub-path added to a path turned about ${name} leaves it where it is`, async ({ page }) => {
      await load(page, markup)
      /** Each point of the path that its data name, in drawing coordinates. */
      const points = () => page.locator('#t').evaluate((element) => {
        const shape = element as unknown as SVGPathElement
        const matrix = (shape.closest('g.layer') as SVGGElement).getScreenCTM()!.inverse().multiply(shape.getScreenCTM()!)
        const numbers = shape.getAttribute('d')!.match(/-?[\d.]+(?:e-?\d+)?/g)!.map(Number)
        return Array.from({ length: numbers.length / 2 }, (_, i): [number, number] => {
          const { x, y } = new DOMPoint(numbers[2 * i], numbers[2 * i + 1]).matrixTransform(matrix)
          return [x, y]
        })
      })
      const farthest = (now: Point[], wanted: Point[]) =>
        Math.max(...wanted.map(([x, y], i) => Math.hypot(now[i]![0] - x, now[i]![1] - y)))
      const start = await points()
      await editPoints(page)
      await page.locator('#tool_add_subpath').click()
      const added: Point[] = [[420, 100], [500, 120], [440, 180]]
      for (const [x, y] of [...added, added[0]!]) {
        const place = await page.evaluate(([x, y]): [number, number] => {
          const place = new DOMPoint(x, y).matrixTransform(document.querySelector<SVGGElement>('#svgcontent g.layer')!.getScreenCTM()!)
          return [place.x, place.y]
        }, [x, y] as const)
        await page.mouse.click(...place)
      }
      const expectPlaces = async (label: string) => {
        const now = await points()
        expect(now.length, label).toBeGreaterThanOrEqual(start.length + added.length)
        expect(farthest(now, start), `${label}: the path`).toBeLessThan(0.1)
        expect(farthest(now.slice(start.length), added), `${label}: what was added`).toBeLessThan(1.01)
      }
      await expectPlaces('added')
      await leavePoints(page)
      await expectPlaces('left')
    })
  }
})
