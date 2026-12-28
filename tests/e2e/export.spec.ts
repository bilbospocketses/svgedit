import { test, expect } from './fixtures.js'
import { clickMenu, dialogBox, settle, startEditor } from './file-helpers.js'
import { openMainMenu, visitAndApproveStorage } from './helpers.js'
import type { Page } from '@playwright/test'

test.describe('Export', () => {
  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
  })

  test('export button visible in menu', async ({ page }) => {
    await openMainMenu(page)
    await expect(page.locator('#tool_export')).toBeVisible()
  })

  test('export dialog opens', async ({ page }) => {
    await openMainMenu(page)
    await page.locator('#tool_export').click()
    // Scope to the export dialog to avoid the storage dialog select (#se-storage-pref) that may also be present.
    await expect(page.locator('#export_box select')).toBeVisible()
  })
})

test.describe('An export that fails', () => {
  async function setPageSize (page: Page, width: string, height: string) {
    await clickMenu(page, 'tool_docprops')
    await page.locator('#canvas_width').fill(width)
    await page.locator('#canvas_height').fill(height)
    await page.locator('#tool_docprops_save').click()
    await expect(page.locator('#svgcontent')).toHaveAttribute('width', width)
  }

  async function exportAs (page: Page, type: string) {
    await clickMenu(page, 'tool_export')
    await page.locator('#export_box select').selectOption(type)
    await page.locator('#export_ok').click()
  }

  for (const type of ['PNG', 'JPEG', 'PDF']) {
    test(`says so once, for a ${type} of a page wider than any picture can be, and a smaller page is exported after it`, async ({ page, baseURL }) => {
      await startEditor(page, 'without file handles', baseURL!)
      const errors: string[] = []
      page.on('pageerror', ({ message }) => { errors.push(message) })
      await setPageSize(page, '70000', '100')
      await exportAs(page, type)
      await expect(dialogBox(page)).toContainText('The drawing could not be exported. The page may be too large.')
      await settle(page)
      await expect(dialogBox(page)).toHaveCount(1)
      await dialogBox(page).getByRole('button', { name: 'Ok' }).click()
      await expect(dialogBox(page)).toHaveCount(0)

      await setPageSize(page, '640', '480')
      const picture = page.waitForEvent('popup')
      await exportAs(page, 'PNG')
      await picture
      await expect(dialogBox(page)).toContainText('to save this image as a PNG file')
      expect(errors).toEqual([])
    })
  }
})
