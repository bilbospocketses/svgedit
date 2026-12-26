import { test, expect } from './fixtures.js'
import { boxOf, reach, setSnapping, takeGrip, transformOf, undoSize } from './box-helpers.js'
import { visitAndApproveStorage } from './helpers.js'
import { distance, drag, expectDrawn, load, outlines, redo, select, undo } from './outlines.js'
import type { Point } from './outlines.js'
import type { Page } from '@playwright/test'

// The grid has a step of ten. A side that is pulled goes to the grid once, while it is pulled. A move
// takes the whole shape along and changes nothing about its size.

const offGrid = (value: number) => Math.abs(value - Math.round(value / 10) * 10)

const rect = (place: string, transform = '') => `<rect id="t" ${place} fill="#ff0000" transform="${transform}"/>`
const ON = 'x="200" y="150" width="100" height="40"'
const OFF = 'x="203" y="154" width="97" height="43"'

/** Each with the angle it is turned by. */
const RESIZED: Record<string, [string, number]> = {
  'a shape on the grid': [rect(ON), 0],
  'a shape off the grid': [rect(OFF), 0],
  'a shape turned about its middle': [rect(ON, 'rotate(20 250 170)'), 20],
  'a shape off the grid, turned about its middle': [rect(OFF, 'rotate(20 251.5 175.5)'), 20],
  'a shape turned about another point': [rect(ON, 'rotate(20 200 150)'), 20],
  'a shape turned by a quarter': [rect(ON, 'rotate(90 250 170)'), 90],
  'a shape off the grid, turned by a quarter': [rect(OFF, 'rotate(90 251.5 175.5)'), 90],
  'a mirrored shape': [rect(ON, 'matrix(-1 0 0 1 503 4)'), 0]
}

const PULLS = [['e', [33, 12]], ['se', [33, 24]], ['nw', [-33, -24]], ['s', [-12, 24]]] as Array<[string, Point]>
const SIDES = { e: 'right', w: 'left', n: 'top', s: 'bottom' } as const
type Direction = keyof typeof SIDES

test.describe('Snapping to the grid', () => {
  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
    await setSnapping(page, true)
  })

  for (const [name, [markup, angle]] of Object.entries(RESIZED)) {
    /** Pulls each grip and hands over the sides from before, from under the mouse, and from after the release. */
    const pullEach = async (page: Page, check: (grip: string, sides: ReturnType<typeof reach>[], gap: number) => void) => {
      for (const [grip, pull] of PULLS) {
        await load(page, markup)
        await select(page)
        const start = await boxOf(page)
        // Along the sides of the shape, so that every grip is pulled outward.
        const turn = angle * Math.PI / 180
        await takeGrip(page, `resize_${grip}`, [
          pull[0] * Math.cos(turn) - pull[1] * Math.sin(turn), pull[0] * Math.sin(turn) + pull[1] * Math.cos(turn)
        ])
        const pulled = await boxOf(page)
        expect(distance(pulled, start), `${grip}: it was resized`).toBeGreaterThan(8)
        await page.mouse.up()
        const now = await boxOf(page)
        check(grip, [start, pulled, now].map(shape => reach(shape, angle)), distance(now, pulled))
      }
    }
    const pulledSides = (grip: string) => [...grip].map(direction => SIDES[direction as Direction])

    test(`${name} stays as it was pulled when the grip is let go`, async ({ page }) => {
      await pullEach(page, (grip, _sides, gap) => { expect(gap, grip).toBeLessThan(0.1) })
    })

    test(`the sides of ${name} that are not pulled stay`, async ({ page }) => {
      await pullEach(page, (grip, [start, , now]) => {
        for (const side of Object.values(SIDES).filter(side => !pulledSides(grip).includes(side))) {
          expect(Math.abs(now![side] - start![side]), `${grip}: ${side}`).toBeLessThan(0.1)
        }
      })
    })

    test(`the sides of ${name} that are pulled go to the grid`, async ({ page }) => {
      await pullEach(page, (grip, [, , now]) => {
        for (const side of pulledSides(grip)) {
          // Lines of the grid run along the sides at 0 and 90 degrees. At any other angle the size fits the grid.
          const size = ['left', 'right'].includes(side) ? now!.right - now!.left : now!.bottom - now!.top
          expect(offGrid(angle % 90 ? size : now![side]), `${grip}: ${side} ${now![side]}, size ${size}`).toBeLessThan(0.1)
        }
      })
    })
  }

  test('without snapping a pulled side stays under the mouse', async ({ page }) => {
    await setSnapping(page, false)
    for (const [markup, angle] of [RESIZED['a shape off the grid']!, RESIZED['a shape turned by a quarter']!]) {
      await load(page, markup)
      await select(page)
      const start = reach(await outlines(page), angle)
      const turn = angle * Math.PI / 180
      await takeGrip(page, 'resize_e', [33 * Math.cos(turn), 33 * Math.sin(turn)])
      await page.mouse.up()
      const now = reach(await outlines(page), angle)
      expect(now.right - start.right).toBeCloseTo(33, 1)
      expect(now.left).toBeCloseTo(start.left, 1)
    }
  })

  for (const [name, [markup, angle]] of Object.entries(RESIZED)) {
    test(`a side of ${name} that is pulled close to the other one leaves a step of the grid`, async ({ page }) => {
      const width = { before: 0, after: 0 }
      for (const pull of [-0.97, -1.02]) {
        await load(page, markup)
        await select(page)
        const start = reach(await boxOf(page), angle)
        width.before = start.right - start.left
        const turn = angle * Math.PI / 180
        await takeGrip(page, 'resize_e', [pull * width.before * Math.cos(turn), pull * width.before * Math.sin(turn)])
        await page.mouse.up()
        const now = reach(await boxOf(page), angle)
        width.after = now.right - now.left
        expect(width.after, `pulled by ${pull}`).toBeGreaterThan(0.5)
        expect(width.after, `pulled by ${pull}`).toBeLessThan(20.1)
        // The side that is not pulled is one of the two.
        const gap = Math.min(Math.abs(now.left - start.left), Math.abs(now.right - start.left))
        expect(gap, `pulled by ${pull}: the other side`).toBeLessThan(0.1)
      }
    })
  }

  test('with Shift one side goes to the grid and the other follows the shape', async ({ page }) => {
    await load(page, RESIZED['a shape off the grid']![0])
    await select(page)
    const start = reach(await boxOf(page))
    await page.keyboard.down('Shift')
    await takeGrip(page, 'resize_se', [33, 12])
    await page.mouse.up()
    await page.keyboard.up('Shift')
    const now = reach(await boxOf(page))
    expect(now.left).toBeCloseTo(start.left, 1)
    expect(now.top).toBeCloseTo(start.top, 1)
    expect(offGrid(now.right), `right ${now.right}`).toBeLessThan(0.1)
    expect((now.right - now.left) / (now.bottom - now.top)).toBeCloseTo((start.right - start.left) / (start.bottom - start.top), 3)
  })

  test('a shape that was moved and turned stays where it is when its turning grip is let go', async ({ page }) => {
    await load(page, rect(ON, 'translate(3 4) rotate(20 250 170)'))
    await select(page)
    const start = await outlines(page)
    await takeGrip(page, 'rotate', [60, 20])
    const turned = await outlines(page)
    expect(distance(turned, start), 'it was turned').toBeGreaterThan(8)
    await page.mouse.up()
    expect(distance(await outlines(page), turned), 'letting go').toBeLessThan(0.1)
    await undo(page)
    await expectDrawn(page, start, 'undo')
    await redo(page)
    expect(distance(await outlines(page), turned), 'redo').toBeLessThan(0.1)
  })

  for (const transform of ['translate(3 4) rotate(20 250 170)', 'rotate(20 200 150)']) {
    test(`a shape with ${transform} that is turned back to 0 by the grip stays where it is`, async ({ page }) => {
      await load(page, rect(ON, transform))
      await select(page)
      const start = await outlines(page)
      const list = await transformOf(page)
      const angle = () => page.evaluate(() => window.svgEditor.svgCanvas.getRotationAngle(document.getElementById('t')))
      const steps = await undoSize(page)
      // The grip straight above the middle of the shape is the angle 0. With Shift it goes there by itself.
      const middle = (await page.locator('#t').boundingBox())!
      await takeGrip(page, 'rotate', [20, 0])
      await page.keyboard.down('Shift')
      await page.mouse.move(middle.x + middle.width / 2 + 1, middle.y - 60, { steps: 3 })
      expect(await angle(), 'turned back').toBe(0)
      const turned = await outlines(page)
      expect(distance(turned, start), 'it was turned').toBeGreaterThan(8)
      await page.mouse.up()
      await page.keyboard.up('Shift')
      expect(distance(await outlines(page), turned), 'letting go').toBeLessThan(0.1)
      expect(await undoSize(page), 'undo steps').toBe(steps + 1)
      await undo(page)
      expect(await transformOf(page), 'undo').toBe(list)
      await expectDrawn(page, start, 'undo')
      await redo(page)
      expect(distance(await outlines(page), turned), 'redo').toBeLessThan(0.1)
    })
  }

  const MOVED: Record<string, string> = {
    'a rectangle with a size off the grid': rect(OFF),
    'a rectangle smaller than the grid': rect('x="200" y="150" width="4" height="3"'),
    'a rectangle on the grid': rect(ON),
    'a turned rectangle': rect(OFF, 'rotate(20 251.5 175.5)'),
    'a small circle': '<circle id="t" cx="203" cy="154" r="4" fill="#ff0000"/>',
    'an ellipse': '<ellipse id="t" cx="203" cy="154" rx="37" ry="4" fill="#ff0000"/>',
    'a line': '<line id="t" x1="203" y1="154" x2="258" y2="187" stroke="#ff0000"/>',
    'a short slanted line': '<line id="t" x1="203" y1="151" x2="206" y2="153" stroke="#ff0000"/>',
    'an image': '<image id="t" x="203" y="154" width="97" height="43" href="data:,"/>',
    'a path': '<path id="t" d="M203,154 H300 V197 Z" fill="#ff0000"/>'
  }

  for (const [name, markup] of Object.entries(MOVED)) {
    test(`an arrow key moves ${name} and changes nothing else`, async ({ page }) => {
      await load(page, markup)
      await select(page)
      const start = await outlines(page)
      const before = await boxOf(page)
      const list = await transformOf(page)
      await page.keyboard.press('ArrowRight')
      const now = await boxOf(page)
      const [from, to] = [reach(before), reach(now)]
      expect(to.right - to.left, 'width').toBeCloseTo(from.right - from.left, 1)
      expect(to.bottom - to.top, 'height').toBeCloseTo(from.bottom - from.top, 1)
      expect(to.left - from.left, 'it moved').toBeGreaterThan(4)
      await undo(page)
      expect(await transformOf(page), 'undo').toBe(list)
      await expectDrawn(page, start, 'undo')
      await redo(page)
      expect(distance(await boxOf(page), now), 'redo').toBeLessThan(0.1)
    })
  }

  /** Where each letter starts, in drawing coordinates. */
  const letters = (page: Page): Promise<Point[]> => page.locator('#t').evaluate((element) => {
    const text = element as unknown as SVGTextElement
    const matrix = (text.closest('g.layer') as SVGGElement).getScreenCTM()!.inverse().multiply(text.getScreenCTM()!)
    return Array.from({ length: text.getNumberOfChars() }, (_, i): [number, number] => {
      const { x, y } = text.getStartPositionOfChar(i)
      const point = new DOMPoint(x, y).matrixTransform(matrix)
      return [point.x, point.y]
    })
  })

  const PARTS = 'One<tspan x="206" y="187">Two</tspan><tspan x="211" dy="30">Three</tspan>'
  const TEXTS: Record<string, string> = {
    'on the grid': `<text id="t" x="200" y="150" font-size="20">${PARTS}</text>`,
    'off the grid': `<text id="t" x="203" y="154" font-size="20">${PARTS}</text>`,
    'with letters off the grid in size': `<text id="t" x="200" y="150" font-size="24">${PARTS}</text>`,
    'with tiny letters': `<text id="t" x="200" y="150" font-size="4">${PARTS}</text>`,
    'that is turned': `<text id="t" x="203" y="154" font-size="20" transform="rotate(20 220 160)">${PARTS}</text>`
  }

  for (const [name, markup] of Object.entries(TEXTS)) {
    test(`a text ${name} moves with all its parts`, async ({ page }) => {
      for (const [how, move] of Object.entries({
        'arrow keys': async () => {
          await page.keyboard.press('ArrowRight')
          await page.keyboard.press('ArrowDown')
        },
        align: () => page.evaluate(() => { window.svgEditor.svgCanvas.alignSelectedElements('l', 'page') }),
        drag: () => drag(page)
      })) {
        await load(page, markup)
        await select(page)
        const start = await letters(page)
        const steps = await undoSize(page)
        await move()
        const now = await letters(page)
        const [dx, dy] = [now[0]![0] - start[0]![0], now[0]![1] - start[0]![1]]
        expect(Math.hypot(dx, dy), `${how}: it moved`).toBeGreaterThan(4)
        for (const [i, [x, y]] of now.entries()) {
          expect(Math.hypot(x - start[i]![0] - dx, y - start[i]![1] - dy), `${how}: letter ${i}`).toBeLessThan(0.2)
        }
        await undo(page, await undoSize(page) - steps)
        for (const [i, [x, y]] of (await letters(page)).entries()) {
          expect(Math.hypot(x - start[i]![0], y - start[i]![1]), `${how}: undo, letter ${i}`).toBeLessThan(0.01)
        }
      }
    })
  }
})
