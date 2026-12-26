import { test, expect } from './fixtures.js'
import { undoSize } from './box-helpers.js'
import { visitAndApproveStorage } from './helpers.js'
import { load, redo, select, undo } from './outlines.js'
import type { Page } from '@playwright/test'

const DASHED = '<rect id="t" x="200" y="150" width="100" height="40" fill="#ff0000" stroke="#000000" stroke-width="4" stroke-dasharray="5,5" stroke-linecap="round" opacity="0.5"/>'
const SOLID = '<rect id="other" x="350" y="150" width="100" height="40" fill="#0000ff" stroke="#00aa00" stroke-width="2"/>'

const STYLE = ['fill', 'fill-opacity', 'stroke', 'stroke-opacity', 'stroke-width', 'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'opacity']
const styleOf = (page: Page, id: string) => page.locator(`#${id}`).evaluate((element, names) =>
  Object.fromEntries(names.map(name => [name, element.getAttribute(name)])), STYLE)

test.describe('Undo of the eyedropper', () => {
  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
    await page.waitForSelector('#tool_eyedropper', { state: 'visible' })
  })

  for (const [name, from, to] of [
    ['that took dashes away', 'other', 't'],
    ['that gave dashes', 't', 'other']
  ] as const) {
    test(`brings back the whole look of a shape ${name}`, async ({ page }) => {
      await load(page, DASHED + SOLID)
      await select(page, [from])
      const before = await styleOf(page, to)
      const steps = await undoSize(page)
      await page.locator('#tool_eyedropper').click()
      await page.locator(`#${to}`).click()
      const after = await styleOf(page, to)
      expect(after['stroke-dasharray']).toBe(from === 't' ? '5,5' : null)
      expect(after.fill).not.toBe(before.fill)
      expect(await undoSize(page)).toBe(steps + 1)
      for (const cycle of [1, 2]) {
        await undo(page)
        expect(await styleOf(page, to), `undo ${cycle}`).toEqual(before)
        await redo(page)
        expect(await styleOf(page, to), `redo ${cycle}`).toEqual(after)
      }
    })
  }
})
