import { test, expect } from './fixtures.js'
import { boxOf, reach, selectionBox, setSnapping, takeGrip, transformOf, undoSize } from './box-helpers.js'
import { visitAndApproveStorage } from './helpers.js'
import { distance, drag, expectDrawn, load, outlines, redo, select, shift, undo } from './outlines.js'
import type { Point } from './outlines.js'
import type { Page } from '@playwright/test'

// A grip moves the sides that it pulls. The sides across from it were not touched, so they stay.

const SHAPES = '<rect x="200" y="150" width="100" height="40" fill="#ff0000"/><rect x="330" y="160" width="30" height="60" fill="#0000ff"/>'
const group = (transform: string) => `<g id="t" transform="${transform}">${SHAPES}</g>`

/** Each with the angle that the selection box is turned by: 0 where the rotation is not the angle that is seen. */
const GROUPS: Record<string, [transform: string, angle: number]> = {
  'only a move': ['translate(40 30)', 0],
  'only a rotation': ['rotate(20 280 185)', 20],
  'a rotation about another point': ['rotate(20 200 150)', 20],
  'a move and a rotation': ['translate(40 30) rotate(20 280 185)', 20],
  'a rotation behind a matrix': ['matrix(0.8 0.1 0.2 0.9 10 20) rotate(20 280 185)', 0],
  'a rotation behind a mirroring': ['matrix(-1 0 0 1 561 0) rotate(20 280 185)', 0],
  'a rotation behind a scaling': ['scale(0.8 1.2) rotate(20 280 185)', 0],
  'a matrix behind a rotation about another point': ['rotate(20 200 150) matrix(-1 0 0 1 561 0)', 20],
  'a matrix behind a move and a rotation': ['translate(40 30) rotate(20 280 185) matrix(0.8 0.1 0.2 0.9 10 20)', 20]
}

const PULLS = [['se', [40, 25]], ['nw', [-40, -25]], ['e', [40, 0]], ['s', [0, 30]]] as Array<[string, Point]>

/**
 * Pulls each grip of the selected shape: the sides it pulls follow the mouse, the others stay. Undo gives the
 * shape the transform of the file, which it no longer has while a group with a transform is open around it.
 */
async function expectOnlyPulledSidesMove (page: Page, reload: () => Promise<void>, inFile?: string) {
  for (const [grip, pull] of PULLS) {
    await reload()
    const list = inFile ?? await transformOf(page)
    const start = await outlines(page)
    const steps = await undoSize(page)
    const box = await boxOf(page)
    await takeGrip(page, `resize_${grip}`, pull)
    // Some shapes are stretched along the upright box, which only shows once the grip moves.
    const { angle } = await selectionBox(page)
    await page.mouse.up()

    const [dx, dy] = pull
    const turn = angle * Math.PI / 180
    const [right, down] = [dx * Math.cos(turn) + dy * Math.sin(turn), dy * Math.cos(turn) - dx * Math.sin(turn)]
    const sides = reach(box, angle)
    const now = await outlines(page)
    const wanted = {
      left: sides.left + (grip.includes('w') ? right : 0),
      top: sides.top + (grip.includes('n') ? down : 0),
      right: sides.right + (grip.includes('e') ? right : 0),
      bottom: sides.bottom + (grip.includes('s') ? down : 0)
    }
    for (const [side, value] of Object.entries(reach(await boxOf(page), angle)) as Array<[keyof typeof wanted, number]>) {
      expect(Math.abs(value - wanted[side]), `${grip}: ${side} is ${value}, not ${wanted[side]}`).toBeLessThan(0.6)
    }
    expect(await undoSize(page), `${grip}: undo steps`).toBe(steps + 1)
    await undo(page)
    expect(await transformOf(page), `${grip}: undo`).toBe(list)
    await expectDrawn(page, start, `${grip}: undo`)
    await redo(page)
    expect(distance(await outlines(page), now), `${grip}: redo`).toBeLessThan(0.1)
  }
}

test.describe('What a grip does not pull stays', () => {
  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
    await setSnapping(page, false)
  })

  for (const [name, [transform, turn]] of Object.entries(GROUPS)) {
    test(`the selection box fits a group with ${name}, before and after a drag`, async ({ page }) => {
      await load(page, group(transform))
      await select(page)
      expect((await selectionBox(page)).angle, 'the angle of the box at the start').toBeCloseTo(turn, 3)
      const start = await outlines(page)
      const fits = async (label: string) => {
        const { angle, sides } = await selectionBox(page)
        const shown = await page.evaluate(() => window.svgEditor.svgCanvas.getRotationAngle(document.getElementById('t')))
        expect(angle, `${label}: the angle of the box`).toBeCloseTo(shown, 3)
        const drawn = reach(await boxOf(page), angle)
        for (const side of ['left', 'top', 'right', 'bottom'] as const) {
          // The box stands one pixel off a shape without a stroke.
          expect(Math.abs(sides[side] - drawn[side]), `${label}: ${side} is ${sides[side]}, drawn at ${drawn[side]}`).toBeLessThan(2)
        }
      }
      await drag(page)
      expect(distance(await outlines(page), shift(start, 50, 20)), 'drag').toBeLessThan(0.5)
      await fits('after the drag')
      await undo(page)
      expect(await transformOf(page), 'undo').toBe(transform)
      await select(page)
      await fits('before the drag')
    })

    test(`a grip of a group with ${name} moves only the sides it pulls`, async ({ page }) => {
      await expectOnlyPulledSidesMove(page, async () => {
        await load(page, group(transform))
        await select(page)
      })
    })

    test(`the turn of a group with ${name} starts where the group stands`, async ({ page }) => {
      await load(page, group(transform))
      await select(page)
      const start = await outlines(page)
      const { angle } = await selectionBox(page)
      // Three pixels along the upper side of the box: less than two degrees.
      await takeGrip(page, 'rotate', [3 * Math.cos(angle * Math.PI / 180), 3 * Math.sin(angle * Math.PI / 180)])
      await page.mouse.up()
      const now = await outlines(page)
      expect(distance(now, start), 'it was turned').toBeGreaterThan(0.5)
      expect(distance(now, start), 'it was turned by a little').toBeLessThan(8)
      await undo(page)
      expect(await transformOf(page), 'undo').toBe(transform)
    })
  }

  test('the upper middle grip resizes when it is pressed in its center', async ({ page }) => {
    // The line to the grip that turns the shape ends there.
    await load(page, '<rect id="t" x="200" y="150" width="100" height="40" fill="#ff0000"/>')
    await select(page)
    await takeGrip(page, 'resize_n', [0, -30])
    await page.mouse.up()
    const { top, bottom } = reach(await boxOf(page))
    expect(top).toBeCloseTo(120, 0)
    expect(bottom).toBeCloseTo(190, 0)
  })

  for (const [name, around] of Object.entries({
    'no transform': '', 'a move': 'translate(60 40)', 'a move by the mouse': 'matrix(1 0 0 1 60 40)'
  })) {
    for (const [shape, transform] of Object.entries({
      moved: 'matrix(1 0 0 1 20 10)', mirrored: 'matrix(-1 0 0 1 541 0)', turned: 'rotate(20 250 170)'
    })) {
      test(`a grip of a ${shape} shape in a group with ${name} moves only the sides it pulls`, async ({ page }) => {
        await expectOnlyPulledSidesMove(page, async () => {
          await load(page, `<g id="g" transform="${around}"><rect id="t" x="200" y="150" width="100" height="40" fill="#ff0000"
            transform="${transform}"/><rect x="330" y="250" width="30" height="20"/></g>`)
          await page.evaluate(() => { window.svgEditor.svgCanvas.setContext(document.getElementById('g')) })
          await select(page)
        }, transform)
      })
    }
  }

  for (const [name, transform] of Object.entries({
    'no transform': '', 'a matrix': 'matrix(1 0 0 1 20 10)', 'a rotation': 'rotate(20 250 170)', 'a scaling': 'scale(1.2)',
    'a rotation behind a mirroring': 'matrix(-1 0 0 1 541 0) rotate(20 250 170)'
  })) {
    test(`a grip of a shape with ${name} and a thick stroke moves only the sides it pulls`, async ({ page }) => {
      await expectOnlyPulledSidesMove(page, async () => {
        await load(page, `<path id="t" d="M200,150 H300 V190 H200 Z" fill="#ff0000" stroke="#000000" stroke-width="20" transform="${transform}"/>`)
        await select(page)
      })
    })
  }
})
