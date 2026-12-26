import { test, expect } from './fixtures.js'
import type { Page } from '@playwright/test'
import { undoSize } from './box-helpers.js'
import { setSvgSource, visitAndApproveStorage } from './helpers.js'
import { redo, undo } from './outlines.js'

const layerNames = async (page: Page) => {
  const texts = await page.locator('#layerlist tbody tr.layer td.layername').allTextContents()
  return texts.map((t: string) => t.trim())
}

const toggleVisibilityFor = async (page: Page, name: string) => {
  const row = page.locator('#layerlist tbody tr.layer', {
    has: page.locator('td.layername', { hasText: name })
  })
  await row.locator('td.layervis').click()
}

test.describe('Layers panel', () => {
  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
    const panelHandle = page.locator('div#sidepanel_handle').first()
    await panelHandle.waitFor({ state: 'visible' })
    await panelHandle.click()
    await page.waitForSelector('#layer_new', { state: 'visible' })
  })

  test('creates, renames, toggles and deletes layers', async ({ page }) => {
    const initialNames = await layerNames(page)
    expect(initialNames.length).toBeGreaterThan(0)

    await page.click('#layer_new')
    await page.waitForFunction(
      () => document.querySelector('se-prompt-dialog')?.shadowRoot?.querySelector('dialog')?.open === true
    )
    await page.locator('se-prompt-dialog input').fill('Layer 2')
    await page.locator('se-prompt-dialog input').press('Enter')
    await expect.poll(() => layerNames(page)).toContain('Layer 2')

    await page.locator('#layerlist td.layername', { hasText: 'Layer 2' }).click()
    await page.click('#layer_rename')
    await page.waitForFunction(
      () => document.querySelector('se-prompt-dialog')?.shadowRoot?.querySelector('dialog')?.open === true
    )
    await page.locator('se-prompt-dialog input').fill('Renamed Layer')
    await page.locator('se-prompt-dialog input').press('Enter')
    await expect.poll(() => layerNames(page)).toContain('Renamed Layer')

    await toggleVisibilityFor(page, 'Renamed Layer')
    const renamedRow = page.locator('#layerlist tbody tr.layer', {
      has: page.locator('td.layername', { hasText: 'Renamed Layer' })
    })
    await expect(renamedRow.locator('td.layervis')).toHaveClass(/layerinvis/)

    const panelHandle = page.locator('div#sidepanel_handle').first()
    await panelHandle.click()
    await panelHandle.click()

    await page.locator('#layerlist td.layername', { hasText: 'Renamed Layer' }).click()
    await page.click('#layer_delete')
    await expect.poll(() => layerNames(page)).not.toContain('Renamed Layer')
  })

  test('cancelling the new-layer prompt creates no layer', async ({ page }) => {
    const before = await layerNames(page)
    await page.click('#layer_new')
    await page.waitForFunction(
      () => document.querySelector('se-prompt-dialog')?.shadowRoot?.querySelector('dialog')?.open === true
    )
    await page.locator('se-prompt-dialog input').press('Escape')
    await expect.poll(() => layerNames(page)).toEqual(before)
  })

  // C3 (audit #29 / #140): the layer rows are operable cells (role=button + tabindex)
  // with screen-reader labels and keyboard activation. jsdom has no real focus/a11y
  // model, so these run in the browser.
  test('C3 layer rows expose button roles and screen-reader labels', async ({ page }) => {
    const visCell = page.locator('#layerlist tbody tr.layer td.layervis').first()
    const nameCell = page.locator('#layerlist tbody tr.layer td.layername').first()
    await expect(visCell).toHaveAttribute('role', 'button')
    await expect(visCell).toHaveAttribute('tabindex', '0')
    await expect(visCell).toHaveAttribute('aria-label', /^Toggle visibility of layer /)
    await expect(visCell).toHaveAttribute('aria-pressed', /^(true|false)$/)
    await expect(nameCell).toHaveAttribute('role', 'button')
    await expect(nameCell).toHaveAttribute('tabindex', '0')
    await expect(nameCell).toHaveAttribute('aria-label', /^Select layer /)
  })

  test('C3 the visibility cell toggles with the keyboard (Enter)', async ({ page }) => {
    const visCell = page.locator('#layerlist tbody tr.layer td.layervis').first()
    await expect(visCell).toHaveAttribute('aria-pressed', 'true')
    await visCell.focus()
    await visCell.press('Enter')
    await expect(visCell).toHaveClass(/layerinvis/)
    await expect(visCell).toHaveAttribute('aria-pressed', 'false')
  })

  // The mouse reaches the shapes of the current layer, and of no other.
  test.describe('Clicks after merging layers', () => {
    const NAMES = ['Low', 'Middle', 'High']
    const DRAWING = `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg">${NAMES.map((name, i) =>
      `<g class="layer"><title>${name}</title><rect id="${name}" x="${50 + 150 * i}" y="100" width="80" height="80" fill="#00aa00"/></g>`).join('')}</svg>`

    /** Clicks on each shape, and on the empty canvas before it. Returns the shapes that a click selected. */
    const reached = async (page: Page) => {
      const names: string[] = []
      for (const name of NAMES) {
        const empty = (await page.locator('#svgcontent').boundingBox())!
        await page.mouse.click(empty.x + empty.width - 40, empty.y + empty.height - 40)
        const box = (await page.locator(`#${name}`).boundingBox())!
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
        const selected = await page.evaluate(() => window.svgEditor.svgCanvas.getSelectedElements().map(element => element?.id))
        if (selected.includes(name)) names.push(name)
      }
      return names
    }
    const saved = (page: Page) => page.evaluate(() => window.svgEditor.svgCanvas.getSvgString())
    const merge = async (page: Page, item: string) => {
      await page.locator('#layer_moreopts').click()
      await page.locator(`#se-cmenu-layers-more #${item}`).click()
    }

    for (const [title, start, item, merged, undone] of [
      ['the top layer down', 'High', 'se-merge-down', ['Middle', 'High'], ['Middle']],
      ['the middle layer down', 'Middle', 'se-merge-down', ['Low', 'Middle'], ['Low']],
      ['all layers', 'High', 'se-merge-all', NAMES, ['Low']],
      ['all layers from the middle one', 'Middle', 'se-merge-all', NAMES, ['Low']]
    ] as const) {
      test(title, async ({ page }) => {
        await setSvgSource(page, DRAWING)
        await expect.poll(() => layerNames(page), { message: 'HUNG: the drawing is not open', timeout: 120_000 }).toEqual([...NAMES].reverse())
        await page.locator('#layerlist td.layername', { hasText: start }).click()
        expect(await reached(page), 'before').toEqual([start])
        const before = await saved(page)

        await merge(page, item)
        expect(await reached(page), 'merged').toEqual(merged)
        const after = await saved(page)
        expect(after).not.toContain('pointer-events')
        await undo(page)
        expect(await saved(page)).toBe(before)
        expect(await reached(page), 'undo').toEqual(undone)
        await redo(page)
        expect(await saved(page)).toBe(after)
        expect(await reached(page), 'redo').toEqual(merged)
      })
    }

    // What stands before the lowest layer is no layer: here a title of the document and a gradient in use.
    for (const [title, names] of [['of two', ['Low', 'High']], ['that is the only one', ['Low']]] as const) {
      test(`the lowest layer ${title} is not merged down`, async ({ page }) => {
        const layers = names.map((name, i) =>
          `<g class="layer"><title>${name}</title><rect id="${name}" x="${50 + 150 * i}" y="100" width="80" height="80" fill="url(#gr)"/></g>`)
        await setSvgSource(page, `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg"><title>My drawing</title>
          <defs><linearGradient id="gr"><stop offset="0" stop-color="#00aa00"/></linearGradient></defs>${layers.join('')}</svg>`)
        await expect.poll(() => layerNames(page), { message: 'HUNG: the drawing is not open', timeout: 120_000 }).toEqual([...names].reverse())
        await page.locator('#layerlist td.layername', { hasText: 'Low' }).click()
        const [before, steps] = [await saved(page), await undoSize(page)]
        const errors: string[] = []
        page.on('pageerror', ({ message }) => { errors.push(message) })
        await merge(page, 'se-merge-down')
        expect(await saved(page)).toBe(before)
        expect(await undoSize(page), 'undo steps').toBe(steps)
        expect(errors).toEqual([])
        expect(await layerNames(page)).toEqual([...names].reverse())
        const box = (await page.locator('#Low').boundingBox())!
        await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
        expect(await page.evaluate(() => window.svgEditor.svgCanvas.getSelectedElements().map(element => element?.id))).toEqual(['Low'])
      })
    }
  })
})
