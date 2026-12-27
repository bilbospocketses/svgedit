import { test, expect } from './fixtures.js'
import { openDrawing, savedShapes } from './draw-helpers.js'
import { dragOnCanvas, setSvgSource, visitAndApproveStorage } from './helpers.js'
import { redo, undo } from './outlines.js'
import type { Page } from '@playwright/test'

// The undo handler picks its refresh by command type. These run against the built
// editor, where a bundler may rename classes, so the type must not come from one.
test.describe('Undo refreshes editor state', () => {
  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
  })

  test('undoing and redoing a canvas resize restores the stored canvas size', async ({ page }) => {
    const sizes = await page.evaluate(() => {
      const { svgCanvas } = window.svgEditor
      const size = () => [svgCanvas.contentW, svgCanvas.contentH]
      const before = size()
      svgCanvas.setResolution(before[0]! + 160, before[1]! + 120)
      const resized = size()
      svgCanvas.undoMgr.undo()
      const undone = size()
      svgCanvas.undoMgr.redo()
      return { before, resized, undone, redone: size() }
    })
    expect(sizes.resized).not.toEqual(sizes.before)
    expect(sizes.undone).toEqual(sizes.before)
    expect(sizes.redone).toEqual(sizes.resized)
  })

  /** The shapes of the saved file, the size of the page, and what the editor knows of undo steps and changes. */
  const drawingNow = async (page: Page) => ({
    shapes: await savedShapes(page),
    size: await page.evaluate(() => [window.svgEditor.svgCanvas.contentW, window.svgEditor.svgCanvas.contentH])
  })
  const stepsAndChanged = (page: Page) => page.evaluate(() =>
    [window.svgEditor.svgCanvas.undoMgr.getUndoStackSize(), window.svgEditor.showSaveWarning])
  /** Fits the page to its content, and tells how many steps that made and whether the drawing counts as changed. */
  async function fit (page: Page) {
    const [steps] = await stepsAndChanged(page)
    await page.evaluate(() => { window.svgEditor.markSaved() })
    expect(await page.evaluate(() => window.svgEditor.svgCanvas.setResolution('fit', 0))).toBe(true)
    const [now, isChanged] = await stepsAndChanged(page)
    return [Number(now) - Number(steps), isChanged]
  }

  for (const [name, x, y, width, height] of [
    ['as large as its content', 100, 100, 640, 480],
    ['as large as its content, which is only too far down', 0, 60, 640, 480],
    ['of another size than its content', 100, 100, 300, 200],
    ['of another size than its content, which lies at its corner', 0, 0, 300, 200]
  ] as const) {
    test(`fitting a page ${name} is one step, and a second time it is none`, async ({ page }) => {
      await openDrawing(page, `<rect id="a" x="${x}" y="${y}" width="${width}" height="${height}" fill="#ccffcc"/>`)
      const before = await drawingNow(page)
      expect(await fit(page), 'steps, changed').toEqual([1, true])
      const after = await drawingNow(page)
      expect(after.size).toEqual([width, height])
      expect(after.shapes[0]!.text).toMatch(/ x="0" y="0"/)
      for (const round of ['', ' again']) {
        await undo(page)
        expect(await drawingNow(page), `undo${round}`).toEqual(before)
        await redo(page)
        expect(await drawingNow(page), `redo${round}`).toEqual(after)
      }
      expect(await fit(page), 'a second time: steps, changed').toEqual([0, false])
      expect(await drawingNow(page), 'a second time').toEqual(after)
    })
  }

  // A move by nothing would write these transforms into the shapes.
  for (const [name, body] of [
    ['a shape with a move', '<rect id="a" x="-10" y="-20" width="640" height="480" transform="translate(10 20)"/>'],
    ['a group with two moves', '<g id="a" transform="translate(10 20) translate(-10 -20)"><rect width="640" height="480"/></g>']
  ] as const) {
    test(`fitting a page to ${name} that lies right already changes nothing`, async ({ page }) => {
      await openDrawing(page, body)
      const before = await drawingNow(page)
      expect(await fit(page), 'steps, changed').toEqual([0, false])
      expect(await drawingNow(page)).toEqual(before)
    })
  }

  test('undoing a new layer drops it from the layer list', async ({ page }) => {
    const counts = await page.evaluate(() => {
      const { svgCanvas } = window.svgEditor
      const count = () => svgCanvas.getCurrentDrawing().getNumLayers()
      const before = count()
      svgCanvas.createLayer('Second')
      const added = count()
      svgCanvas.undoMgr.undo()
      return { before, added, undone: count() }
    })
    expect(counts.added).toBe(counts.before + 1)
    expect(counts.undone).toBe(counts.before)
  })

  test('undoing a layer rename keeps drawing in that layer, not in a hidden top one', async ({ page }) => {
    await setSvgSource(page, `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg">
      <g class="layer"><title>Bottom</title></g>
      <g class="layer" display="none"><title>Top</title></g></svg>`)
    await page.locator('div#sidepanel_handle').first().click()
    await page.locator('#layerlist td.layername', { hasText: 'Bottom' }).click()
    await page.locator('#layer_rename').click()
    const prompt = page.locator('se-prompt-dialog input')
    await prompt.fill('Renamed')
    await prompt.press('Enter')
    const current = page.locator('#layerlist tr.layersel td.layername')
    await expect(current).toHaveText('Renamed')

    await page.locator('#tool_undo').click()
    await expect(current).toHaveText('Bottom')
    await page.locator('#tool_redo').click()
    await expect(current).toHaveText('Renamed')
    await page.locator('#tool_undo').click()

    await page.locator('#tools_rect').click()
    // The canvas is larger than the window; its middle is in view.
    await dragOnCanvas(page, { x: 900, y: 700 }, { x: 1000, y: 760 })
    const layerOfShape = await page.evaluate(() =>
      window.svgEditor.svgCanvas.getSvgContent().querySelector('g.layer > rect')?.parentElement?.querySelector('title')?.textContent)
    expect(layerOfShape).toBe('Bottom')
  })
})

// Moving a text also rewrites the x, y and font-size of its tspans.
test.describe('Undo restores a moved text exactly', () => {
  const TEXTS: Record<string, string> = {
    'an inline tspan': '<text id="t" x="100" y="200">Hello <tspan fill="red">world</tspan></text>',
    'positioned tspans': `<text id="t" x="100" y="200" font-size="24"><title>Tip</title><tspan x="100" y="200">one</tspan><tspan
      x="100" y="230" font-size="12">two</tspan><tspan x="100" dy="1.2em">three</tspan><tspan y="290">four</tspan></text>`,
    'a rotation': `<text id="t" x="100" y="200" font-size="24" transform="rotate(30 100 200)">one<tspan
      x="100" y="230">two</tspan></text>`
  }

  /** Every attribute the saved drawing holds inside its layer, whatever their order. */
  const saved = (page: Page) => page.evaluate(() => {
    const drawing = new DOMParser().parseFromString(window.svgEditor.svgCanvas.getSvgString(), 'image/svg+xml')
    return [...drawing.querySelectorAll('g.layer *')].map(elem => ({
      tag: elem.tagName,
      ...Object.fromEntries([...elem.attributes].map(({ name, value }) => [name, value]))
    }))
  })

  async function load (page: Page, body: string) {
    await setSvgSource(page, `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg">
      <g class="layer"><title>Layer 1</title>${body}</g></svg>`)
    await page.waitForFunction(() => document.getElementById('t'))
  }

  const select = (page: Page, ids: string[]) => page.evaluate((ids) => {
    window.svgEditor.svgCanvas.selectOnly(ids.map(id => document.getElementById(id)!), true)
  }, ids)

  /** Undoes and redoes the last change three times, and checks the saved drawing after each step. */
  async function expectExactHistory (page: Page, before: unknown, after: unknown) {
    expect(after).not.toEqual(before)
    for (let cycle = 1; cycle <= 3; cycle++) {
      await page.locator('#tool_undo').click()
      expect(await saved(page), `undo ${cycle}`).toEqual(before)
      await page.locator('#tool_redo').click()
      expect(await saved(page), `redo ${cycle}`).toEqual(after)
    }
  }

  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
  })

  for (const [name, markup] of Object.entries(TEXTS)) {
    test(`an arrow key moves a text with ${name}`, async ({ page }) => {
      await load(page, markup)
      const before = await saved(page)
      await select(page, ['t'])
      await page.keyboard.press('ArrowRight')
      await expectExactHistory(page, before, await saved(page))
    })
  }

  test('an align button moves a text to the top of a rotated shape', async ({ page }) => {
    await load(page, `${TEXTS['positioned tspans']}
      <rect id="r" x="300" y="100" width="80" height="60" fill="#ff0000" transform="rotate(30 340 130)"/>`)
    const before = await saved(page)
    await select(page, ['t', 'r'])
    await page.locator('#tool_align_top').click()
    await expectExactHistory(page, before, await saved(page))
  })
})
