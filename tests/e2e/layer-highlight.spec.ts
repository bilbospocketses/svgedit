import { test, expect } from './fixtures.js'
import { drawnColor, setSvgSource, visitAndApproveStorage } from './helpers.js'
import { redo, undo } from './outlines.js'
import type { Page } from '@playwright/test'

// While the mouse is on a name in the layer panel, the other layers look faded. The drawing itself, and with
// it the file, an export and the undo steps, knows nothing of that.

const ODD = '層 "] #a'
const layer = (name: string, id: string, x: number, attrs = '') =>
  `<g class="layer" ${attrs}><title>${name}</title><rect id="${id}" x="${x}" y="100" width="80" height="80" fill="#ff0000"/></g>`
const DRAWING = `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg">
  ${layer('Plain', 'plain', 50)}
  ${layer('Weak', 'weak', 200, 'opacity="0.4"')}
  ${layer(ODD.replaceAll('"', '&quot;'), 'odd', 350, 'id="1 .b&quot;]"')}</svg>`

const saved = (page: Page) => page.evaluate(() => window.svgEditor.svgCanvas.getSvgString())
const nameCell = (page: Page, name: string) => page.locator('#layerlist td.layername').getByText(name, { exact: true })
/** Moves the mouse to a place that is neither a name nor the drawing. */
const leave = (page: Page) => page.locator('#layer_new').hover()

/** How strongly each layer is drawn, by the shape in it. */
const strengths = (page: Page) => page.evaluate(() =>
  Object.fromEntries([...window.svgEditor.svgCanvas.getSvgContent().querySelectorAll('.layer')].map(layer =>
    [layer.querySelector('rect')?.id ?? 'empty', Number(getComputedStyle(layer).opacity)])))
const OWN = { plain: 1, weak: 0.4, odd: 1 }

const answerPrompt = async (page: Page, name: string) => {
  const input = page.locator('se-prompt-dialog input')
  await input.fill(name)
  await input.press('Enter')
  await expect(nameCell(page, name)).toHaveCount(1)
}

test.describe('The mouse on a name in the layer panel', () => {
  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
    await page.locator('div#sidepanel_handle').first().click()
    await page.waitForSelector('#layer_new', { state: 'visible' })
    await setSvgSource(page, DRAWING)
    await expect(nameCell(page, ODD)).toHaveCount(1)
    await leave(page)
  })

  test('over all names and away again, the file is the same', async ({ page }) => {
    const before = await saved(page)
    expect(before).toContain('opacity="0.4"')
    for (const name of ['Plain', 'Weak', ODD]) await nameCell(page, name).hover()
    await leave(page)
    expect(await saved(page)).toBe(before)
    expect(await strengths(page)).toEqual(OWN)
  })

  for (const name of ['Plain', 'Weak', ODD]) {
    test(`a file and a picture made while the mouse is on a name are the same: ${name}`, async ({ page }) => {
      const make = async () => ({
        file: await saved(page),
        picture: await page.evaluate(async () =>
          (await window.svgEditor.svgCanvas.rasterExport('PNG', 1, 'x', { avoidEvent: true })).datauri as string)
      })
      const before = await make()
      await nameCell(page, name).hover()
      const during = await make()
      expect(during.file).toBe(before.file)
      expect(during.picture === before.picture, 'the picture').toBe(true)
    })
  }

  // Each builds the list again. The cell under the mouse goes, and with it the event of the mouse leaving it.
  const REBUILDS: Record<string, (page: Page) => Promise<void>> = {
    'a new name': async (page) => {
      await nameCell(page, 'Weak').hover()
      await page.evaluate(() => { void window.svgEditor.layersPanel.layerRename() })
      await answerPrompt(page, 'Other')
    },
    'a new layer': async (page) => {
      await nameCell(page, 'Weak').hover()
      await page.evaluate(() => { void window.svgEditor.layersPanel.newLayer() })
      await answerPrompt(page, 'New')
    },
    Undo: async (page) => {
      await page.evaluate(() => { window.svgEditor.svgCanvas.mergeLayer(); window.svgEditor.layersPanel.populateLayers() })
      await nameCell(page, 'Weak').hover()
      await page.keyboard.press('Control+z')
      await expect(nameCell(page, ODD)).toHaveCount(1)
    }
  }
  for (const [what, rebuild] of Object.entries(REBUILDS)) {
    test(`no layer stays faded when the list is built again: ${what}`, async ({ page }) => {
      await rebuild(page)
      await leave(page)
      expect(await strengths(page)).toMatchObject(OWN)
      const after = await saved(page)
      expect(after.match(/opacity[=:]"?[\d.]+/g)).toEqual(['opacity="0.4'])
    })
  }

  test('no layer stays faded when the name under the mouse goes away', async ({ page }) => {
    await page.evaluate(() => { window.svgEditor.svgCanvas.createLayer('New'); window.svgEditor.layersPanel.populateLayers() })
    // The list grows upward, so the lowest row is the one that goes.
    await nameCell(page, 'Plain').hover()
    await page.keyboard.press('Control+z')
    await expect(nameCell(page, 'New')).toHaveCount(0)
    expect(await strengths(page)).toEqual(OWN)
    await redo(page)
    await undo(page)
    expect(await strengths(page)).toEqual(OWN)
  })

  test('the other layers look faded, and the one with the name does not', async ({ page }) => {
    const [strong, faded] = [[255, 0, 0], [255, 128, 128]]
    const near = async (selector: string, color: number[]) => {
      const drawn = await drawnColor(page, selector)
      expect(Math.max(...drawn.map((value, i) => Math.abs(value - color[i]!))), `${selector} ${String(drawn)}`).toBeLessThan(4)
    }
    await near('#plain', strong)
    await nameCell(page, ODD).hover()
    await near('#plain', faded)
    await near('#odd', strong)
    await nameCell(page, 'Plain').hover()
    await near('#plain', strong)
    await near('#odd', faded)
    await leave(page)
    await near('#plain', strong)
    await near('#odd', strong)
  })

  test('a layer that is weak by itself looks weaker still', async ({ page }) => {
    await nameCell(page, 'Plain').hover()
    expect(await strengths(page)).toEqual({ plain: 1, weak: 0.2, odd: 0.5 })
  })
})
