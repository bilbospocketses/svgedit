import { test, expect } from './fixtures.js'
import { setRotationAngle, visitAndApproveStorage } from './helpers.js'
import { distance, expectDrawn, flip, load, mirror, outlines, pullGrip, redo, select, shift, undo, visualCenter } from './outlines.js'
import type { Outline, Point } from './outlines.js'
import type { Page } from '@playwright/test'

// A turn, by the grip or by the angle field, turns what is drawn by as much as the field changes,
// however the file wrote the transforms.

const RECT = '<rect id="t" x="200" y="150" width="100" height="40" fill="#ff0000"/>'
const withTransform = (markup: string, transform: string) => markup.replace('id="t"', `id="t" transform="${transform}"`)

/** The transforms of a shape, with the angle that the field shows for them. */
const LISTS: Record<string, [transform: string, shown: number]> = {
  'translate rotate': ['translate(40 30) rotate(20 250 170)', 20],
  'translate rotate the other way': ['translate(40 30) rotate(-90 250 170)', -90],
  'rotate rotate': ['rotate(20 250 170) rotate(15 200 150)', 20],
  'translate scale rotate': ['translate(-150 30) scale(2 1) rotate(20 250 170)', 0],
  'rotate translate scale translate': ['rotate(20 250 170) translate(200 150) scale(1.5 0.7) translate(-200 -150)', 20],
  'rotate translate': ['rotate(20 290 200) translate(40 30)', 20],
  'translate rotate translate': ['translate(5 -3) rotate(50 290 200) translate(40 30)', 50],
  'a matrix that turns': ['matrix(0.866 0.5 -0.5 0.866 118.5 -102)', 0],
  'a matrix that mirrors': ['matrix(-1 0 0 1 541 0)', 0],
  'a matrix that mirrors, then rotate': ['matrix(-1 0 0 1 541 0) rotate(20 250 170)', 0]
}

const turned = (shape: Outline[], [cx, cy]: Point, degrees: number): Outline[] => {
  const [sin, cos] = [Math.sin(degrees * Math.PI / 180), Math.cos(degrees * Math.PI / 180)]
  return shape.map(({ ordered, points }) => ({
    ordered,
    points: points.map(([x, y]): Point => [cx + (x - cx) * cos - (y - cy) * sin, cy + (x - cx) * sin + (y - cy) * cos])
  }))
}

const read = (page: Page) => page.evaluate(() => ({
  transform: document.getElementById('t')!.getAttribute('transform'),
  shown: window.svgEditor.svgCanvas.getRotationAngle(document.getElementById('t')),
  steps: window.svgEditor.svgCanvas.undoMgr.getUndoStackSize()
}))

/** Presses on the grip that turns the selected shape and pulls it by some pixels. The button stays down. */
async function pullTurnGrip (page: Page, dx: number, dy = 0) {
  const box = (await page.locator('#selectorGrip_rotate').boundingBox())!
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y + dy)
}

/** Turns by a pixel and by some more, lets go, undoes and redoes. `undone` is what undo has to bring back. */
async function expectTurn (page: Page, transform: string, shown: number, say: (label: string) => string, undone = { transform, shown }) {
  const [start, center, before] = [await outlines(page), await visualCenter(page), await read(page)]
  expect(before.shown, say('the angle at the start')).toBeCloseTo(shown, 6)

  await pullTurnGrip(page, 1, 1)
  const first = await read(page)
  const change = first.shown - before.shown
  expect(Math.abs(change), say('the first pixel turns it a little')).toBeGreaterThan(0)
  expect(Math.abs(change), say('the first pixel turns it a little')).toBeLessThan(6)
  expect(distance(await outlines(page), turned(start, center, change)), say('the first pixel')).toBeLessThan(0.5)

  const { x, y } = await page.evaluate(() => {
    const { x, y, width, height } = document.getElementById('selectorGrip_rotate')!.getBoundingClientRect()
    return { x: x + width / 2, y: y + height / 2 }
  })
  await page.mouse.move(x + 20, y + 10, { steps: 3 })
  const last = await read(page)
  const pulled = turned(start, center, last.shown - before.shown)
  expect(distance(await outlines(page), pulled), say('under the mouse')).toBeLessThan(0.5)
  await page.mouse.up()
  expect(distance(await outlines(page), pulled), say('letting go')).toBeLessThan(0.5)
  const after = await read(page)
  expect(after.shown, say('the angle after letting go')).toBeCloseTo(last.shown, 3)
  expect(after.steps, say('one step')).toBe(before.steps + 1)

  await undo(page)
  expect(await read(page), say('undo')).toEqual({ ...before, ...undone })
  await expectDrawn(page, start, say('undo'))
  await redo(page)
  expect(distance(await outlines(page), pulled), say('redo')).toBeLessThan(0.5)
}

test.describe('A turn', () => {
  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
    await page.evaluate(() => { window.svgEditor.setConfig({ gridSnapping: false }) })
  })

  for (const [name, [transform, shown]] of Object.entries(LISTS)) {
    test(`by the grip starts where a shape with ${name} is`, async ({ page }) => {
      await load(page, withTransform(RECT, transform))
      await select(page)
      await expectTurn(page, transform, shown, label => label)
    })

    test(`by the angle field turns a shape with ${name} by what the field changes`, async ({ page }) => {
      await load(page, withTransform(RECT, transform))
      await select(page)
      const [start, center, before] = [await outlines(page), await visualCenter(page), await read(page)]
      await setRotationAngle(page, 30)
      const now = await read(page)
      expect(now.shown).toBe(30)
      expect(now.steps).toBe(before.steps + 1)
      expect(distance(await outlines(page), turned(start, center, 30 - shown)), 'typing').toBeLessThan(0.5)
      await undo(page)
      expect(await read(page), 'undo').toEqual({ ...before, transform })
      await expectDrawn(page, start, 'undo')
      await select(page)
      await setRotationAngle(page, 0)
      expect(distance(await outlines(page), turned(start, center, -shown)), 'back to 0').toBeLessThan(0.5)
    })
  }

  for (const [name, markup] of Object.entries({
    circle: '<circle id="t" cx="150" cy="150" r="30" fill="#ff0000"/>',
    text: '<text id="t" x="120" y="150" font-size="40" fill="#ff0000">Wide</text>',
    path: '<path id="t" d="M120,130 L200,130 L200,170 Z" fill="#ff0000"/>'
  })) {
    test(`keeps the stretch of a ${name} when the grip is let go`, async ({ page }) => {
      for (const [transform, shown] of [
        ['translate(100 50) scale(2 1) translate(-60 -10)', 0],
        ['rotate(20 200 190) translate(100 50) scale(2 1) translate(-60 -10)', 20]
      ] as const) {
        await load(page, withTransform(markup, transform))
        await select(page)
        await expectTurn(page, transform, shown, label => `${transform}: ${label}`)
      }
    })
  }

  for (const [name, markup] of Object.entries({
    'a group': `<g id="t">${RECT.replace('id="t"', 'id="in"')}<circle cx="320" cy="200" r="15"/></g>`,
    'a use': `<defs><g id="art">${RECT.replace('id="t"', 'id="in"')}</g></defs><use id="t" href="#art"/>`
  })) {
    test(`keeps ${name} with translate rotate in its place`, async ({ page }) => {
      const [transform, shown] = LISTS['translate rotate']!
      await load(page, withTransform(markup, transform))
      await select(page)
      await expectTurn(page, transform, shown, label => label)
      await undo(page)
      await select(page)
      const [start, center] = [await outlines(page), await visualCenter(page)]
      await setRotationAngle(page, 30)
      expect(distance(await outlines(page), turned(start, center, 10)), 'typing').toBeLessThan(1)
    })
  }

  test('of a shape inside a turned group starts where the shape is', async ({ page }) => {
    // Going into the group gives its rotation to the shape. Undo of the first turn takes that back too.
    const [inFile, shownInFile] = LISTS['rotate translate']!
    await load(page, `<g id="grp" transform="rotate(30 250 170)">${withTransform(RECT, inFile)}</g>`)
    const middle = async () => {
      const box = (await page.locator('#t').boundingBox())!
      return [box.x + box.width / 2, box.y + box.height / 2] as const
    }
    // The first click makes the top panel grow, which moves the drawing.
    await page.mouse.click(...await middle())
    await page.mouse.dblclick(...await middle())
    await page.mouse.click(...await middle())
    const { transform, shown } = await read(page)
    expect(shown).toBeCloseTo(50, 3)
    expect(transform).toMatch(/^rotate.*translate/)
    await expectTurn(page, transform!, shown, label => label, { transform: inFile, shown: shownInFile })
  })

  // The field, the flip buttons, the resize grips, the arrow keys and ungrouping all ask for the shown angle.
  for (const [name, [transform]] of Object.entries(LISTS)) {
    test(`leaves a shape with ${name} an angle that every tool reads the same way`, async ({ page }) => {
      await load(page, withTransform(RECT, transform) + '<rect id="other" x="450" y="350" width="40" height="40"/>')
      await select(page)
      await setRotationAngle(page, 30)
      const [start, center, before] = [await outlines(page), await visualCenter(page), await read(page)]
      const field = () => page.locator('#angle').evaluate((input) => Number((input as HTMLInputElement).value))
      expect(await field(), 'the field').toBe(30)

      await flip(page, 'h')
      expect((await read(page)).shown, 'flipped').toBeCloseTo(-30, 3)
      expect(await field(), 'the field after a flip').toBeCloseTo(-30, 3)
      await expectDrawn(page, mirror(start, 'h', center), 'flipped')
      await undo(page)
      expect(await read(page), 'undo of the flip').toEqual(before)

      await select(page)
      await page.keyboard.press('ArrowRight')
      const zoom = await page.evaluate(() => window.svgEditor.svgCanvas.getZoom())
      expect((await read(page)).shown, 'moved').toBeCloseTo(30, 3)
      expect(distance(await outlines(page), shift(start, 1 / zoom, 0)), 'moved').toBeLessThan(0.1)
      await undo(page)
      expect(await read(page), 'undo of the move').toEqual(before)

      await select(page)
      await pullGrip(page, 'se', [2, 2])
      expect(distance(await outlines(page), start), 'the first pixels of a resize').toBeLessThan(5)
      await page.mouse.move(700, 500, { steps: 3 })
      const pulled = await outlines(page)
      expect(distance(pulled, start), 'resized').toBeGreaterThan(20)
      await page.mouse.up()
      await expectDrawn(page, pulled, 'letting go of the resize grip')
      await undo(page)
      expect(await read(page), 'undo of the resize').toEqual(before)

      await select(page, ['t', 'other'])
      await page.locator('#tool_group_elements').click()
      await setRotationAngle(page, 10)
      const inGroup = await outlines(page)
      await page.locator('#tool_ungroup').click()
      expect((await read(page)).shown, 'ungrouped').toBeCloseTo(40, 3)
      await expectDrawn(page, inGroup, 'ungrouped')
    })
  }
})
