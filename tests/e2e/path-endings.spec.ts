import { test, expect } from './fixtures.js'
import { setSnapping } from './box-helpers.js'
import { clickOn, openDrawing, type Place } from './draw-helpers.js'
import { clickMenu, drawing, importCircle, saveFile, startEditor } from './file-helpers.js'
import type { Page } from '@playwright/test'

// Each way to end a path, or a part of one, is one undo step, and the drawing counts as changed. "Add sub-path"
// ends with another tool or another drawing: what is drawn then is a shape of its own.

const PATH = 'd="M60,60L140,60L140,110Z" fill="#ffcccc" stroke="#000000"'
const [FIRST, SECOND, THIRD]: [Place, Place, Place] = [[330, 330], [380, 330], [380, 380]]
const errors: string[] = []

const saved = (page: Page) => page.evaluate(() => window.svgEditor.svgCanvas.getSvgString())
const history = (page: Page) => page.evaluate(() => {
  const { undoMgr } = window.svgEditor.svgCanvas
  return [undoMgr.getUndoStackSize(), undoMgr.getRedoStackSize()]
})
const mode = (page: Page) => page.evaluate(() => window.svgEditor.svgCanvas.getMode())
const press = (page: Page, what: 'undo' | 'redo') => page.locator(`#tool_${what}`).click()
const clicks = async (page: Page, points: Place[]) => { for (const point of points) await clickOn(page, point) }
/** Draws a closed path. It fades in and gets its step then, or it goes into the path `p` at once. */
async function drawClosed (page: Page) {
  const read = () => page.evaluate(() => [window.svgEditor.svgCanvas.undoMgr.getUndoStackSize(), document.querySelector('#svgcontent #p')?.getAttribute('d')])
  const before = await read()
  await clicks(page, [FIRST, SECOND, THIRD, FIRST])
  await expect.poll(read, { message: 'HUNG: the closed path came to nothing', timeout: 120_000 }).not.toEqual(before)
}
/** The parts of a path in a file: how each begins, and whether it is closed. */
const parts = (file: string, id = 'p') => {
  const d = new RegExp(`<path (?=[^>]*id="${id}")[^>]*?(?<![\\w-])d="([^"]*)"`).exec(file)![1]!
  return d.split(/(?=m)/).map(part => part.endsWith('z') ? 'closed' : 'open')
}

/** Clicks the path `p` at a place in its own coordinates. */
async function clickPath (page: Page, place: Place) {
  const [x, y] = await page.locator('#p').evaluate((path, [x, y]) => {
    const point = new DOMPoint(x, y).matrixTransform((path as unknown as SVGGraphicsElement).getScreenCTM()!)
    return [Math.round(point.x), Math.round(point.y)] as const
  }, place)
  await page.mouse.click(x, y)
}

/** Clicks the path `p` until its points are open. */
async function openPoints (page: Page, inside: Place = [120, 75]) {
  await page.evaluate(() => { window.svgEditor.leftPanel.clickSelect() })
  for (let i = 0; i < 2; i++) await clickPath(page, inside)
  await expect.poll(() => mode(page), { message: 'HUNG: the points of the path never opened', timeout: 120_000 }).toBe('pathedit')
}

/** Opens a drawing with the path `p`, whose points were open once: that writes its data anew. */
async function start (page: Page, transform = '', path = PATH, inside?: Place, lower = '') {
  await openDrawing(page, `${lower}<path id="p" ${path}${transform && ` transform="${transform}"`}/>`)
  await openPoints(page, inside)
  await page.evaluate(() => {
    window.svgEditor.leftPanel.clickSelect()
    window.svgEditor.svgCanvas.clearSelection()
    window.svgEditor.svgCanvas.undoMgr.resetUndoStack()
    window.svgEditor.markSaved()
  })
  return saved(page)
}

/** What was done since `before` is one step. It counts as a change, and Undo and Redo repeat it exactly. */
async function expectOneStep (page: Page, before: string, label = 'the step') {
  expect(await history(page), `${label}: to undo and to redo`).toEqual([1, 0])
  expect(await page.evaluate(() => window.svgEditor.showSaveWarning), `${label}: counts as changed`).toBe(true)
  const after = await saved(page)
  expect(after, label).not.toBe(before)
  for (let i = 0; i < 2; i++) {
    await press(page, 'undo')
    expect(await saved(page), `${label}: Undo`).toBe(before)
    await press(page, 'redo')
    expect(await saved(page), `${label}: Redo`).toBe(after)
  }
  expect(errors).toEqual([])
  return after
}

test.beforeEach(async ({ page, baseURL }) => {
  await startEditor(page, 'without file handles', baseURL!)
  await setSnapping(page, false)
  errors.length = 0
  page.on('pageerror', ({ message }) => { errors.push(message) })
})

test('Enter ends a path that is being drawn with one step, as strong as any other shape', async ({ page }) => {
  const before = await start(page)
  await page.locator('#tool_path').click()
  await clicks(page, [FIRST, SECOND, THIRD])
  await page.keyboard.press('Enter')
  expect(await mode(page), 'its points are open').toBe('pathedit')
  expect(await page.locator('#svg_1').getAttribute('opacity') ?? '1', 'on the screen').toBe('1')
  const after = await expectOneStep(page, before)
  expect(parts(after, 'svg_1')).toEqual(['open'])
  expect(after).not.toContain('opacity="0.5"')
})

/** What ends a path in the middle of drawing it, and the tool that is on then. Saving gives the text of the file. */
const STOPS: Record<string, { stop: (page: Page) => Promise<string | void>, tool: string }> = {
  'the select tool': { stop: page => page.locator('#tool_select').click(), tool: 'select' },
  'the line tool': { stop: page => page.locator('#tool_line').click(), tool: 'line' },
  'the path tool once more': { stop: page => page.locator('#tool_path').click(), tool: 'path' },
  'Ctrl+S': { stop: async page => (await saveFile(page, 'without file handles', '', () => page.keyboard.press('Control+s'))).text, tool: 'path' },
  'Save in the menu': { stop: async page => (await saveFile(page, 'without file handles', '', () => clickMenu(page, 'tool_save'))).text, tool: 'path' }
}
for (const [name, { stop, tool }] of Object.entries(STOPS)) {
  /** Undo takes back the one step that there is, and Redo brings it back exactly. The file has it when it was saved. */
  const expectStep = async (page: Page, before: string, text: string | void) => {
    expect(await history(page), 'to undo and to redo').toEqual([1, 0])
    expect(await drawn(page), 'what shows of it').toMatchObject({ isDrawing: false, half: [] })
    const after = await saved(page)
    if (text) expect(text, 'the file').toContain(after.slice(after.indexOf('<g class="layer">')))
    expect(await page.evaluate(() => window.svgEditor.showSaveWarning), 'counts as changed').toBe(!text)
    for (let i = 0; i < 2; i++) {
      await press(page, 'undo')
      expect(await saved(page), 'Undo').toBe(before)
      await press(page, 'redo')
      expect(await saved(page), 'Redo').toBe(after)
    }
    expect(errors).toEqual([])
    return after
  }

  test(`${name} ends a path that is being drawn with one step, and its points stay`, async ({ page }) => {
    const before = await start(page)
    await page.locator('#tool_path').click()
    await clicks(page, [FIRST, SECOND, THIRD])
    const text = await stop(page)
    expect(await mode(page), 'the tool').toBe(tool)
    const after = await expectStep(page, before, text)
    expect(after.match(/<path /g), 'the paths in the file').toHaveLength(2)
    expect(parts(after, 'svg_1')).toEqual(['open'])
    expect(after).not.toContain('opacity="0.5"')
    // What is drawn next is a path of its own.
    await page.locator('#tool_path').click()
    await clicks(page, [[430, 330], [480, 330], [480, 380], [430, 330]])
    await isStepThere(page, 2)
    expect((await saved(page)).match(/<path /g), 'the paths in the file').toHaveLength(3)
  })

  test(`${name} takes away a single point of a path, without a step`, async ({ page }) => {
    const before = await start(page)
    await page.locator('#tool_path').click()
    await clickOn(page, FIRST)
    await stop(page)
    expect(await drawn(page), 'what shows of it').toMatchObject({ isDrawing: false, half: [] })
    expect(await saved(page)).toBe(before)
    expect(await history(page)).toEqual([0, 0])
    expect(errors).toEqual([])
  })

  test(`${name} ends a sub-path that is being drawn with one step, as a part of its path`, async ({ page }) => {
    const before = await start(page)
    await openPoints(page)
    await page.locator('#tool_add_subpath').click()
    await clicks(page, [FIRST, SECOND, THIRD])
    const text = await stop(page)
    const after = await expectStep(page, before, text)
    expect(after.match(/<path /g), 'the paths in the file').toHaveLength(1)
    expect(parts(after)).toEqual(['closed', 'open'])
  })
}

for (const transform of ['', 'rotate(30 100 85)', 'translate(15 20) rotate(30 100 85)']) {
  const path = `a path${transform && ` with ${transform}`}`
  for (const [name, end, part] of [
    ['a click on its first point', (page: Page) => clickOn(page, FIRST), 'closed'],
    ['Enter', (page: Page) => page.keyboard.press('Enter'), 'open']
  ] as const) {
    test(`a sub-path of ${path} that ${name} ends is one step`, async ({ page }) => {
      const before = await start(page, transform)
      await openPoints(page)
      await page.locator('#tool_add_subpath').click()
      await clicks(page, [FIRST, SECOND, THIRD])
      await end(page)
      await page.evaluate(() => { window.svgEditor.leftPanel.clickSelect() })
      const after = await expectOneStep(page, before)
      expect(after.match(/<path /g), 'the paths in the file').toHaveLength(1)
      expect(parts(after)).toEqual(['closed', part])
    })
  }

  test(`the button that opens and closes makes one step each time, for ${path}`, async ({ page }) => {
    const before = await start(page, transform)
    await openPoints(page)
    for (const [i, part] of ['open', 'closed'].entries()) {
      await clickPath(page, [60, 60])
      await page.locator('#tool_openclose_path').click()
      expect(await history(page)).toEqual([i + 1, 0])
      expect(await page.evaluate(() => window.svgEditor.showSaveWarning), 'counts as changed').toBe(true)
      expect(/z\s*$/i.test((await page.locator('#p').getAttribute('d'))!) ? 'closed' : 'open').toBe(part)
      expect(await mode(page), 'the points stay open').toBe('pathedit')
    }
    await press(page, 'undo')
    const opened = await saved(page)
    expect(parts(opened)).toEqual(['open'])
    await press(page, 'undo')
    expect(await saved(page), 'Undo of both').toBe(before)
    await press(page, 'redo')
    expect(await saved(page), 'Redo').toBe(opened)
    await press(page, 'redo')
    expect(parts(await saved(page)), 'Redo of both').toEqual(['closed'])
    expect(errors).toEqual([])
  })
}

const CURVES = 'M60,60 C70,40 90,40 100,60 S130,80 140,60 Q150,80 160,100 T140,140 A20,10 0 0 1 100,140 L60,140 Z'
/** Closed paths, each with the points where it can be opened, and which of its parts that opens. */
const CLOSED: Record<string, { d: string, inside: Place, points: Place[], part?: number }> = {
  'a closed path': { d: 'M60,60L140,60L140,110L60,110Z', inside: [120, 75], points: [[140, 60], [140, 110], [60, 110]] },
  'a closed path of curves': { d: CURVES, inside: [100, 100], points: [[100, 60], [140, 60], [160, 100], [140, 140], [100, 140], [60, 140]] },
  'the first part of two': { d: 'M60,60L140,60L140,110L60,110ZM200,60L240,60L240,110L200,110Z', inside: [120, 75], points: [[140, 60], [140, 110], [60, 110]], part: 0 },
  'the second part of two': { d: 'M60,60L140,60L140,110L60,110ZM200,60L240,60L240,110L200,110Z', inside: [120, 75], points: [[240, 60], [240, 110], [200, 110]], part: 1 }
}

/**
 * How far the path `p` is from what a path was, in pixels. `added`: the farthest that it draws beside the old outline.
 * `lost`: the farthest of the old outline from it, but for the side that leads to this point. `gap`: how far the
 * middle of that side is from it.
 */
const compare = (page: Page, old: string, [x, y]: Place) => page.locator('#p').evaluate((element, { old, x, y }) => {
  const layer = element.parentElement!
  const make = (d: string) => {
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
    path.setAttribute('d', d)
    layer.append(path)
    return path
  }
  const lengthOf = (d: string) => {
    const path = make(d)
    const length = path.getTotalLength()
    path.remove()
    return length
  }
  const commands = old.match(/[A-Z][^A-Z]*/g)!
  const side = commands.findIndex((command) => {
    const numbers = command.slice(1).trim().split(/[\s,]+/).map(Number)
    return !command.startsWith('M') && numbers.at(-2) === x && numbers.at(-1) === y
  })
  const [from, to] = [side, side + 1].map(count => lengthOf(commands.slice(0, count).join(''))) as [number, number]
  const sample = (path: SVGGeometryElement) => {
    const length = path.getTotalLength()
    return Array.from({ length: Math.ceil(length * 2) + 1 }, (_, i) => ({ at: Math.min(i / 2, length), point: path.getPointAtLength(Math.min(i / 2, length)) }))
  }
  const before = make(old)
  const [was, is] = [sample(before), sample(element as unknown as SVGGeometryElement)]
  before.remove()
  const away = (point: DOMPoint, others: typeof was) => Math.min(...others.map(other => Math.hypot(point.x - other.point.x, point.y - other.point.y)))
  return {
    added: Math.max(...is.map(({ point }) => away(point, was))),
    lost: Math.max(...was.filter(({ at }) => at < from - 1 || at > to + 1).map(({ point }) => away(point, is))),
    gap: Math.max(...was.filter(({ at }) => at > from && at < to).map(({ point }) => away(point, is)))
  }
}, { old, x, y })

for (const [name, { d, inside, points, part = 0 }] of Object.entries(CLOSED)) {
  for (const point of points) {
    test(`${name} opens at ${point.join(',')} and closes again`, async ({ page }) => {
      const before = await start(page, '', `d="${d}" fill="#ffcccc" stroke="#000000"`, inside)
      const old = (await page.locator('#p').getAttribute('d'))!
      const count = parts(before).length
      const [closed, opened] = [Array(count).fill('closed'), Array.from({ length: count }, (_, i) => i === part ? 'open' : 'closed')]
      await openPoints(page, inside)
      await clickPath(page, point)
      await page.locator('#tool_openclose_path').click()
      const { added, lost, gap } = await compare(page, old, point)
      expect(added, 'nothing new is drawn').toBeLessThan(0.6)
      expect(lost, 'all but one side is there').toBeLessThan(1.6)
      expect(gap, 'the side that leads to the point is gone').toBeGreaterThan(4)
      expect(await mode(page), 'the points stay open').toBe('pathedit')
      const after = await expectOneStep(page, before)
      expect(parts(after)).toEqual(opened)

      await openPoints(page, inside)
      await clickPath(page, point)
      await page.locator('#tool_openclose_path').click()
      expect(await history(page)).toEqual([2, 0])
      // The last side is a straight line, as it was in the paths without curves.
      if (d !== CURVES) expect((await compare(page, old, point)).gap, 'closed again').toBeLessThan(0.6)
      const again = await saved(page)
      expect(parts(again)).toEqual(closed)
      await press(page, 'undo')
      expect(await saved(page), 'Undo of the closing').toBe(after)
      await press(page, 'undo')
      expect(await saved(page), 'Undo of both').toBe(before)
      await press(page, 'redo')
      await press(page, 'redo')
      expect(await saved(page), 'Redo of both').toBe(again)
      expect(errors).toEqual([])
    })
  }
}

const LEAVES: Record<string, (page: Page) => Promise<void>> = {
  'the pen itself': async () => {},
  'the line tool': page => page.locator('#tool_line').click(),
  'the select tool': page => page.locator('#tool_select').click()
}
for (const [name, leave] of Object.entries(LEAVES)) {
  test(`"Add sub-path", then ${name}, then a closed path: a shape of its own, and Undo takes away it alone`, async ({ page }) => {
    const before = await start(page)
    await openPoints(page)
    await page.locator('#tool_add_subpath').click()
    await leave(page)
    await page.locator('#tool_path').click()
    await expect.soft(page.locator('#tool_add_subpath'), 'the panel for the points').toBeHidden()
    await drawClosed(page)
    const after = await expectOneStep(page, before)
    expect(after.match(/<path /g), 'the paths in the file').toHaveLength(2)
    expect(parts(after)).toEqual(['closed'])
    // The button is off when the points open again.
    await openPoints(page)
    expect(await page.locator('#tool_add_subpath').evaluate(button => (button as unknown as { pressed: boolean }).pressed)).toBe(false)
  })
}

test('"Add sub-path", then another drawing, then a closed path: a shape in the new drawing', async ({ page }) => {
  await start(page)
  await openPoints(page)
  await page.locator('#tool_add_subpath').click()
  const before = await page.evaluate((source) => {
    const { svgCanvas } = window.svgEditor
    svgCanvas.setSvgString(source)
    window.svgEditor.updateCanvas()
    svgCanvas.undoMgr.resetUndoStack()
    window.svgEditor.markSaved()
    return svgCanvas.getSvgString()
  }, drawing('<rect id="b" x="60" y="60" width="50" height="50"/>'))
  // The points of a path that is gone are not open any more.
  expect.soft(await mode(page)).toBe('select')
  await page.locator('#tool_path').click()
  await drawClosed(page)
  const after = await expectOneStep(page, before)
  expect(after.match(/<path /g), 'the paths in the file').toHaveLength(1)
})

const LOWER = '<rect id="low" x="20" y="300" width="50" height="50" fill="#00aa00"/></g><g class="layer"><title>Upper</title>'
const rowOf = (page: Page, name: string) => page.locator('#layerlist tr.layer', { has: page.locator('td.layername', { hasText: name }) })
const layerOf = (page: Page, id: string) => page.evaluate(id => document.getElementById(id)?.closest('g.layer')?.querySelector('title')?.textContent, id)
/** What changes the layers, the layer that is current then, and the steps that this makes. */
const LAYERS: Record<string, { change: (page: Page) => Promise<void>, current: string, steps: number }> = {
  'another layer is picked': { change: page => rowOf(page, 'Layer 1').locator('td.layername').click(), current: 'Layer 1', steps: 0 },
  'a layer is added': {
    change: async (page) => {
      await page.locator('#layer_new').click()
      await page.locator('se-prompt-dialog input').fill('New')
      await page.locator('se-prompt-dialog input').press('Enter')
      await expect(rowOf(page, 'New')).toHaveCount(1)
    },
    current: 'New',
    steps: 1
  },
  'the layer of the path is deleted': { change: page => page.locator('#layer_delete').click(), current: 'Layer 1', steps: 1 }
}
for (const [name, { change, current, steps }] of Object.entries(LAYERS)) {
  test(`"Add sub-path", then ${name}, then a closed path: a shape of its own in the layer ${current}`, async ({ page }) => {
    await page.locator('div#sidepanel_handle').first().click()
    await expect(page.locator('#layer_new')).toBeVisible()
    await start(page, '', PATH, undefined, LOWER)
    await page.evaluate(() => { window.svgEditor.layersPanel.populateLayers() })
    await openPoints(page)
    await page.locator('#tool_add_subpath').click()
    await change(page)
    const before = await saved(page)
    await drawClosed(page)
    expect(await history(page)).toEqual([steps + 1, 0])
    const after = await saved(page)
    expect(parts(after, 'svg_1'), 'the new path').toEqual(['closed'])
    expect(await layerOf(page, 'svg_1')).toBe(current)
    await press(page, 'undo')
    expect(await saved(page), 'Undo takes away it alone').toBe(before)
    await press(page, 'redo')
    expect(await saved(page), 'Redo').toBe(after)
    expect(errors).toEqual([])
  })
}

const RECT = '<rect id="r" x="60" y="160" width="60" height="40" fill="#00aa00"/>'
/** What shows of a path that is being drawn, beside the path itself, and how many shapes there are of each kind. */
const drawn = (page: Page) => page.evaluate(() => ({
  isDrawing: Boolean(window.svgEditor.svgCanvas.getDrawnPath() ?? document.getElementById('path_stretch_line')),
  half: [...document.querySelectorAll('#svgcontent [opacity="0.5"]')].map(({ id }) => id),
  shapes: ['path', 'rect', 'use'].map(name => document.querySelectorAll(`#svgcontent g.layer > ${name}`).length)
}))
const isStepThere = (page: Page, steps: number) => expect.poll(async () => [errors.length, (await history(page))[0]],
  { message: 'HUNG: not this many undo steps, or an error of the page: [errors, steps]', timeout: 120_000 }).toEqual([0, steps])
/** Undoes every step and does each again, and compares the file. Undo of an import leaves an empty line, where its symbol was. */
async function expectAllBack (page: Page, before: string, steps: number) {
  await page.evaluate(() => { window.svgEditor.leftPanel.clickSelect() })
  const after = await saved(page)
  for (let round = 0; round < 2; round++) {
    for (let i = 0; i < steps; i++) await press(page, 'undo')
    expect((await saved(page)).replace(/\n+/g, '\n'), 'all undone').toBe(before)
    expect(await history(page)).toEqual([0, steps])
    for (let i = 0; i < steps; i++) await press(page, 'redo')
    expect(await saved(page), 'all done again').toBe(after)
  }
  expect(errors).toEqual([])
}
/** Begins a new path or a part of `p`, while the rectangle `r` is in the clipboard. */
const BEGIN: Record<string, (page: Page) => Promise<void>> = {
  'a path': page => page.locator('#tool_path').click(),
  'a sub-path': async (page) => {
    await openPoints(page)
    await page.locator('#tool_add_subpath').click()
  }
}
for (const [what, begin] of Object.entries(BEGIN)) {
  const isPart = what === 'a sub-path'
  for (const [name, come, shapes] of [
    ['a paste', (page: Page) => page.keyboard.press('Control+v'), [2, 0]],
    ['an import', importCircle, [1, 1]]
  ] as const) {
    const startIt = async (page: Page) => {
      const before = await start(page, '', PATH, undefined, RECT)
      await clickOn(page, [90, 180])
      await page.keyboard.press('Control+c')
      await begin(page)
      await clicks(page, [FIRST, SECOND])
      await come(page)
      expect((await drawn(page)).shapes, 'the path that is drawn, and what has come').toEqual([2, ...shapes])
      expect(await history(page), 'what has come is one step').toEqual([1, 0])
      return before
    }

    test(`${name} while ${what} is drawn, then its first point: it is closed, and both stay`, async ({ page }) => {
      const before = await startIt(page)
      await clicks(page, [THIRD, FIRST])
      await isStepThere(page, 2)
      expect(await drawn(page)).toEqual({ isDrawing: false, half: [], shapes: [isPart ? 1 : 2, ...shapes] })
      expect(await mode(page)).toBe(isPart ? 'select' : 'pathedit')
      const file = await saved(page)
      expect(isPart ? parts(file) : parts(file, 'svg_1')).toEqual(isPart ? ['closed', 'closed'] : ['closed'])
      await expectAllBack(page, before, 2)
    })

    for (const tool of ['tool_select', 'tool_line']) {
      test(`${name} while ${what} is drawn, then ${tool}: both stay`, async ({ page }) => {
        const before = await startIt(page)
        await page.locator(`#${tool}`).click()
        expect(await drawn(page)).toEqual({ isDrawing: false, half: [], shapes: [isPart ? 1 : 2, ...shapes] })
        expect(await history(page)).toEqual([2, 0])
        await expectAllBack(page, before, 2)
      })
    }
  }
}

for (const name of ['the select tool', 'the line tool', 'the path tool once more']) {
  test(`${name} ends a path that is being drawn, and nothing is selected then: Ctrl+C keeps what was copied before`, async ({ page }) => {
    await start(page, '', PATH, undefined, RECT)
    await clickOn(page, [90, 180])
    await page.keyboard.press('Control+c')
    // A shape that is selected stays so while the pen draws.
    await clickOn(page, [250, 400])
    await page.locator('#tool_path').click()
    await clicks(page, [FIRST, SECOND, THIRD])
    await STOPS[name]!.stop(page)
    expect(await history(page), 'the path is a step').toEqual([1, 0])
    expect.soft(await page.locator('.selected_panel, .xy_panel').filter({ visible: true }).count(), 'the panels for a selected shape').toBe(0)
    await page.keyboard.press('Control+c')
    await page.keyboard.press('Control+v')
    expect((await drawn(page)).shapes, 'two paths, and the rectangle twice').toEqual([2, 2, 0])
    expect(errors).toEqual([])
  })
}

for (const [name, end, steps] of [
  ['the select tool', (page: Page) => page.locator('#tool_select').click(), 2],
  ['its first point', (page: Page) => clickOn(page, FIRST), 2],
  ['nothing', async () => {}, 1]
] as const) {
  test(`the layer is deleted while a path is drawn in it, then ${name}: Undo brings back the layer as it was`, async ({ page }) => {
    await page.locator('div#sidepanel_handle').first().click()
    await expect(page.locator('#layer_new')).toBeVisible()
    const before = await start(page, '', PATH, undefined, LOWER)
    await page.evaluate(() => { window.svgEditor.layersPanel.populateLayers() })
    await page.locator('#tool_path').click()
    await clicks(page, [FIRST, SECOND, THIRD])
    await page.locator('#layer_delete').click()
    await expect(rowOf(page, 'Upper')).toHaveCount(0)
    await end(page)
    await isStepThere(page, steps)
    // Undo ends a path that is still open as a step, and takes back that one first.
    for (let i = 0; i < (name === 'nothing' ? 2 : steps); i++) await press(page, 'undo')
    expect(await drawn(page)).toEqual({ isDrawing: false, half: [], shapes: [1, 1, 0] })
    expect(await saved(page), 'Undo').toBe(before)
    expect((await history(page))[0]).toBe(0)
    expect(errors).toEqual([])
  })
}

for (const [what, begin, points, paths] of [
  ['a path', (page: Page) => page.locator('#tool_path').click(), [FIRST, SECOND, THIRD], [2, 'svg_1', ['open']]],
  ['a sub-path', BEGIN['a sub-path']!, [FIRST, SECOND, THIRD], [1, 'p', ['closed', 'open']]],
  ['a single point', (page: Page) => page.locator('#tool_path').click(), [FIRST], undefined]
] as const) {
  test(`the layer is hidden while ${what} is drawn in it: ${paths ? 'it stays, as a step before that of the layer' : 'the point goes, without a step'}`, async ({ page }) => {
    await page.locator('div#sidepanel_handle').first().click()
    await expect(page.locator('#layer_new')).toBeVisible()
    const before = await start(page, '', PATH, undefined, LOWER)
    await page.evaluate(() => { window.svgEditor.layersPanel.populateLayers() })
    await begin(page)
    await clicks(page, [...points])
    const eye = rowOf(page, 'Upper').locator('td.layervis')
    await eye.click()
    await expect(eye).toHaveClass(/layerinvis/)
    expect(await drawn(page)).toMatchObject({ isDrawing: false, half: [] })
    const steps = paths ? 2 : 1
    expect(await history(page), 'to undo and to redo').toEqual([steps, 0])
    const hidden = await saved(page)
    if (paths) {
      expect(hidden.match(/<path /g), 'the paths in the file').toHaveLength(paths[0])
      expect(parts(hidden, paths[1])).toEqual(paths[2])
    }
    await press(page, 'undo')
    expect(await page.locator('#p').isVisible(), 'the first Undo shows the layer again').toBe(true)
    expect((await saved(page)).match(/<path /g), 'with the path in it').toHaveLength(paths?.[0] ?? 1)
    if (paths) await press(page, 'undo')
    expect(await saved(page), 'all undone').toBe(before)
    for (let i = 0; i < steps; i++) await press(page, 'redo')
    expect(await saved(page), 'all done again').toBe(hidden)
    expect(errors).toEqual([])
  })
}

for (const [name, waits] of [['right after it was drawn', false], ['with a step that can be redone', true]] as const) {
  test(`a click on a point of a path is no step, ${name}, and a pull is one`, async ({ page }) => {
    await start(page)
    await page.locator('#tool_path').click()
    await drawClosed(page)
    expect(await mode(page), 'its points are open').toBe('pathedit')
    if (waits) {
      await page.locator('#tool_select').click()
      await page.locator('#svg_1').click()
      await page.keyboard.press('ArrowRight')
      await press(page, 'undo')
      await page.locator('#svg_1').click()
      await page.locator('#svg_1').click()
      await expect.poll(() => mode(page), { message: 'HUNG: the points of the path never opened', timeout: 120_000 }).toBe('pathedit')
    }
    const steps = [1, waits ? 1 : 0]
    expect(await history(page), 'before the click').toEqual(steps)
    const before = await page.locator('#svg_1').getAttribute('d')
    const point = async () => {
      const { x, y, width, height } = (await page.locator('#pathpointgrip_1').boundingBox())!
      return [x + width / 2, y + height / 2] as const
    }
    await page.mouse.click(...await point())
    expect(await history(page), 'after the click').toEqual(steps)
    expect(await page.locator('#svg_1').getAttribute('d')).toBe(before)

    const [x, y] = await point()
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 30, y - 20, { steps: 4 })
    await page.mouse.up()
    expect(await history(page), 'after the pull').toEqual([2, 0])
    const pulled = await page.locator('#svg_1').getAttribute('d')
    expect(pulled).not.toBe(before)
    await press(page, 'undo')
    expect(await page.locator('#svg_1').getAttribute('d'), 'Undo').toBe(before)
    await press(page, 'redo')
    expect(await page.locator('#svg_1').getAttribute('d'), 'Redo').toBe(pulled)
    expect(errors).toEqual([])
  })
}

test('a sub-path that is begun stays a part of its path when another layer is picked', async ({ page }) => {
  const before = await start(page, '', PATH, undefined, LOWER)
  await page.evaluate(() => { window.svgEditor.layersPanel.populateLayers() })
  await openPoints(page)
  await page.locator('#tool_add_subpath').click()
  await clicks(page, [FIRST, SECOND])
  await page.evaluate(() => { window.svgEditor.svgCanvas.setCurrentLayer('Layer 1') })
  await clicks(page, [THIRD, FIRST])
  const after = await expectOneStep(page, before)
  expect(parts(after)).toEqual(['closed', 'closed'])
})
