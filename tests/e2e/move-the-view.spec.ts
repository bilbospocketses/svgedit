import { test, expect } from './fixtures.js'
import { setSnapping } from './box-helpers.js'
import { clickOn, onScreen, openDrawing, type Place } from './draw-helpers.js'
import { startEditor } from './file-helpers.js'
import type { Page } from '@playwright/test'

// Who holds the middle button, or Space and the left button, moves the view and nothing else. The tool stays, with
// all that it has begun.

const BODY = '<rect id="q" x="220" y="160" width="60" height="40" fill="#ccccff"/><path id="p" d="M60,60L140,60L140,110Z" fill="#ffcccc" stroke="#000000"/><rect id="r" x="60" y="160" width="60" height="40" fill="#00aa00"/>' +
  '<text id="t" x="300" y="80" font-size="30" font-family="serif" text-anchor="start">Old</text>'
const [FIRST, SECOND, THIRD]: [Place, Place, Place] = [[330, 230], [380, 230], [380, 280]]
const errors: string[] = []

const saved = (page: Page) => page.evaluate(() => window.svgEditor.svgCanvas.getSvgString())
const mode = (page: Page) => page.evaluate(() => window.svgEditor.svgCanvas.getMode())
const history = (page: Page) => page.evaluate(() => {
  const { undoMgr } = window.svgEditor.svgCanvas
  return [undoMgr.getUndoStackSize(), undoMgr.getRedoStackSize()]
})
const view = (page: Page) => page.locator('#workarea').evaluate(({ scrollLeft, scrollTop }) => [scrollLeft, scrollTop])
const cursor = (page: Page) => page.locator('#workarea').evaluate(area => area.style.cursor)
/** Picks a tool, also one that is folded away. */
const pick = (page: Page, id: string) => page.evaluate((id) => { document.getElementById(id)!.click() }, id)
const drawnPath = (page: Page) => page.evaluate(() => window.svgEditor.svgCanvas.getDrawnPath()?.getAttribute('d')?.match(/[a-z]/gi)?.join(''))
const clicks = async (page: Page, points: Place[]) => { for (const point of points) await clickOn(page, point) }

/** Each with the button, and what is pressed before it and let go after it. */
const WAYS: Record<string, { button: 'middle' | 'left', isSpace?: boolean, spaceFirst?: boolean, to?: string }> = {
  'the middle button': { button: 'middle' },
  'the middle button, let go over a panel': { button: 'middle', to: '#tools_left' },
  'Space and the mouse': { button: 'left', isSpace: true },
  'Space and the mouse, with Space let go first': { button: 'left', isSpace: true, spaceFirst: true },
  'Space and the mouse, let go over a panel': { button: 'left', isSpace: true, to: '#tools_left' }
}

/** Moves the view, or moves it `back`, and checks that it goes with the mouse, and that the tool and its cursor stay. */
async function moveView (page: Page, { button, isSpace, spaceFirst, to }: typeof WAYS[string], back = false) {
  const [dx, dy] = back ? [-40, -30] : [40, 30]
  const [tool, look, from] = [await mode(page), await cursor(page), await view(page)]
  const [x, y] = await onScreen(page, [420, 330])
  if (isSpace) await page.keyboard.down('Space')
  await page.mouse.move(x, y)
  await page.mouse.down({ button })
  await page.mouse.move(x - dx, y - dy, { steps: 4 })
  expect(await view(page), 'the view moves with the mouse').toEqual([from[0]! + dx, from[1]! + dy])
  expect(await cursor(page), 'the cursor while it moves').toBe('grab')
  if (spaceFirst) {
    await page.keyboard.up('Space')
    await page.mouse.move(x - 50, y - 40, { steps: 2 })
    expect(await view(page), 'it moves on without Space').toEqual([from[0]! + 50, from[1]! + 40])
  }
  if (to) {
    const box = (await page.locator(to).boundingBox())!
    await page.mouse.move(box.x + box.width / 2, y, { steps: 6 })
  }
  await page.mouse.up({ button })
  if (isSpace && !spaceFirst) await page.keyboard.up('Space')
  const there = await view(page)
  await page.mouse.move(...await onScreen(page, [420, 330]), { steps: 3 })
  expect(await view(page), 'it stays after the release').toEqual(there)
  expect(await cursor(page), 'the cursor of the tool is back').toBe(look)
  expect(await mode(page), 'the tool').toBe(tool)
}

/** How far the line from the last point of a path ends from the mouse, which is over this place of the drawing. */
const lineToMouse = async (page: Page, place: Place) => {
  const [x, y] = await onScreen(page, place)
  await page.mouse.move(x, y)
  return page.locator('#path_stretch_line').evaluate((line, [x, y]) => {
    const path = line as unknown as SVGPathElement
    const end = path.getPointAtLength(path.getTotalLength()).matrixTransform(path.getScreenCTM()!)
    return Math.hypot(end.x - x, end.y - y)
  }, [x, y] as const)
}

/** What was done since `before` is one step, and Undo and Redo repeat it exactly. */
async function expectOneStep (page: Page, before: string) {
  await expect.poll(async () => [errors.length, ...await history(page)],
    { message: 'HUNG: not one undo step, or an error of the page: [errors, undo, redo]', timeout: 120_000 }).toEqual([0, 1, 0])
  await page.evaluate(() => { window.svgEditor.leftPanel.clickSelect() })
  const after = await saved(page)
  expect(after).not.toBe(before)
  for (let round = 0; round < 2; round++) {
    await page.locator('#tool_undo').click()
    expect(await saved(page), 'Undo').toBe(before)
    await page.locator('#tool_redo').click()
    expect(await saved(page), 'Redo').toBe(after)
  }
  expect(errors).toEqual([])
  return after
}

const openPoints = async (page: Page) => {
  await clicks(page, [[120, 75], [120, 75]])
  await expect.poll(() => mode(page), { message: 'HUNG: the points of the path never opened', timeout: 120_000 }).toBe('pathedit')
}

test.beforeEach(async ({ page, baseURL }) => {
  await startEditor(page, 'without file handles', baseURL!)
  await expect(page.locator('#tool_connect')).toBeAttached()
  await setSnapping(page, false)
  await openDrawing(page, BODY)
  // Opening the points of a path writes its data anew.
  await openPoints(page)
  await page.evaluate(() => {
    window.svgEditor.leftPanel.clickSelect()
    window.svgEditor.svgCanvas.clearSelection()
    window.svgEditor.svgCanvas.undoMgr.resetUndoStack()
  })
  errors.length = 0
  page.on('pageerror', ({ message }) => { errors.push(message) })
})

for (const [name, way] of Object.entries(WAYS)) {
  test(`${name}: a path that is being drawn goes on`, async ({ page }) => {
    const before = await saved(page)
    await page.locator('#tool_path').click()
    await clicks(page, [FIRST, SECOND])
    await moveView(page, way)
    expect(await drawnPath(page), 'the points are still there').toBe('ML')
    expect(await lineToMouse(page, [400, 300]), 'the line follows the mouse').toBeLessThan(1.5)
    await clickOn(page, THIRD)
    expect(await drawnPath(page), 'the next click goes on with it').toBe('MLL')
    await clickOn(page, FIRST)
    const after = await expectOneStep(page, before)
    expect(after.match(/<path /g), 'the paths in the file').toHaveLength(2)
    const box = await page.locator('#svg_1').evaluate((path) => {
      const { x, y, width, height } = (path as unknown as SVGGraphicsElement).getBBox()
      return [x, y, width, height]
    })
    for (const [i, wanted] of [330, 230, 50, 50].entries()) expect(Math.abs(box[i]! - wanted), 'where it was drawn').toBeLessThan(1.5)
  })

  test(`${name}: a sub-path that is added becomes part of its path`, async ({ page }) => {
    const before = await saved(page)
    await openPoints(page)
    await page.locator('#tool_add_subpath').click()
    await moveView(page, way)
    expect(await page.locator('#tool_add_subpath').isVisible(), 'the panel for the points is still there').toBe(true)
    await clicks(page, [FIRST, SECOND])
    await moveView(page, { button: way.button, isSpace: way.isSpace ?? false }, true)
    await clicks(page, [THIRD, FIRST])
    const after = await expectOneStep(page, before)
    expect(after.match(/<path /g), 'the paths in the file').toHaveLength(1)
    expect((await page.locator('#p').getAttribute('d'))!.match(/[a-z]/gi)!.join('').toUpperCase()).toBe('MLLLZMLLLZ')
  })

  test(`${name}: a selected shape stays selected and where it is`, async ({ page }) => {
    const before = await saved(page)
    await clickOn(page, [90, 180])
    const selected = () => page.evaluate(() => window.svgEditor.svgCanvas.getSelectedElements().map(element => element?.id))
    expect(await selected()).toEqual(['r'])
    await moveView(page, way)
    expect(await selected()).toEqual(['r'])
    await expect(page.locator('#selectorGrip_resize_se')).toBeVisible()
    expect(await saved(page)).toBe(before)
    expect(await history(page)).toEqual([0, 0])
    expect(errors).toEqual([])
  })
}

for (const [name, way] of [['the middle button', WAYS['the middle button']!], ['Space and the mouse', WAYS['Space and the mouse']!]] as const) {
  test(`${name}: a connector line that is begun goes on`, async ({ page }) => {
    const before = await saved(page)
    await pick(page, 'tool_connect')
    await clickOn(page, [90, 180])
    await page.mouse.move(...await onScreen(page, [180, 230]), { steps: 3 })
    const lines = () => page.locator('#svgcontent polyline').count()
    expect(await lines(), 'it is begun').toBe(1)
    await moveView(page, way)
    expect(await lines(), 'it is still there').toBe(1)
    await clickOn(page, [250, 180])
    const after = await expectOneStep(page, before)
    expect(after).toContain('se:connector="r q"')
  })
}

for (const [name, { button, isSpace }] of [['the middle button', WAYS['the middle button']!], ['Space and the mouse', WAYS['Space and the mouse']!]] as const) {
  for (const what of ['path', 'connector line']) {
    test(`${name}: a ${what} that is begun stands still while the view moves, also when the mouse leaves the canvas and comes back`, async ({ page }) => {
      const isPath = what === 'path'
      await pick(page, isPath ? 'tool_path' : 'tool_connect')
      await clicks(page, isPath ? [FIRST, SECOND] : [[90, 180]])
      const [x, y] = await onScreen(page, [420, 330])
      await page.mouse.move(x, y)
      const begun = () => page.evaluate(() => {
        const line = document.querySelector('#path_stretch_line') ?? document.querySelector('#svgcontent polyline')
        return line?.getAttribute('d') ?? line?.getAttribute('points')
      })
      const before = await begun()
      expect(before, 'it is begun').toBeTruthy()
      if (isSpace) await page.keyboard.down('Space')
      await page.mouse.down({ button })
      await page.mouse.move(x - 40, y - 30, { steps: 4 })
      expect(await begun(), 'while the view moves').toBe(before)
      const box = (await page.locator('#tools_left').boundingBox())!
      await page.mouse.move(box.x + box.width / 2, y, { steps: 6 })
      await page.mouse.move(x, y, { steps: 6 })
      const from = await view(page)
      await page.mouse.move(x + 20, y + 10, { steps: 2 })
      expect(await view(page), 'back on the canvas, the view still goes with the mouse').toEqual([from[0]! - 20, from[1]! - 10])
      expect(await begun(), 'back on the canvas').toBe(before)
      await page.mouse.up({ button })
      if (isSpace) await page.keyboard.up('Space')
      expect(errors).toEqual([])
    })
  }
}

test('a text that is open stays open, and typing goes on', async ({ page }) => {
  await page.locator('#t').click()
  await page.locator('#t').dblclick()
  await expect.poll(() => mode(page), { message: 'HUNG: the text never opened', timeout: 120_000 }).toBe('textedit')
  await page.keyboard.press('End')
  await page.keyboard.type('er')
  // With Space it cannot be: that types a space.
  await moveView(page, WAYS['the middle button']!)
  await page.keyboard.type('!')
  expect(await page.locator('#t').textContent()).toBe('Older!')
  expect(errors).toEqual([])
})

test('a curve that is being drawn goes on as a curve', async ({ page }) => {
  await page.locator('#tool_path').click()
  await page.mouse.move(...await onScreen(page, FIRST))
  await page.mouse.down()
  await page.mouse.move(...await onScreen(page, [340, 200]), { steps: 3 })
  await page.mouse.up()
  await moveView(page, WAYS['the middle button']!)
  await page.mouse.move(...await onScreen(page, SECOND), { steps: 3 })
  await clickOn(page, SECOND)
  const numbers = (await page.evaluate(() => window.svgEditor.svgCanvas.getDrawnPath()!.getAttribute('d')!)).match(/-?[\d.]+/g)!.map(Number)
  // From the first point by the pulled handle to the second, whose own handle is the point itself.
  for (const [i, wanted] of [...FIRST, 340, 200, ...SECOND, ...SECOND].entries()) expect(Math.abs(numbers[i]! - wanted), `number ${i} of ${numbers.join()}`).toBeLessThan(1.5)
  expect(errors).toEqual([])
})

test('Space alone changes nothing: neither a path that is being drawn nor the tool', async ({ page }) => {
  const before = await saved(page)
  await page.locator('#tool_path').click()
  await clicks(page, [FIRST, SECOND])
  await page.keyboard.press('Space')
  expect([await mode(page), await drawnPath(page)]).toEqual(['path', 'ML'])
  await clicks(page, [THIRD, FIRST])
  await expectOneStep(page, before)
  await pick(page, 'tool_circle')
  const look = await cursor(page)
  expect(look).toContain('circle_cursor.svg')
  await page.keyboard.press('Space')
  expect([await mode(page), await cursor(page)]).toEqual(['circle', look])
})

for (const [name, way] of [['the middle button', WAYS['the middle button']!], ['Space and the mouse', WAYS['Space and the mouse']!]] as const) {
  test(`${name}: the tool for circles stays, with its cursor`, async ({ page }) => {
    await pick(page, 'tool_circle')
    await moveView(page, way)
    expect(await mode(page)).toBe('circle')
    expect(await page.locator('#svgcontent circle').count(), 'nothing is drawn').toBe(0)
  })
}

test('the panning tool moves the view as before, and ends at the edge of the canvas', async ({ page }) => {
  await pick(page, 'ext-panning')
  expect([await mode(page), await cursor(page)]).toEqual(['ext-panning', 'grab'])
  await moveView(page, { button: 'left' })
  await moveView(page, { button: 'middle' })
  const [x, y] = await onScreen(page, [420, 330])
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x - 20, y - 10, { steps: 2 })
  const box = (await page.locator('#tools_left').boundingBox())!
  await page.mouse.move(box.x + box.width / 2, y, { steps: 6 })
  const there = await view(page)
  await page.mouse.move(x, y, { steps: 3 })
  expect(await view(page), 'the edge has ended it').toEqual(there)
  await page.mouse.up()
  expect(await mode(page)).toBe('ext-panning')
  await page.locator('#tool_select').click()
  await clickOn(page, [90, 180])
  expect(await page.evaluate(() => window.svgEditor.svgCanvas.getSelectedElements().map(element => element?.id)), 'the canvas hears the mouse again').toEqual(['r'])
  expect(errors).toEqual([])
})
