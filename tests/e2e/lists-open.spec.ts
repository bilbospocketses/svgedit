import { test, expect } from './fixtures.js'
import { boxOf, reach, setSnapping, undoSize } from './box-helpers.js'
import { clickOn, openDrawing, savedShapes } from './draw-helpers.js'
import { visitAndApproveStorage, waitForExtensions } from './helpers.js'
import { redo, undo } from './outlines.js'
import type { Page } from '@playwright/test'

// A list shows the icon of what is chosen in it, and that icon is what one presses to open it. So it needs
// one before anything was chosen too.

const DRAWING = `<rect id="t" x="200" y="100" width="100" height="60" fill="#ccffcc"/><text id="words" x="200" y="300" font-size="40">Words</text>
  <line id="line" x1="400" y1="100" x2="500" y2="160" stroke="#000000" stroke-width="10"/>`

const face = (page: Page, list: string) => page.locator(`#${list}`).locator('#selected-value')

/** The list can be hit with the mouse, and something is drawn there. */
async function expectToPress (page: Page, list: string) {
  const box = (await face(page, list).boundingBox())!
  expect(box.width, `${list}: width`).toBeGreaterThan(15)
  expect(box.height, `${list}: height`).toBeGreaterThan(15)
  await expect(face(page, list).locator('.se-icon'), `${list}: icon`).toHaveCount(1)
  return box
}

/** Presses the middle of the list with the mouse, and then one of its entries. */
async function choose (page: Page, list: string, entry: string) {
  const { x, y, width, height } = await expectToPress(page, list)
  await page.mouse.click(x + width / 2, y + height / 2)
  await expect(face(page, list)).toHaveAttribute('aria-expanded', 'true')
  const box = (await page.locator(`#${entry}`).boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  await expect(face(page, list)).toHaveAttribute('aria-expanded', 'false')
}

const lists = (page: Page) => page.evaluate(() => [...document.querySelectorAll('se-list')].map(({ id }) => id).sort())
const visibleLists = (page: Page) => page.evaluate(() =>
  [...document.querySelectorAll('se-list')].filter(list => list.checkVisibility()).map(({ id }) => id))

test.describe('A list', () => {
  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
    await waitForExtensions(page)
    await expect(page.locator('#mid_marker_list_opts')).toBeAttached()
    await setSnapping(page, false)
    await openDrawing(page, DRAWING)
  })

  const SIDES = { l: ['left', 0], r: ['right', 640], t: ['top', 0], b: ['bottom', 480] } as const
  test('opens with the mouse right after a shape is selected, and aligns it to the page', async ({ page }) => {
    await clickOn(page, [250, 130])
    for (const [entry, [side, value]] of Object.entries({ tool_posright: SIDES.r, tool_postop: SIDES.t, tool_posleft: SIDES.l, tool_posbottom: SIDES.b })) {
      const [before, steps] = [await savedShapes(page), await undoSize(page)]
      await choose(page, 'tool_position', entry)
      expect(reach(await boxOf(page))[side], entry).toBeCloseTo(value, 1)
      expect(await undoSize(page), `${entry}: undo steps`).toBe(steps + 1)
      const after = await savedShapes(page)
      await undo(page)
      expect(await savedShapes(page), `${entry}: undo`).toEqual(before)
      await redo(page)
      expect(await savedShapes(page), `${entry}: redo`).toEqual(after)
      await clickOn(page, [30, 460])
      await page.evaluate(() => { window.svgEditor.svgCanvas.selectOnly([document.getElementById('t')!], true) })
    }
  })

  test('opens with the keyboard as before, and the first entry is the first one there', async ({ page }) => {
    await clickOn(page, [250, 130])
    await face(page, 'tool_position').focus()
    await page.keyboard.press('ArrowDown')
    await expect(page.locator('#tool_posleft')).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
    expect(reach(await boxOf(page)).right).toBeCloseTo(640, 1)
    expect(await undoSize(page)).toBe(1)
  })

  test('for the anchor opens for a text that names none, and shows where such a text starts', async ({ page }) => {
    await page.mouse.click(...await page.locator('#words').boundingBox().then(box => [box!.x + box!.width / 2, box!.y + box!.height / 2] as const))
    await expectToPress(page, 'tool_text_anchor')
    await expect(face(page, 'tool_text_anchor').locator('.se-icon')).toHaveAttribute('style', /anchor_start/)
    expect(await undoSize(page)).toBe(0)
    await choose(page, 'tool_text_anchor', 'tool_text_anchor_end')
    await expect(page.locator('#words')).toHaveAttribute('text-anchor', 'end')
    expect(await undoSize(page)).toBe(1)
  })

  test('has something to press on wherever one is shown', async ({ page }) => {
    const seen = new Set<string>()
    const visit = async (label: string) => {
      for (const list of await visibleLists(page)) {
        seen.add(list)
        await test.step(`${label}: ${list}`, async () => { await expectToPress(page, list) })
      }
    }
    await visit('nothing selected')
    for (const id of ['t', 'words', 'line']) {
      const box = (await page.locator(`#${id}`).boundingBox())!
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
      await visit(id)
    }
    expect([...seen].sort(), 'every list was looked at').toEqual(await lists(page))
  })
})
