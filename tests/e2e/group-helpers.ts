import { expect } from './fixtures.js'
import { undoSize } from './box-helpers.js'
import type { Page } from '@playwright/test'

export const middleOf = async (page: Page, selector: string) => {
  const { x, y, width, height } = (await page.locator(selector).boundingBox())!
  return [x + width / 2, y + height / 2] as const
}

/** Clicks at a point of the drawing, which is shown at its own size. */
export async function clickAt (page: Page, x: number, y: number) {
  const [left, top] = await page.evaluate(() => {
    const root = document.getElementById('svgroot')!.getBoundingClientRect()
    const content = document.getElementById('svgcontent')!
    return [root.x + Number(content.getAttribute('x')), root.y + Number(content.getAttribute('y'))] as const
  })
  await page.mouse.click(left + x, top + y)
}

/** Selects the group or the link that this shape is in, then opens it with a double click. */
export async function enterGroup (page: Page, id: string) {
  await page.mouse.click(...await middleOf(page, `#${id}`))
  // The panel for the selection has moved the drawing.
  await page.mouse.dblclick(...await middleOf(page, `#${id}`))
  expect(await place(page), 'inside the group').toMatchObject({ isInGroup: true, panel: true })
}

/** Whether the person is inside a group, and whether that group is in the drawing. */
export const place = (page: Page) => page.evaluate(() => {
  const { svgCanvas } = window.svgEditor
  const group = svgCanvas.getCurrentGroup()
  return {
    isInGroup: Boolean(group),
    isDrawn: !group || svgCanvas.getSvgContent().contains(group),
    panel: document.getElementById('cur_context_panel')!.style.display === 'block'
  }
})

/** Draws a rectangle, and waits until the editor is done with it. */
export async function drawRect (page: Page) {
  const steps = await undoSize(page)
  await page.evaluate(() => { window.svgEditor.leftPanel.clickRect() })
  const { x, y } = (await page.locator('#workarea').boundingBox())!
  await page.mouse.move(x + 500, y + 300)
  await page.mouse.down()
  await page.mouse.move(x + 560, y + 360, { steps: 3 })
  await page.mouse.up()
  // The new shape fades in and then gets its undo step.
  await expect.poll(() => undoSize(page), { message: 'HUNG: the new shape has no undo step', timeout: 120_000 }).toBe(steps + 1)
}

/** Leaves a field in this way. When the panel hides the field, waits for its last events, which come later. */
export async function leaveField (page: Page, field: string, leave: () => Promise<void>) {
  const input = page.locator(`#${field}`)
  await input.evaluate((element) => {
    const w = window as unknown as { left: Promise<void> }
    w.left = new Promise((resolve) => { element.addEventListener('focusout', () => { resolve() }, { once: true }) })
  })
  await leave()
  await input.evaluate(async (element) => {
    if (!element.checkVisibility()) await (window as unknown as { left: Promise<void> }).left
  })
}
