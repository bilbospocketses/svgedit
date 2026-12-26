import { test, expect } from './fixtures.js'
import { dragOnCanvas, drawnColor, setSvgSource, visitAndApproveStorage } from './helpers.js'
import type { Page } from '@playwright/test'

// Viewing the source saves the drawing, and saving drops unused defs. Undo has to bring them back.

const SOURCE = `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="base"><stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#0000ff"/></linearGradient>
    <linearGradient id="grad" href="#base"/>
    <filter id="soft"><feGaussianBlur stdDeviation="2"/></filter>
  </defs>
  <g class="layer">
    <title>Layer 1</title>
    <rect id="r" x="100" y="100" width="100" height="100" fill="url(#grad)" stroke="url(#grad)" stroke-width="5" filter="url(#soft)"/>
  </g>
</svg>`

const viewSource = async (page: Page): Promise<void> => {
  await page.locator('#tool_source').click()
  await expect(page.locator('#svg_source_textarea')).toBeVisible()
  await page.locator('#tool_source_cancel').click()
}
const has = (page: Page, id: string) => page.locator(`#svgcontent [id="${id}"]`)

/** Picks a plain color in the real picker. */
const pickSolid = async (page: Page, type: 'fill' | 'stroke'): Promise<void> => {
  await page.locator(`#${type}_color #picker`).click()
  await page.locator('se-gradient-editor .tabs li').first().click()
  await page.locator('se-gradient-editor se-color-picker .buttons button').first().click()
}

test.describe('Undo after a save repaints a shape whose gradient takes its stops from another', () => {
  const RED = [255, 0, 0]
  const GREEN = [0, 170, 0]
  const BLUE = [0, 0, 255]
  /** The colors painted near both ends of the gradient and in its middle. */
  const painted = async (page: Page): Promise<number[][]> =>
    [await drawnColor(page, '#r', 0.1), await drawnColor(page, '#r'), await drawnColor(page, '#r', 0.9)]

  // Inkscape writes xlink:href. Only #S holds stops: a red, a green and a blue band.
  for (const href of ['href', 'xlink:href']) {
    const load = async (page: Page): Promise<void> => {
      await visitAndApproveStorage(page)
      await setSvgSource(page, `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">
  <defs>
    <linearGradient id="S">
      <stop offset="0.3" stop-color="#ff0000"/><stop offset="0.3" stop-color="#00aa00"/>
      <stop offset="0.7" stop-color="#00aa00"/><stop offset="0.7" stop-color="#0000ff"/>
    </linearGradient>
    <linearGradient id="A" ${href}="#S" x1="0" y1="0" x2="1" y2="0"/>
  </defs>
  <g class="layer"><title>Layer 1</title><rect id="r" x="100" y="100" width="100" height="100" fill="url(#A)"/></g>
</svg>`)
      expect(await painted(page)).toEqual([RED, GREEN, BLUE])
      await page.evaluate(() => {
        window.svgEditor.svgCanvas.selectOnly([document.getElementById('r')!], true)
      })
    }
    const expectRepainted = async (page: Page): Promise<void> => {
      await page.locator('#tool_undo').click()
      await expect(page.locator('#r')).toHaveAttribute('fill', 'url(#A)')
      expect(await painted(page)).toEqual([RED, GREEN, BLUE])
      await expect(has(page, 'A')).toHaveCount(1)
      await expect(has(page, 'S').locator('stop')).toHaveCount(4)
    }

    test(`plain color, save, undo, with ${href}`, async ({ page }) => {
      await load(page)
      await pickSolid(page, 'fill')
      expect(await painted(page)).toEqual([RED, RED, RED])
      await viewSource(page)
      for (const id of ['A', 'S']) await expect(has(page, id)).toHaveCount(0)
      await expectRepainted(page)
    })

    test(`delete, save, undo, with ${href}`, async ({ page }) => {
      await load(page)
      await page.evaluate(() => { window.svgEditor.svgCanvas.deleteSelectedElements() })
      await viewSource(page)
      for (const id of ['r', 'A', 'S']) await expect(has(page, id)).toHaveCount(0)
      await expectRepainted(page)
    })
  }
})

test.describe('Undo after a save', () => {
  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
    await setSvgSource(page, SOURCE)
    await page.evaluate(() => {
      window.svgEditor.svgCanvas.selectOnly([document.getElementById('r')!], true)
    })
  })

  test('a gradient fill and stroke changed to plain colors come back, templates included', async ({ page }) => {
    await pickSolid(page, 'fill')
    await pickSolid(page, 'stroke')
    const fill = (await page.locator('#r').getAttribute('fill'))!
    expect(fill).toMatch(/^#/)
    await viewSource(page)
    await expect(has(page, 'grad')).toHaveCount(0)

    await page.locator('#tool_undo').click()
    await expect(page.locator('#r')).toHaveAttribute('stroke', 'url(#grad)')
    await expect(has(page, 'grad')).toHaveCount(1)
    await expect(has(page, 'base')).toHaveCount(1)
    await page.locator('#tool_undo').click()
    await expect(page.locator('#r')).toHaveAttribute('fill', 'url(#grad)')

    await viewSource(page)
    await page.locator('#tool_redo').click()
    await expect(page.locator('#r')).toHaveAttribute('fill', fill)
    await page.locator('#tool_undo').click()
    await viewSource(page)
    await expect(has(page, 'grad')).toHaveCount(1)
  })

  test('redo brings back the gradient it applies', async ({ page }) => {
    await page.locator('#fill_color #picker').click()
    await page.locator('se-gradient-editor .spread-row select').selectOption('reflect')
    await page.locator('se-gradient-editor .buttons input').first().click()
    const id = (await page.locator('#r').getAttribute('fill'))!.slice(5, -1)
    expect(id).not.toBe('grad')
    await page.locator('#tool_undo').click()
    await viewSource(page)
    await expect(has(page, id)).toHaveCount(0)
    await page.locator('#tool_redo').click()
    await expect(page.locator('#r')).toHaveAttribute('fill', `url(#${id})`)
    await expect(has(page, id)).toHaveCount(1)
  })

  test('a removed filter comes back', async ({ page }) => {
    await page.evaluate(() => {
      const { svgCanvas } = window.svgEditor
      svgCanvas.changeSelectedAttribute('filter', '', [document.getElementById('r')!])
    })
    await viewSource(page)
    await expect(has(page, 'soft')).toHaveCount(0)
    await page.locator('#tool_undo').click()
    await expect(page.locator('#r')).toHaveAttribute('filter', 'url(#soft)')
    await expect(has(page, 'soft')).toHaveCount(1)
  })
})

test('a cut shape is pasted with its gradient after a save and some drawing', async ({ page }) => {
  await visitAndApproveStorage(page)
  // The ids the editor itself gives, as in a drawing it saved.
  await setSvgSource(page, `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg">
  <defs><linearGradient id="svg_1"><stop offset="0" stop-color="#00aa00"/></linearGradient></defs>
  <g class="layer"><title>Layer 1</title><rect id="svg_2" x="300" y="300" width="100" height="100" fill="url(#svg_1)"/></g>
</svg>`)
  const cut = (await page.locator('#svg_2').boundingBox())!
  await page.evaluate(() => {
    const { svgCanvas } = window.svgEditor
    svgCanvas.selectOnly([document.getElementById('svg_2')!], true)
    svgCanvas.cutSelectedElements()
  })
  await viewSource(page)
  await expect(page.locator('#svgcontent linearGradient')).toHaveCount(0)
  await page.locator('#tools_rect').click()
  const root = (await page.locator('#svgroot').boundingBox())!
  const [x, y] = [cut.x - root.x, cut.y - root.y]
  await dragOnCanvas(page, { x: x + 20, y: y + 20 }, { x: x + 80, y: y + 80 })
  await expect.poll(() => page.evaluate(() => window.svgEditor.svgCanvas.undoMgr.getNextUndoCommandText()),
    { message: 'HUNG: the drawn shape never got an undo step', timeout: 120_000 }).toBe('Create rect')
  await page.evaluate(() => {
    const { svgCanvas } = window.svgEditor
    svgCanvas.pasteElements('in_place')
    svgCanvas.getSelectedElements()[0]!.classList.add('pasted')
    svgCanvas.clearSelection()
  })
  await expect(page.locator('#svgcontent linearGradient')).toHaveCount(1)
  expect(await drawnColor(page, '.pasted')).toEqual([0, 170, 0])
})
