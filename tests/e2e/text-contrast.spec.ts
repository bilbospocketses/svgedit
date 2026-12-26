import { test, expect } from './fixtures.js'
import { openMainMenu, visitAndApproveStorage } from './helpers.js'
import { shownTexts } from './contrast.js'
import type { Page } from '@playwright/test'

/** What WCAG asks of normal text at level AA. */
const READABLE = 4.5

async function expectReadable (page: Page, css: string, say: string, atLeast: number) {
  const texts = await shownTexts(page.locator(css))
  expect(texts.length, `${say}: texts found`).toBeGreaterThanOrEqual(atLeast)
  expect(texts.filter(({ contrast }) => contrast < READABLE), say).toEqual([])
}

for (const theme of ['light', 'dark']) {
  test.describe(`Text in the ${theme} theme stands out from what is behind it`, () => {
    test.beforeEach(async ({ page }) => {
      await visitAndApproveStorage(page)
      await page.evaluate((theme) => { document.documentElement.setAttribute('data-theme', theme) }, theme)
    })

    test('the main menu and its entries', async ({ page }) => {
      const button = page.locator('#main_button button').first()
      await expectReadable(page, '#main_button', 'closed', 1)
      await button.hover()
      await expectReadable(page, '#main_button', 'button under the mouse', 1)
      await openMainMenu(page)
      await expect(button).toBeFocused()
      await expectReadable(page, '#main_button', 'open, button focused', 8)
      const entry = page.locator('#tool_docprops')
      await entry.hover()
      await expectReadable(page, '#main_button', 'entry under the mouse', 8)
      await page.keyboard.press('Tab')
      await expect(page.locator('#main_button se-menu-item').first()).toBeFocused()
      await expectReadable(page, '#main_button', 'entry focused', 8)
      const plain = await entry.evaluate(element => getComputedStyle(element).backgroundColor)
      await entry.evaluate((element) => { element.setAttribute('current', '') })
      expect(await entry.evaluate(element => getComputedStyle(element).backgroundColor)).not.toBe(plain)
      await expectReadable(page, '#main_button', 'current entry', 8)
    })

    test('the zoom list', async ({ page }) => {
      await page.locator('#zoom #down').click()
      await expectReadable(page, '#zoom', 'open', 10)
      const entry = page.locator('#zoom se-text').nth(2)
      const plain = await entry.evaluate(element => getComputedStyle(element).backgroundColor)
      await entry.hover()
      expect(await entry.evaluate(element => getComputedStyle(element).backgroundColor)).not.toBe(plain)
      await expectReadable(page, '#zoom', 'entry under the mouse', 10)
    })

    for (const [name, open, css, atLeast] of [
      ['export', '#tool_export', '#se-export-dialog', 4],
      ['image properties', '#tool_docprops', '#se-img-prop', 10]
    ] as const) {
      test(`the ${name} dialog`, async ({ page }) => {
        await openMainMenu(page)
        await page.locator(open).click()
        await expect(page.locator(`${css} dialog`)).toBeVisible()
        await expectReadable(page, css, name, atLeast)
      })
    }

    test('the source dialog', async ({ page }) => {
      await page.locator('#tool_source').click()
      await expect(page.locator('#svg_source_textarea')).toBeVisible()
      await expectReadable(page, 'se-svg-source-editor-dialog', 'source', 3)
    })

    test('the handle and the heading of the side panel', async ({ page }) => {
      await expectReadable(page, 'se-text#sidepanel_handle', 'handle, closed', 1)
      await page.locator('se-text#sidepanel_handle').click()
      await expect(page.locator('se-text#layersLabel')).toBeVisible()
      await expectReadable(page, 'se-text#sidepanel_handle', 'handle, open', 1)
      await expectReadable(page, 'se-text#layersLabel', 'heading', 1)
    })
  })
}
