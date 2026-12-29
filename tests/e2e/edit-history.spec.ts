import { test, expect } from './fixtures.js'
import { pull } from './draw-helpers.js'
import { drawing, openFile, saveFile, startEditor } from './file-helpers.js'
import { drawnColor, waitForExtensions } from './helpers.js'
import { drag, pullGrip, redo, select, undo } from './outlines.js'
import type { Page } from '@playwright/test'

/** Different kinds of edits, one after the other, with a save among them: undo and redo go through all of them. */

const WAY = 'with file handles'
const FILE = 'drawing.svg'
const STOPS = '<stop stop-color="#ff0000"/><stop offset="1" stop-color="#0000ff"/>'
const LINE = '<line id="line" x1="400" y1="330" x2="500" y2="330" stroke="#000000" stroke-width="6"/>'
/** A text with a part inside another part. */
const textWith = (transform = '') => `<defs><linearGradient id="blend">${STOPS}</linearGradient></defs>
  <text id="t" x="150" y="150" font-size="40"${transform && ` transform="${transform}"`}><tspan x="150" y="150" fill="#ff0000">First` +
  '<tspan x="170" y="200" dx="4" font-size="30" fill="url(#blend)">Second</tspan></tspan></text>'

/**
 * The shapes, and every def they use. A def that nothing uses stays until a save, so it does not count.
 * Styles only hold the shape of the mouse pointer.
 */
const state = (page: Page) => page.evaluate(() => {
  const { svgCanvas } = window.svgEditor
  const read = (element: Element) => {
    const copy = element.cloneNode(true) as Element
    copy.querySelectorAll('defs').forEach((defs) => { defs.remove() })
    for (const styled of [copy, ...copy.querySelectorAll('[style]')]) styled.removeAttribute('style')
    return copy
  }
  const layers = [...document.querySelectorAll('#svgcontent g.layer')].map(read)
  const used = layers.flatMap((layer) => [...layer.querySelectorAll('*')])
    .flatMap((element) => ['fill', 'stroke', 'marker-end'].map((name) => element.getAttribute(name)))
    .filter((value) => value?.startsWith('url('))
    .map((value) => {
      const def = svgCanvas.getRefElem(value)
      return def ? read(def).outerHTML : `${value} is not in the drawing`
    })
  return { shapes: layers.map((layer) => layer.innerHTML), used }
})

const undoSize = (page: Page) => page.evaluate(() => window.svgEditor.svgCanvas.undoMgr.getUndoStackSize())
const save = async (page: Page) => (await saveFile(page, WAY, FILE)).text

/** Starts to count how often the history says that it has changed. */
const countChanges = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { changes: number }
  w.changes = 0
  const { svgCanvas } = window.svgEditor
  const old = svgCanvas.bind('historychanged', (...args: unknown[]) => {
    w.changes++
    old?.(...args)
  })
})

/** What the history said since the last look, and whether the drawing counts as changed. Clears both. */
const readChanges = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { changes: number }
  const now = { changes: w.changes, isMarked: window.svgEditor.showSaveWarning }
  w.changes = 0
  window.svgEditor.markSaved()
  return now
})
const ONCE = { changes: 1, isMarked: true }

async function pickEndMarker (page: Page, kind: string) {
  await select(page, ['line'])
  await page.locator('#end_marker_list_opts').click()
  await page.locator(`#mkr_end_${kind}`).click()
  const kindNow = () => page.evaluate(() => window.svgEditor.svgCanvas
    .getRefElem(document.getElementById('line')!.getAttribute('marker-end'))?.getAttribute('se_type'))
  await expect.poll(kindNow, { message: 'HUNG: the marker never changed', timeout: 120_000 }).toBe(kind)
}

/** Types behind the last letter of the text, as a user does, and leaves the text again. */
async function type (page: Page, letters: string) {
  const firstLetter = () => page.locator('#svgcontent #t').evaluate((element) => {
    const text = element as unknown as SVGTextElement
    const { x, y, width, height } = text.getExtentOfChar(0)
    const point = new DOMPoint(x + width / 2, y + height / 2).matrixTransform(text.getScreenCTM()!)
    return [point.x, point.y] as const
  })
  // The first click selects the text. That can make the top panel grow, which moves the drawing.
  await page.mouse.click(...await firstLetter())
  await page.mouse.dblclick(...await firstLetter())
  await expect(page.locator('#text')).toBeFocused()
  await page.keyboard.press('End')
  await page.keyboard.type(letters)
  await expect(page.locator('#svgcontent #t')).toHaveText(new RegExp(`${letters}$`))
  await page.locator('#tool_select').click()
}

/** Undoes every step down to the first state and redoes them, twice. */
async function expectSteps (page: Page, states: unknown[], look: () => Promise<unknown>, afterEach?: () => Promise<unknown>) {
  const last = states.length - 1
  for (const round of [1, 2]) {
    for (let i = last - 1; i >= 0; i--) {
      await undo(page)
      expect(await look(), `round ${round}, undo to state ${i}`).toEqual(states[i])
      await afterEach?.()
    }
    for (let i = 1; i <= last; i++) {
      await redo(page)
      expect(await look(), `round ${round}, redo to state ${i}`).toEqual(states[i])
      await afterEach?.()
    }
  }
}

test.beforeEach(async ({ page, baseURL }) => {
  await startEditor(page, WAY, baseURL!)
})

for (const isSavedEachTime of [false, true]) {
  test(`typing into a text with parts, beside a line with an arrowhead${isSavedEachTime ? ', with a save after each step' : ''}`, async ({ page }) => {
    await openFile(page, WAY, FILE, drawing(textWith() + LINE))
    const states = [await state(page)]
    await pickEndMarker(page, 'box')
    states.push(await state(page))
    await type(page, 'X')
    states.push(await state(page))
    expect(await undoSize(page)).toBe(2)

    const saved = await save(page)
    expect(saved).toContain('X</text>')
    expect(saved).toContain('se_type="box"')
    expect(saved).not.toContain('blend')
    await expectSteps(page, states, () => state(page), isSavedEachTime ? () => save(page) : undefined)
    expect(await save(page)).toBe(saved)
  })
}

test('a source edit is one step and counts as changed once, with its markers and gradients', async ({ page }) => {
  // The other drawing has a marker and a gradient of the same names.
  const withPaint = (color: string, shape: string) => drawing(`<defs><linearGradient id="blend"><stop stop-color="${color}"/></linearGradient>
    <marker id="arrow" se_type="box" markerWidth="5" markerHeight="5"><rect width="5" height="5" fill="${color}"/></marker></defs>
    ${shape}<path id="p" d="M50,60L150,60" stroke="${color}" stroke-width="4" fill="none" marker-end="url(#arrow)"/>`)
  const first = withPaint('#00aa00', `<rect id="a" x="50" y="100" width="100" height="50" fill="url(#blend)"/>${LINE}`)
  const second = withPaint('#aa00aa', '<circle id="b" cx="100" cy="150" r="30" fill="url(#blend)"/>')
  await openFile(page, WAY, FILE, first)
  await countChanges(page)

  const states = [await state(page)]
  await pickEndMarker(page, 'mcircle')
  states.push(await state(page))
  expect(await readChanges(page), 'a marker').toEqual(ONCE)

  await page.locator('#tool_source').click()
  await page.locator('#svg_source_textarea').fill(second)
  await page.locator('#tool_source_save').click()
  await expect(page.locator('#svgcontent #b')).toHaveCount(1)
  states.push(await state(page))
  expect(await readChanges(page), 'Apply Changes').toEqual(ONCE)
  expect(await undoSize(page)).toBe(2)
  expect(states[2]!.used.join()).not.toContain('#00aa00')

  await expectSteps(page, states, () => state(page), async () => {
    expect(await readChanges(page), 'undo or redo').toEqual(ONCE)
    const shown = await state(page)
    const isSecond = (await save(page)).includes('id="b"')
    expect(isSecond, 'the file holds the drawing on the screen').toBe(shown.shapes.join().includes('id="b"'))
  })
})

test('the eyedropper on a line with an arrowhead is one step, counts as changed once, and undo brings both colors back', async ({ page }) => {
  await openFile(page, WAY, FILE, drawing(`<rect id="a" x="150" y="100" width="100" height="50" fill="#ffff00" stroke="#0000ff" stroke-width="6"/>${LINE}`))
  await pickEndMarker(page, 'box')
  await select(page, ['a'])
  await countChanges(page)
  await readChanges(page)
  const steps = await undoSize(page)
  const colors = () => page.evaluate(() => {
    const line = document.getElementById('line')!
    const marker = window.svgEditor.svgCanvas.getRefElem(line.getAttribute('marker-end'))!
    return [line.getAttribute('stroke'), marker.lastElementChild!.getAttribute('stroke')]
  })
  const states = [await state(page)]
  expect(await colors()).toEqual(['#000000', '#000000'])

  await page.locator('#tool_eyedropper').click()
  const box = (await page.locator('#svgcontent #line').boundingBox())!
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
  states.push(await state(page))
  expect(await colors()).toEqual(['#0000ff', '#0000ff'])
  expect(await undoSize(page)).toBe(steps + 1)
  expect(await readChanges(page), 'the eyedropper').toEqual(ONCE)

  await undo(page)
  expect(await colors()).toEqual(['#000000', '#000000'])
  await redo(page)
  await expectSteps(page, states, () => state(page))
})

for (const [name, transform] of [['text', ''], ['turned text', 'rotate(20 200 170)']] as const) {
  test(`a ${name} with parts in parts, moved, resized, dragged and typed into, comes back in every step`, async ({ page }) => {
    await openFile(page, WAY, FILE, drawing(textWith(transform) + LINE))
    await countChanges(page)
    const states = [await state(page)]
    const done = async (label: string) => {
      const now = await state(page)
      expect(now, label).not.toEqual(states.at(-1))
      states.push(now)
      expect(await readChanges(page), label).toEqual(ONCE)
      expect(await undoSize(page), label).toBe(states.length - 1)
    }
    await select(page)
    // These two write new places and sizes into the parts. The drag leaves a matrix on the text instead.
    await page.keyboard.press('ArrowRight')
    await done('move')
    await pullGrip(page, 'se', [60, 40])
    await page.mouse.up()
    await done('resize')
    await drag(page)
    await done('drag')
    await type(page, 'X')
    await done('type')
    await expect(page.locator('#svgcontent #t tspan')).toHaveCount(0)

    await expectSteps(page, states, () => state(page))
    await undo(page, 4)
    expect(await state(page)).toEqual(states[0])
    await expect(page.locator('#tool_undo')).toHaveJSProperty('disabled', true)
  })
}

for (const [name, gradient] of Object.entries({
  'a gradient': `<linearGradient id="g">${STOPS}</linearGradient>`,
  'a gradient with a transform': `<linearGradient id="g" gradientTransform="scale(1 0.5)">${STOPS}</linearGradient>`,
  'a gradient that builds on another': `<linearGradient id="base">${STOPS}</linearGradient><linearGradient id="g" href="#base"/>`
})) {
  test(`a flip of a shape with ${name} that another shape uses too, a save and undo`, async ({ page }) => {
    const rect = (id: string, y: number) => `<rect id="${id}" x="150" y="${y}" width="200" height="60" fill="url(#g)"/>`
    await openFile(page, WAY, FILE, drawing(`<defs>${gradient}</defs>${rect('t', 100)}${rect('other', 250)}`))
    /** Whether the left end of the shape is red, and whether its right end is. */
    const isRed = async (id: string) => {
      const ends = []
      for (const x of [0.1, 0.9]) {
        const [red, , blue] = await drawnColor(page, `#svgcontent #${id}`, x)
        ends.push(red! > blue!)
      }
      return ends
    }
    const look = async () => ({ ...await state(page), flipped: await isRed('t'), other: await isRed('other') })
    await countChanges(page)
    const states = [await look()]
    expect(states[0]).toMatchObject({ flipped: [true, false], other: [true, false] })

    await select(page)
    await page.locator('#tool_flip_h').click()
    states.push(await look())
    expect(states[1]).toMatchObject({ flipped: [false, true], other: [true, false] })
    expect(await readChanges(page)).toEqual(ONCE)
    expect(await undoSize(page)).toBe(1)

    expect(await save(page)).toContain('id="g"')
    await expectSteps(page, states, look, () => save(page))
  })
}

test('Undo and Redo work when the address asks for fewer than 0 steps', async ({ page }) => {
  await page.goto('/index.html?maxUndoHistory=-1')
  await waitForExtensions(page)
  await page.locator('#tools_rect').click()
  await pull(page, [[200, 120], [320, 220]])
  const shape = page.locator('#svgcontent rect')
  await expect(shape).toHaveCount(1)
  await expect(page.locator('#tool_undo')).toHaveJSProperty('disabled', false)
  await page.locator('#tool_undo').click()
  await expect(shape).toHaveCount(0)
  await page.locator('#tool_redo').click()
  await expect(shape).toHaveCount(1)
})
