import { test, expect } from './fixtures.js'
import { answerDialog, clickMenu, dialogBox, drawing, openFile, saveFile, startEditor, title } from './file-helpers.js'
import type { Page } from '@playwright/test'

const WAY = 'with file handles'
const HELLO = '<rect id="r" x="400" y="50" width="60" height="40"/><text id="t" x="100" y="100" font-size="40" fill="green">Hello</text>'
/** Two colored lines, one of them with a line break in the file. */
const LINES = `<text id="t" x="100" y="100" font-size="40"><tspan x="100" y="100" fill="red">First
line</tspan><tspan x="100" y="150" fill="url(#blend)">Second line</tspan></text>`
const BLEND = '<defs><linearGradient id="blend"><stop stop-color="red"/><stop offset="1" stop-color="blue"/></linearGradient></defs>'

/** The shapes, without the styles that only hold the shape of the mouse pointer. */
const shapes = (page: Page) => page.evaluate(() => {
  const copy = document.querySelector('#svgcontent g.layer')!.cloneNode(true) as Element
  copy.querySelectorAll('[style]').forEach((element) => { element.removeAttribute('style') })
  return copy.innerHTML
})

const steps = (page: Page) => page.evaluate(() => {
  const { undoMgr } = window.svgEditor.svgCanvas
  return { undo: undoMgr.getUndoStackSize(), redo: undoMgr.getRedoStackSize() }
})

const isChanged = (page: Page) => page.evaluate(() => window.svgEditor.showSaveWarning)
const mode = (page: Page) => page.evaluate(() => window.svgEditor.svgCanvas.getMode())
const text = (page: Page) => page.locator('#svgcontent #t')

async function open (page: Page, body: string) {
  await openFile(page, WAY, 'text.svg', drawing(body))
}

/**
 * Selects the text, double-clicks it, and puts the cursor at its end. Selecting makes the top panel grow,
 * which moves the drawing under the mouse.
 */
async function startTyping (page: Page) {
  await text(page).click({ position: { x: 20, y: 20 } })
  await text(page).dblclick({ position: { x: 20, y: 20 } })
  await expect(page.locator('#text')).toBeFocused()
  expect(await mode(page)).toBe('textedit')
  await page.keyboard.press('End')
}

/** Clicks an empty place of the page. */
async function clickAway (page: Page) {
  const { x, y } = (await page.locator('#svgcontent #anchor, #svgcontent #r').first().boundingBox())!
  await page.mouse.click(x + 20, y + 200)
  expect(await mode(page)).toBe('select')
}

test.beforeEach(async ({ page, baseURL }) => {
  await startEditor(page, WAY, baseURL!)
})

test('typing into a text is one step, and undo gives the old text back', async ({ page }) => {
  await open(page, HELLO)
  const before = await shapes(page)
  await startTyping(page)
  await page.keyboard.type(' you')
  await expect(text(page)).toHaveText('Hello you')
  await clickAway(page)
  const after = await shapes(page)
  expect(await steps(page)).toEqual({ undo: 1, redo: 0 })

  await page.keyboard.press('Control+z')
  expect(await shapes(page)).toBe(before)
  expect(await steps(page)).toEqual({ undo: 0, redo: 1 })
  await page.keyboard.press('Control+y')
  expect(await shapes(page)).toBe(after)
})

test('undo takes back the typing, not the step before it', async ({ page }) => {
  await open(page, HELLO)
  await page.locator('#svgcontent #r').click()
  await page.keyboard.press('ArrowRight')
  const moved = await shapes(page)
  await startTyping(page)
  await page.keyboard.type('!')
  await clickAway(page)
  await page.keyboard.press('Control+z')
  expect(await shapes(page)).toBe(moved)
})

test('opening another file asks first when only a text was typed into', async ({ page }) => {
  await open(page, HELLO)
  await startTyping(page)
  await page.keyboard.type('!')
  await clickMenu(page, 'tool_open')
  await expect(dialogBox(page)).toContainText('open a new file')
  await answerDialog(page, 'Cancel')
  await expect(title(page)).toHaveText('text.svg')
  await expect(text(page)).toHaveText('Hello!')
})

test('typing twice into the same text is two steps', async ({ page }) => {
  await open(page, HELLO)
  for (const letter of ['1', '2']) {
    await startTyping(page)
    await page.keyboard.type(letter)
    await clickAway(page)
  }
  expect((await steps(page)).undo).toBe(2)
  await page.keyboard.press('Control+z')
  await expect(text(page)).toHaveText('Hello1')
  await page.keyboard.press('Control+z')
  await expect(text(page)).toHaveText('Hello')
})

test('Ctrl+Z while typing gives the old text back and leaves no step', async ({ page }) => {
  await open(page, HELLO)
  const before = await shapes(page)
  await startTyping(page)
  await page.keyboard.type('!')
  expect((await steps(page)).undo).toBe(1)
  await page.keyboard.press('Control+z')
  await expect(text(page)).toHaveText('Hello')
  expect(await steps(page)).toEqual({ undo: 0, redo: 0 })
  await clickAway(page)
  expect(await shapes(page)).toBe(before)
})

test('the Undo button while typing ends the typing and takes it back', async ({ page }) => {
  await open(page, HELLO)
  const before = await shapes(page)
  await startTyping(page)
  await page.keyboard.type(' you')
  await page.locator('#tool_undo').click()
  expect(await shapes(page)).toBe(before)
  expect(await mode(page)).toBe('select')
})

test('typing into a turned text can be undone', async ({ page }) => {
  await open(page, HELLO.replace('<text ', '<text transform="rotate(20 150 100)" '))
  const before = await shapes(page)
  await text(page).click()
  await text(page).dblclick()
  await expect(page.locator('#text')).toBeFocused()
  await page.keyboard.press('End')
  await page.keyboard.type(' you')
  await expect(text(page)).toHaveText('Hello you')
  await clickAway(page)
  expect((await steps(page)).undo).toBe(1)
  await page.keyboard.press('Control+z')
  expect(await shapes(page)).toBe(before)
})

test('the size of a turned text can be undone', async ({ page }) => {
  await open(page, HELLO.replace('<text ', '<text transform="rotate(20 150 100)" '))
  const before = await shapes(page)
  await text(page).click()
  const size = page.locator('#font_size input')
  await size.fill('60')
  await size.press('Enter')
  await expect(text(page)).toHaveAttribute('font-size', '60')
  expect((await steps(page)).undo).toBe(1)
  await page.locator('#tool_undo').click()
  expect(await shapes(page)).toBe(before)
})

test('a new text is one step with its letters', async ({ page }) => {
  await open(page, '<rect id="anchor" x="400" y="50" width="60" height="40"/>')
  const { x, y } = (await page.locator('#svgcontent #anchor').boundingBox())!
  await page.locator('#tool_text').click()
  await page.mouse.click(x - 200, y + 100)
  // The editor puts the keyboard into its field a moment after the click, and selects what is there.
  await expect.poll(() => page.evaluate(() => window.svgEditor.svgCanvas.undoMgr.getUndoStackSize()),
    { message: 'HUNG: the new text was never recorded', timeout: 120_000 }).toBe(1)
  await page.keyboard.type('Hey')
  const created = page.locator('#svgcontent text')
  await expect(created).toHaveText('Hey')
  await clickAway(page)
  expect((await steps(page)).undo).toBe(1)
  await page.keyboard.press('Control+z')
  await expect(created).toHaveCount(0)
  await page.keyboard.press('Control+y')
  await expect(created).toHaveText('Hey')
})

for (const [name, letters] of [['nothing was typed into', ''], ['all the letters were deleted from', 'Hey']] as const) {
  test(`a new text that ${name} leaves no step`, async ({ page }) => {
    await open(page, '<rect id="anchor" x="400" y="50" width="60" height="40"/>')
    await page.locator('#svgcontent #anchor').click()
    await page.keyboard.press('ArrowRight')
    const [before, count] = [await shapes(page), await steps(page)]
    const { x, y } = (await page.locator('#svgcontent #anchor').boundingBox())!
    await page.locator('#tool_text').click()
    await page.mouse.click(x - 200, y + 100)
    await expect.poll(async () => (await steps(page)).undo, { message: 'HUNG: the new text was never recorded', timeout: 120_000 }).toBe(count.undo + 1)
    await expect(page.locator('#text')).toBeFocused()
    if (letters) {
      await page.keyboard.type(letters)
      await expect(page.locator('#svgcontent text')).toHaveText(letters)
      for (const _letter of letters) await page.keyboard.press('Backspace')
    }
    await clickAway(page)
    await expect(page.locator('#svgcontent text')).toHaveCount(0)
    expect(await steps(page)).toEqual({ undo: count.undo, redo: 0 })
    expect(await shapes(page)).toBe(before)
    // Undo takes back the step before the text.
    await page.keyboard.press('Control+z')
    await expect(page.locator('#svgcontent #anchor')).toHaveAttribute('x', '400')
    await expect(page.locator('#svgcontent text')).toHaveCount(0)
  })
}

test('a text that is emptied goes, and one undo brings it back', async ({ page }) => {
  await open(page, HELLO)
  const before = await shapes(page)
  await startTyping(page)
  await page.keyboard.press('Control+a')
  await page.keyboard.press('Delete')
  await clickAway(page)
  await expect(text(page)).toHaveCount(0)
  expect((await steps(page)).undo).toBe(1)
  await page.keyboard.press('Control+z')
  expect(await shapes(page)).toBe(before)
  await page.keyboard.press('Control+y')
  await expect(text(page)).toHaveCount(0)
})

test.describe('a text with colored lines', () => {
  test.beforeEach(async ({ page }) => {
    await open(page, `<rect id="r" x="400" y="150" width="60" height="40"/>${BLEND}${LINES}`)
    expect((await text(page).textContent())!).toContain('\n')
  })

  test('comes back whole after typing one letter and undo', async ({ page }) => {
    const before = await shapes(page)
    await startTyping(page)
    await page.keyboard.type('Z')
    await expect(text(page)).toHaveText(/Second lineZ$/)
    await clickAway(page)
    const after = await shapes(page)
    for (let round = 0; round < 2; round++) {
      expect((await steps(page)).undo).toBe(1)
      await page.keyboard.press('Control+z')
      expect(await shapes(page)).toBe(before)
      await page.keyboard.press('Control+y')
      expect(await shapes(page)).toBe(after)
    }
  })

  test('comes back whole with Ctrl+Z while typing', async ({ page }) => {
    const before = await shapes(page)
    await startTyping(page)
    await page.keyboard.type('Z')
    await expect(text(page).locator('tspan')).toHaveCount(0)
    await page.keyboard.press('Control+z')
    await expect(text(page).locator('tspan')).toHaveCount(2)
    expect(await steps(page)).toEqual({ undo: 0, redo: 0 })
    await clickAway(page)
    expect(await shapes(page)).toBe(before)
  })

  test('comes back with its gradient after a save', async ({ page }) => {
    await startTyping(page)
    await page.keyboard.type('Z')
    await clickAway(page)
    expect((await saveFile(page, WAY, 'text.svg')).text).not.toContain('blend')
    await page.keyboard.press('Control+z')
    await expect(text(page).locator('tspan').nth(1)).toHaveAttribute('fill', 'url(#blend)')
    await expect(page.locator('#svgcontent #blend')).toHaveCount(1)
  })

  test('comes back with its gradient with Ctrl+Z while typing, after a save', async ({ page }) => {
    await startTyping(page)
    await page.keyboard.type('Z')
    expect((await saveFile(page, WAY, 'text.svg', () => page.keyboard.press('Control+s'))).text).not.toContain('blend')
    await expect(page.locator('#text')).toBeFocused()
    await page.keyboard.press('Control+z')
    await expect(text(page).locator('tspan').nth(1)).toHaveAttribute('fill', 'url(#blend)')
    await expect(page.locator('#svgcontent #blend')).toHaveCount(1)
  })

  test('is left alone by keys that type nothing', async ({ page }) => {
    const before = await shapes(page)
    await startTyping(page)
    expect(await shapes(page)).toBe(before)
    for (const key of ['Shift', 'ArrowLeft', 'Shift+ArrowLeft', 'Home', 'ArrowRight', 'Control', 'End']) {
      await page.keyboard.press(key)
      expect(await shapes(page), key).toBe(before)
    }
    await clickAway(page)
    expect(await steps(page)).toEqual({ undo: 0, redo: 0 })
    expect(await isChanged(page)).toBe(false)
  })
})
