import { test, expect } from './fixtures.js'
import { setSnapping, undoSize } from './box-helpers.js'
import { setSvgSource, visitAndApproveStorage } from './helpers.js'
import { redo, undo } from './outlines.js'
import type { Point } from './outlines.js'
import type { Page } from '@playwright/test'

// Whoever changes the layers while a group is open leaves that group first. What is drawn next belongs to
// the layer that is current then, and the group is written as if it had never been opened.

const RECT = '<rect id="a" x="200" y="150" width="100" height="40" fill="#ff0000"/>'
const TEXT = '<text id="a" x="200" y="150" font-size="24">Word</text>'
const MOVE = 'translate(60 40)'
/** Two layers. The upper one is current, and holds the group. */
const drawing = (inGroup = RECT, lower = true) => `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg">
  ${lower ? '<g class="layer"><title>Lower</title><rect id="low" x="20" y="20" width="50" height="50" fill="#00aa00"/></g>' : ''}
  <g class="layer"><title>Upper</title><g id="g" transform="${MOVE}">${inGroup}<rect id="b" x="330" y="160" width="60" height="60" fill="#0000ff"/></g>
  <rect id="beside" x="20" y="100" width="50" height="50" fill="#00aaaa"/></g></svg>`

const saved = (page: Page) => page.evaluate(() => window.svgEditor.svgCanvas.getSvgString())
const openGroup = (page: Page) => page.evaluate(() => window.svgEditor.svgCanvas.getCurrentGroup()?.id)

const middleOf = async (page: Page, id: string): Promise<Point> => {
  const { x, y, width, height } = (await page.locator(`#${id}`).boundingBox())!
  return [x + width / 2, y + height / 2]
}

/** Selects the group, then opens it with a double click. */
async function enter (page: Page) {
  await page.mouse.click(...await middleOf(page, 'b'))
  // The panel for the selection has moved the drawing.
  await page.mouse.dblclick(...await middleOf(page, 'b'))
  expect(await openGroup(page)).toBe('g')
}

const toScreen = (page: Page, [x, y]: Point) => page.evaluate(([x, y]): [number, number] => {
  const matrix = document.querySelector<SVGGElement>('#svgcontent g.layer')!.getScreenCTM()!
  const point = new DOMPoint(x, y).matrixTransform(matrix)
  return [Math.round(point.x), Math.round(point.y)]
}, [x, y] as const)

/** Draws a rectangle with the mouse, waits for its undo step, and returns the name of the layer it is in. */
async function drawRect (page: Page) {
  const steps = await undoSize(page)
  await page.evaluate(() => { window.svgEditor.leftPanel.clickRect() })
  const [start, end] = [await toScreen(page, [100, 300]), await toScreen(page, [160, 340])]
  await page.mouse.move(...start)
  await page.mouse.down()
  await page.mouse.move(...end, { steps: 3 })
  await page.mouse.up()
  await expect.poll(() => undoSize(page), { timeout: 120_000, message: 'HUNG: no undo step for the new shape' }).toBeGreaterThan(steps)
  return page.evaluate(() => {
    const { svgCanvas } = window.svgEditor
    const shape = svgCanvas.getSelectedElements()[0]!
    const layer = shape.parentElement!
    return {
      layer: svgCanvas.getSvgContent().contains(shape) && layer.matches('.layer') ? layer.querySelector('title')!.textContent : 'none',
      id: shape.id
    }
  })
}

const currentLayer = (page: Page) => page.evaluate(() => window.svgEditor.svgCanvas.getCurrentDrawing().getCurrentLayerName())

/** What is drawn weaker, and what the mouse does not reach though its layer is the current one. */
const lookOfLayers = (page: Page) => page.evaluate(() => {
  const { svgCanvas } = window.svgEditor
  const inLayer = [...svgCanvas.getSvgContent().querySelectorAll<SVGElement>('.layer, .layer *')]
  const current = svgCanvas.getCurrentDrawing().getCurrentLayer()!
  return {
    weaker: inLayer.filter(element => getComputedStyle(element).opacity !== '1').map(element => element.id || element.tagName),
    dead: [current, ...current.querySelectorAll('*')].filter(element => getComputedStyle(element).pointerEvents === 'none').length
  }
})

async function answerPrompt (page: Page, name: string) {
  const input = page.locator('se-prompt-dialog input')
  await input.fill(name)
  await input.press('Enter')
}

async function pickFromMenu (page: Page, item: string) {
  await page.locator('#layer_moreopts').click()
  await page.locator(`#se-cmenu-layers-more #${item}`).click()
}

const rowOf = (page: Page, name: string) => page.locator('#layerlist tr.layer', { has: page.locator('td.layername', { hasText: name }) })

interface Change {
  run: (page: Page) => Promise<void>
  /** The layer that is current afterwards. */
  current: string
  steps?: number
}

const CHANGES: Record<string, Change> = {
  'deleting the layer': { run: page => page.locator('#layer_delete').click(), current: 'Lower' },
  'duplicating the layer': {
    run: async (page) => {
      await pickFromMenu(page, 'se-dupe')
      await answerPrompt(page, 'Copy')
      await expect(rowOf(page, 'Copy')).toHaveCount(1)
    },
    current: 'Copy'
  },
  'adding a layer': {
    run: async (page) => {
      await page.locator('#layer_new').click()
      await answerPrompt(page, 'New')
      await expect(rowOf(page, 'New')).toHaveCount(1)
    },
    current: 'New'
  },
  'picking another layer': { run: page => rowOf(page, 'Lower').locator('td.layername').click(), current: 'Lower', steps: 0 },
  'merging the layer down': { run: page => pickFromMenu(page, 'se-merge-down'), current: 'Lower' },
  'merging all layers': { run: page => pickFromMenu(page, 'se-merge-all'), current: 'Lower' },
  'hiding the layer': { run: page => rowOf(page, 'Upper').locator('td.layervis').click(), current: 'Upper' },
  'moving the layer down': { run: page => page.locator('#layer_down').click(), current: 'Upper' },
  'renaming the layer': {
    run: async (page) => {
      await page.locator('#layer_rename').click()
      await answerPrompt(page, 'Other')
      await expect(rowOf(page, 'Other')).toHaveCount(1)
    },
    current: 'Other'
  }
}

test.describe('Changing the layers from inside a group', () => {
  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
    await setSnapping(page, false)
    await page.locator('div#sidepanel_handle').first().click()
    await page.waitForSelector('#layer_new', { state: 'visible' })
  })

  /** Opens the drawing, and the group in it. Returns the file as it was, and the undo steps. */
  async function start (page: Page, source = drawing()) {
    await setSvgSource(page, source)
    await page.waitForFunction(() => document.getElementById('g'))
    const before = await saved(page)
    const steps = await undoSize(page)
    await enter(page)
    return { before, steps }
  }

  for (const [name, { run, current, steps: added = 1 }] of Object.entries(CHANGES)) {
    test(`${name} leaves the group, and the next shape is in the drawing`, async ({ page }) => {
      const { before, steps } = await start(page)
      await run(page)
      expect(await undoSize(page), 'undo steps').toBe(steps + added)
      const { layer, id } = await drawRect(page)
      expect(layer, 'the layer of the new shape').toBe(current)
      expect(await currentLayer(page)).toBe(current)
      expect(await openGroup(page)).toBeUndefined()
      expect(await lookOfLayers(page)).toEqual({ weaker: [], dead: 0 })
      const after = await saved(page)
      expect(after).toContain(`id="${id}"`)
      expect(after).not.toMatch(/ opacity="|pointer-events/)
      // The group is as it was, wherever it still is.
      const transforms = [...after.matchAll(/<g [^>]*transform="([^"]*)"/g)].map(([, transform]) => transform)
      expect(new Set(transforms), 'the transform of the group').toEqual(new Set(name === 'deleting the layer' ? [] : [MOVE]))

      await undo(page, 1 + added)
      expect(await undoSize(page)).toBe(steps)
      expect(await saved(page), 'undo').toBe(before)
      await redo(page, 1 + added)
      expect(await saved(page), 'redo').toBe(after)
    })
  }

  for (const [name, change] of Object.entries<(page: Page) => Promise<unknown>>({
    'a layer that is not there': page => page.evaluate(() => window.svgEditor.svgCanvas.setCurrentLayer('Nowhere')),
    'hiding a layer that is not there': page => page.evaluate(() => window.svgEditor.svgCanvas.setLayerVisibility('Nowhere', false)),
    'the name it has': page => page.evaluate(() => window.svgEditor.svgCanvas.renameCurrentLayer('Upper')),
    'the place it has': page => page.evaluate(() => window.svgEditor.svgCanvas.setCurrentLayerPosition(0)),
    'deleting the only one': page => page.evaluate(() => window.svgEditor.svgCanvas.deleteCurrentLayer())
  })) {
    test(`a change of the layers that comes to nothing leaves no step: ${name}`, async ({ page }) => {
      const { before, steps } = await start(page, drawing(RECT, false))
      expect(await change(page)).toBe(false)
      expect(await openGroup(page)).toBeUndefined()
      expect(await undoSize(page), 'undo steps').toBe(steps)
      expect(await saved(page)).toBe(before)
    })
  }

  test('a path that is not finished goes when another layer is picked', async ({ page }) => {
    const { before, steps } = await start(page)
    await page.locator('#tool_path').click()
    for (const point of [[60, 300], [160, 320], [120, 380]] as Point[]) await page.mouse.click(...await toScreen(page, point))
    expect(await page.locator('#g path').count(), 'it was begun in the group').toBe(1)
    await CHANGES['picking another layer']!.run(page)
    expect(await page.locator('#svgcontent path, #path_stretch_line').count()).toBe(0)
    expect(await undoSize(page), 'undo steps').toBe(steps)
    expect((await drawRect(page)).layer).toBe('Lower')
    await undo(page)
    expect(await saved(page)).toBe(before)
  })

  for (const [what, source, layer] of [
    ['its layer is hidden', drawing(), 'Upper'],
    ['another layer is hidden', drawing(), 'Lower'],
    ['another layer is shown again', drawing().replace('class="layer"', 'class="layer" display="none"'), 'Lower']
  ] as const) {
    test(`a path that is not finished stays in the group when ${what}, as a step`, async ({ page }) => {
      const { before, steps } = await start(page, source)
      await page.locator('#tool_path').click()
      for (const point of [[60, 300], [160, 320], [120, 380]] as Point[]) await page.mouse.click(...await toScreen(page, point))
      await rowOf(page, layer).locator('td.layervis').click()
      expect(await page.locator('#g path').count(), 'in the group').toBe(1)
      expect(await undoSize(page), 'undo steps').toBe(steps + 2)
      expect(await openGroup(page)).toBeUndefined()
      const after = await saved(page)
      expect(after.match(/<path /g), 'in the file').toHaveLength(1)
      await undo(page)
      expect((await saved(page)).match(/<path /g), 'the first Undo is that of the layer').toHaveLength(1)
      await undo(page)
      expect(await saved(page), 'undo').toBe(before)
      await redo(page, 2)
      expect(await saved(page), 'redo').toBe(after)
    })
  }

  test('a path that is drawn in no group goes on when another layer is hidden and shown again', async ({ page }) => {
    await setSvgSource(page, drawing())
    await page.waitForFunction(() => document.getElementById('g'))
    const steps = await undoSize(page)
    await page.locator('#tool_path').click()
    const [first, second, third] = [await toScreen(page, [60, 300]), await toScreen(page, [160, 320]), await toScreen(page, [120, 380])]
    await page.mouse.click(...first)
    await page.mouse.click(...second)
    const eye = rowOf(page, 'Lower').locator('td.layervis')
    await eye.click()
    await expect(eye).toHaveClass(/layerinvis/)
    await page.mouse.click(...third)
    await eye.click()
    await expect(eye).not.toHaveClass(/layerinvis/)
    expect(await undoSize(page), 'two steps of the layer').toBe(steps + 2)
    await page.mouse.click(...first)
    await expect.poll(() => undoSize(page), { message: 'HUNG: the path never became a step', timeout: 120_000 }).toBe(steps + 3)
    const d = (await page.locator('#svgcontent path').getAttribute('d'))!
    expect(d.match(/[a-z]/gi)!.join('').toUpperCase(), 'three points, and closed').toMatch(/^MLLL?Z$/)
  })

  test('letters typed into a text stay when the layer is deleted and comes back', async ({ page }) => {
    const { before, steps } = await start(page, drawing(TEXT))
    await page.evaluate(() => {
      const text = document.getElementById('a') as unknown as SVGTextElement
      const { svgCanvas } = window.svgEditor
      svgCanvas.selectOnly([text], true)
      svgCanvas.textActions.start(text)
      svgCanvas.textActions.init()
      document.getElementById('text')!.focus()
    })
    await page.keyboard.press('End')
    await page.keyboard.type('ing')
    expect(await undoSize(page), 'typed').toBe(steps + 1)
    await page.locator('#layer_delete').click()
    expect(await undoSize(page), 'typed, and deleted').toBe(steps + 2)
    expect(await page.evaluate(() => window.svgEditor.svgCanvas.getMode())).toBe('select')
    const { layer } = await drawRect(page)
    expect(layer).toBe('Lower')
    await undo(page, 2)
    expect(await page.locator('#a').textContent(), 'the layer is back').toBe('Wording')
    await undo(page)
    // An opened text keeps the pointer it had while it was edited.
    expect((await saved(page)).replace(/ style="cursor[^"]*"/, ''), 'undo').toBe(before)
  })
})
