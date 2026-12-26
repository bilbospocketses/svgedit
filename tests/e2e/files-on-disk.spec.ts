import { test, expect } from './fixtures.js'
import {
  answerDialog, asked, clickMenu, dialogBox, drawing, openFile, pickFile, readFile, saveFile, setPick, settle,
  startEditor, title, waitForWrite, WAYS, writeFile
} from './file-helpers.js'
import type { Way } from './file-helpers.js'
import type { Page } from '@playwright/test'

const LOGO = drawing('<rect id="a" x="50" y="50" width="60" height="40"/><rect id="b" x="200" y="50" width="60" height="40"/>')
const OTHER = drawing('<circle id="c" cx="100" cy="100" r="30"/>')

/** Files that must not open. */
const REFUSED: Record<string, string> = {
  'a picture': '\u0089PNG\r\n\u001a\n\u0000\u0000\u0000\rIHDR',
  'an empty file': '',
  'a web page': '<!DOCTYPE html><html><body><p>Hello</p></body></html>',
  'a file that was cut off': '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><g><rect id="a" x="10"/><circle r="2',
  'an ampersand that is not escaped': drawing('<text x="10" y="50">Salt & pepper</text>'),
  'a missing xlink prefix': drawing('<use xlink:href="#a"/>'),
  'a shape without a drawing around it': '<rect xmlns="http://www.w3.org/2000/svg" id="new" width="50" height="50"/>',
  // The load gets past the parser and fails on the address of the picture.
  'a file that fails half way': drawing('<rect id="new"/><image width="5" height="5" href="data:image/png;svgedit_url=%E0%A4%A;base64,AAAA"/>')
}

/** Everything that an Open which opens nothing has to leave as it is. */
const state = (page: Page) => page.evaluate(() => {
  const { svgCanvas, showSaveWarning } = window.svgEditor
  return {
    drawing: document.getElementById('svgcontent')!.outerHTML,
    undo: svgCanvas.undoMgr.getUndoStackSize(),
    redo: svgCanvas.undoMgr.getRedoStackSize(),
    title: document.querySelector('#title_panel > p')!.textContent,
    changed: showSaveWarning,
    zoom: svgCanvas.getZoom(),
    mode: svgCanvas.getMode(),
    selected: svgCanvas.getSelectedElements().map((element) => element?.id)
  }
})

const select = (page: Page, id: string) => page.evaluate((id) => {
  window.svgEditor.svgCanvas.selectOnly([document.getElementById(id)!], true)
}, id)

/** Opens logo.svg and works on it: one step to undo, one to redo, a zoom and a selection. */
async function workOnLogo (page: Page, way: Way) {
  await openFile(page, way, 'logo.svg', LOGO)
  await select(page, 'a')
  await page.keyboard.press('ArrowRight')
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Control+z')
  await page.evaluate(() => { window.svgEditor.zoomImage(2) })
  await select(page, 'b')
  const before = await state(page)
  expect(before.undo).toBeGreaterThan(0)
  expect(before).toMatchObject({ redo: 1, title: 'logo.svg', changed: true, zoom: 2, selected: ['b'] })
  return before
}

async function drawRect (page: Page) {
  await page.evaluate(() => { window.svgEditor.leftPanel.clickRect() })
  const { x, y } = (await page.locator('#workarea').boundingBox())!
  await page.mouse.move(x + 300, y + 200)
  await page.mouse.down()
  await page.mouse.move(x + 360, y + 260, { steps: 3 })
  await page.mouse.up()
}

type HeldRead = { letGo: () => void, fail: () => void, isReading?: boolean }

/** Draws a rectangle, and waits until the history has it: that is a moment after the button comes up. */
async function drawAndRecord (page: Page) {
  const { undo } = await state(page)
  await drawRect(page)
  await expect.poll(async () => (await state(page)).undo, { message: 'HUNG: the rectangle was never recorded', timeout: 120_000 }).toBe(undo + 1)
}

/** Holds back every read of this file until the page calls `letGo`, or `fail`. */
const holdRead = (page: Page, name: string) => page.evaluate((name) => {
  const w = window as unknown as HeldRead
  const gate = new Promise<void>((resolve, reject) => {
    w.letGo = resolve
    w.fail = () => { reject(new DOMException('The file has gone.', 'NotReadableError')) }
  })
  const { text } = Blob.prototype
  File.prototype.text = async function () {
    if (this.name === name) {
      w.isReading = true
      await gate
    }
    return text.call(this)
  }
}, name)

/** Picks a file whose read does not end before the spec says so. */
async function pickSlowFile (page: Page, way: Way, text = OTHER) {
  await holdRead(page, 'slow.svg')
  await pickFile(page, way, 'slow.svg', text)
  await page.waitForFunction(() => (window as unknown as HeldRead).isReading)
}

const letGo = async (page: Page, end: 'letGo' | 'fail' = 'letGo') => {
  await page.evaluate((end) => { (window as unknown as HeldRead)[end]() }, end)
  await settle(page)
}

for (const way of WAYS) {
  test.describe(`Files on disk, in a browser ${way}`, () => {
    test.beforeEach(async ({ page, baseURL }) => {
      await startEditor(page, way, baseURL!)
    })

    test('closing the Open window without a file changes nothing', async ({ page }) => {
      const before = await workOnLogo(page, way)
      if (way === 'with file handles') {
        await setPick(page, 'open', { error: 'AbortError' })
        await clickMenu(page, 'tool_open')
        await answerDialog(page, 'Ok')
        await expect.poll(async () => (await asked(page)).length, { message: 'HUNG: no second Open window', timeout: 120_000 }).toBe(2)
      } else {
        const chooser = page.waitForEvent('filechooser')
        await clickMenu(page, 'tool_open')
        await answerDialog(page, 'Ok')
        await (await chooser).element().evaluate((input) => input.dispatchEvent(new Event('cancel')))
      }
      await settle(page)
      expect(await state(page)).toEqual(before)
      await expect(dialogBox(page)).toHaveCount(0)

      const saved = await saveFile(page, way, 'logo.svg')
      expect(saved.name).toBe('logo.svg')
      expect(saved.text).toContain('id="a"')
      expect((await asked(page)).filter(({ kind }) => kind === 'save')).toEqual([])
    })

    test('answering No to the question of Open changes nothing', async ({ page }) => {
      const before = await workOnLogo(page, way)
      await clickMenu(page, 'tool_open')
      await answerDialog(page, 'Cancel')
      await settle(page)
      expect(await state(page)).toEqual(before)
      expect((await saveFile(page, way, 'logo.svg')).name).toBe('logo.svg')
    })

    for (const [name, text] of Object.entries(REFUSED)) {
      test(`opening ${name} says so and changes nothing`, async ({ page }) => {
        const before = await workOnLogo(page, way)
        const picked = pickFile(page, way, 'bad.svg', text)
        await answerDialog(page, 'Ok')
        await picked
        await expect(dialogBox(page)).toContainText('Unable to load SVG data')
        expect(await state(page)).toEqual(before)
        await answerDialog(page, 'Ok')

        const saved = await saveFile(page, way, 'logo.svg')
        expect(saved.name).toBe('logo.svg')
        expect(saved.text).toContain('id="a"')
        expect((await asked(page)).filter(({ kind }) => kind === 'save')).toEqual([])
        if (way === 'with file handles') { expect(await readFile(page, 'bad.svg')).toBe(text) }
      })
    }

    test('a file that cannot be read says so and changes nothing', async ({ page }) => {
      const before = await workOnLogo(page, way)
      await page.evaluate(() => {
        File.prototype.text = () => Promise.reject(new DOMException('The file has gone.', 'NotReadableError'))
      })
      const picked = pickFile(page, way, 'bad.svg', OTHER)
      await answerDialog(page, 'Ok')
      await picked
      await expect(dialogBox(page)).toContainText('Unable to load SVG data')
      expect(await state(page)).toEqual(before)
    })

    test('after a good Open there is nothing to undo', async ({ page }) => {
      await workOnLogo(page, way)
      const picked = pickFile(page, way, 'other.svg', OTHER)
      await answerDialog(page, 'Ok')
      await picked
      await expect(title(page)).toHaveText('other.svg')
      const opened = await state(page)
      expect(opened).toMatchObject({ undo: 0, redo: 0, zoom: 1, selected: [] })
      expect(opened.drawing).toContain('id="c"')
      expect(opened.drawing).not.toContain('id="a"')
      await expect(page.locator('#tool_undo')).toHaveJSProperty('disabled', true)
      await expect(page.locator('#tool_redo')).toHaveJSProperty('disabled', true)

      await page.keyboard.press('Control+z')
      expect(await state(page)).toEqual(opened)
      expect((await saveFile(page, way, 'other.svg')).name).toBe('other.svg')
    })

    test('Apply Changes in the source dialog keeps its step to undo', async ({ page }) => {
      await openFile(page, way, 'logo.svg', LOGO)
      await page.locator('#tool_source').click()
      await page.locator('#svg_source_textarea').fill(OTHER)
      await page.locator('#tool_source_save').click()
      await expect(page.locator('#svgcontent #c')).toHaveCount(1)
      expect(await state(page)).toMatchObject({ undo: 1, title: 'logo.svg' })
      await page.locator('#tool_undo').click()
      await expect(page.locator('#svgcontent #a')).toHaveCount(1)
      await expect(page.locator('#svgcontent #c')).toHaveCount(0)
    })

    test('of two files opened at once, the last one picked stays', async ({ page }) => {
      await holdRead(page, 'slow.svg')
      await pickFile(page, way, 'slow.svg', LOGO)
      await openFile(page, way, 'other.svg', OTHER)
      const opened = await state(page)
      await letGo(page)
      expect(await state(page)).toEqual(opened)
      expect((await saveFile(page, way, 'other.svg')).text).toContain('id="c"')
    })

    test('a file that is still being read does not take the place of a new drawing', async ({ page }) => {
      await openFile(page, way, 'logo.svg', LOGO)
      await pickSlowFile(page, way)
      await clickMenu(page, 'tool_clear')
      await answerDialog(page, 'Ok')
      await expect(title(page)).toHaveText('untitled.svg')
      await drawAndRecord(page)
      const drawn = await state(page)
      expect(drawn).toMatchObject({ undo: 1, changed: true, title: 'untitled.svg' })
      await letGo(page)
      await expect(dialogBox(page)).toHaveCount(0)
      expect(await state(page)).toEqual(drawn)

      if (way === 'with file handles') { await setPick(page, 'save', { file: 'fresh.svg' }) }
      const saved = await saveFile(page, way, 'fresh.svg')
      expect(saved.name).toBe(way === 'with file handles' ? 'fresh.svg' : 'untitled.svg')
      expect(saved.text).not.toContain('id="c"')
      if (way === 'with file handles') {
        expect((await asked(page)).at(-1)).toMatchObject({ kind: 'save' })
        expect(await readFile(page, 'slow.svg')).toBe(OTHER)
      }
    })

    for (const answer of ['Cancel', 'Ok'] as const) {
      test(`a file asks before it replaces what was drawn while it was being read, answer ${answer}`, async ({ page }) => {
        await openFile(page, way, 'logo.svg', LOGO)
        await pickSlowFile(page, way)
        await drawAndRecord(page)
        const drawn = await state(page)
        await letGo(page)
        await expect(dialogBox(page)).toContainText('open a new file')
        expect(await state(page)).toEqual(drawn)
        await answerDialog(page, answer)
        await settle(page)
        if (answer === 'Cancel') {
          expect(await state(page)).toEqual(drawn)
          const saved = await saveFile(page, way, 'logo.svg')
          expect(saved.name).toBe('logo.svg')
          expect(saved.text).toContain('id="a"')
        } else {
          await expect(title(page)).toHaveText('slow.svg')
          expect(await state(page)).toMatchObject({ undo: 0, changed: false })
          expect((await saveFile(page, way, 'slow.svg')).text).toContain('id="c"')
        }
      })
    }

    test('a file that takes long to read opens without a question when nothing was drawn', async ({ page }) => {
      await openFile(page, way, 'logo.svg', LOGO)
      await pickSlowFile(page, way)
      await select(page, 'a')
      await letGo(page)
      await expect(title(page)).toHaveText('slow.svg')
      await expect(dialogBox(page)).toHaveCount(0)
      expect(await state(page)).toMatchObject({ undo: 0, changed: false })
    })

    test('a drawing that is loaded while Open asks its question stays, whatever the answer', async ({ page }) => {
      await pickSlowFile(page, way)
      await drawAndRecord(page)
      await letGo(page)
      await expect(dialogBox(page)).toContainText('open a new file')
      await page.evaluate((text) => window.svgEditor.loadFromString(text), LOGO)
      const loaded = await state(page)
      await answerDialog(page, 'Ok')
      await settle(page)
      expect(await state(page)).toEqual(loaded)
      await expect(page.locator('#svgcontent #a')).toHaveCount(1)
    })

    test('a read that fails after another file was opened says nothing', async ({ page }) => {
      await pickSlowFile(page, way)
      await openFile(page, way, 'logo.svg', LOGO)
      const opened = await state(page)
      await letGo(page, 'fail')
      await expect(dialogBox(page)).toHaveCount(0)
      expect(await state(page)).toEqual(opened)
      expect((await saveFile(page, way, 'logo.svg')).text).toContain('id="a"')
    })

    test('a path that is being drawn goes on when the picked file is no drawing', async ({ page }) => {
      await openFile(page, way, 'logo.svg', LOGO)
      await page.locator('#tool_path').click()
      const { x, y } = (await page.locator('#workarea').boundingBox())!
      await page.mouse.click(x + 200, y + 200)
      await page.mouse.click(x + 300, y + 200)
      await pickFile(page, way, 'shape.svg', REFUSED['a shape without a drawing around it']!)
      await expect(dialogBox(page)).toContainText('Unable to load SVG data')
      await answerDialog(page, 'Ok')
      expect(await page.evaluate(() => Boolean(window.svgEditor.svgCanvas.getDrawnPath()))).toBe(true)
      await expect(page.locator('#svgcontent #a')).toHaveCount(1)
      await page.mouse.click(x + 300, y + 300)
      await page.keyboard.press('Enter')
      const drawn = page.locator('#svgcontent path')
      await expect(drawn).toHaveCount(1)
      expect((await drawn.getAttribute('d'))!.match(/[A-Z]/gi)).toHaveLength(3)
    })

    test('a text edit ends when a file is opened', async ({ page }) => {
      await openFile(page, way, 'text.svg', drawing('<text id="t" x="100" y="100" font-size="40">Hello</text>'))
      await page.locator('#t').click()
      await page.locator('#t').dblclick()
      await expect(page.locator('#text')).toBeFocused()
      expect((await state(page)).mode).toBe('textedit')
      await openFile(page, way, 'other.svg', OTHER)
      expect(await state(page)).toMatchObject({ mode: 'select', undo: 0, selected: [] })
      await expect(page.locator('#text_cursor')).toBeHidden()
    })

    test('a path that is being drawn takes nothing out of the file that is opened', async ({ page }) => {
      await page.locator('#tool_path').click()
      const { x, y } = (await page.locator('#workarea').boundingBox())!
      await page.mouse.click(x + 200, y + 200)
      await page.mouse.click(x + 300, y + 200)
      expect(await page.evaluate(() => Boolean(window.svgEditor.svgCanvas.getDrawnPath()))).toBe(true)
      // The shape gets its id from the editor, as the path did.
      await openFile(page, way, 'no-id.svg', drawing('<rect width="50" height="50"/>'))
      // Another tool gives up the path, by that id.
      await page.evaluate(() => { window.svgEditor.leftPanel.clickSelect() })
      await expect(page.locator('#svgcontent rect')).toHaveCount(1)
    })

    test('S does nothing while the source dialog is open', async ({ page }) => {
      await workOnLogo(page, way)
      await page.locator('#tool_source').click()
      await page.locator('#svg_source_textarea').fill(OTHER)
      await page.locator('#svg_source_textarea').evaluate((element) => { (element as HTMLElement).blur() })
      await page.keyboard.press('s')
      await settle(page)
      await expect(dialogBox(page)).toHaveCount(0)
      await expect(page.locator('#svg_source_textarea')).toHaveValue(OTHER)
      await page.locator('#tool_source_save').click()
      await expect(page.locator('#svgcontent #c')).toHaveCount(1)
    })

    for (const [kind, declaration] of [['with', '<?xml version="1.0" encoding="UTF-8"?>\n'], ['without', '']] as const) {
      test(`a file ${kind} an XML declaration is saved letter for letter`, async ({ page }) => {
        const words = 'Grüße, Ωμέγα, Привет, 日本語, العربية, 🎨'
        await openFile(page, way, 'words.svg', declaration + drawing(`<text id="t" x="50" y="50">${words}</text>`))
        const source = await page.evaluate(() => window.svgEditor.svgCanvas.getSvgString())
        expect(source).toContain(words)
        expect((await saveFile(page, way, 'words.svg')).text).toBe('<?xml version="1.0"?>\n' + source)
      })
    }

    test('New asks for a new file at the next Save', async ({ page }) => {
      await openFile(page, way, 'logo.svg', LOGO)
      await clickMenu(page, 'tool_clear')
      await answerDialog(page, 'Ok')
      await expect(title(page)).toHaveText('untitled.svg')
      await drawRect(page)
      if (way === 'with file handles') { await setPick(page, 'save', { file: 'fresh.svg' }) }
      const saved = await saveFile(page, way, 'fresh.svg')
      expect(saved.text).toContain('<rect')
      if (way === 'with file handles') {
        expect((await asked(page)).at(-1)).toMatchObject({ kind: 'save', options: { suggestedName: 'untitled.svg' } })
        expect(await readFile(page, 'logo.svg')).toBe(LOGO)
        await expect(title(page)).toHaveText('fresh.svg')
      } else {
        expect(saved.name).toBe('untitled.svg')
      }
    })

    test('answering No to the question of New keeps the file', async ({ page }) => {
      const before = await workOnLogo(page, way)
      await clickMenu(page, 'tool_clear')
      await answerDialog(page, 'Cancel')
      await settle(page)
      expect(await state(page)).toEqual(before)
      expect((await saveFile(page, way, 'logo.svg')).name).toBe('logo.svg')
      expect((await asked(page)).filter(({ kind }) => kind === 'save')).toEqual([])
    })

    test('a save that fails before there is a file says so', async ({ page }) => {
      const before = await workOnLogo(page, way)
      await page.evaluate(() => { window.svgEditor.svgCanvas.svgCanvasToString = () => { throw new Error('No text') } })
      await clickMenu(page, 'tool_save')
      await expect(dialogBox(page)).toContainText('Unable to save "logo.svg"')
      expect(await state(page)).toEqual({ ...before, selected: [] })
    })
  })
}

test.describe('File handles', () => {
  test.beforeEach(async ({ page, baseURL }) => {
    await startEditor(page, 'with file handles', baseURL!)
  })

  /** Makes every write to a file fail with this error. */
  const refuseWrites = (page: Page, error: string) => page.evaluate((error) => {
    FileSystemFileHandle.prototype.createWritable = () => Promise.reject(new DOMException('No.', error))
  }, error)

  test('Open asks for SVG files only', async ({ page }) => {
    await openFile(page, 'with file handles', 'logo.svg', LOGO)
    expect((await asked(page))[0]!.options.types!.map(({ accept }) => accept)).toEqual([{ 'image/svg+xml': ['.svg'] }])
  })

  test('an Open window that fails says so and changes nothing', async ({ page }) => {
    const before = await workOnLogo(page, 'with file handles')
    await setPick(page, 'open', { error: 'NotAllowedError' })
    await clickMenu(page, 'tool_open')
    await answerDialog(page, 'Ok')
    await expect(dialogBox(page)).toContainText('Unable to load SVG data')
    expect(await state(page)).toEqual(before)
  })

  // A write that the browser's own check of the file stops has the error name of a cancel.
  for (const error of ['NotAllowedError', 'QuotaExceededError', 'AbortError']) {
    test(`a write that fails with ${error} says so, and the drawing stays marked as changed`, async ({ page }) => {
      const before = await workOnLogo(page, 'with file handles')
      await refuseWrites(page, error)
      await clickMenu(page, 'tool_save')
      await expect(dialogBox(page)).toContainText('Unable to save "logo.svg"')
      expect(await state(page)).toEqual({ ...before, selected: [] })
      await answerDialog(page, 'Ok')

      // Save as another file fails too, and logo.svg stays the file of the drawing.
      await setPick(page, 'save', { file: 'copy.svg' })
      await clickMenu(page, 'tool_save_as')
      await expect(dialogBox(page)).toContainText('Unable to save "copy.svg"')
      await expect(title(page)).toHaveText('logo.svg')
      expect((await state(page)).changed).toBe(true)
    })
  }

  test('a Save window that fails says so', async ({ page }) => {
    await workOnLogo(page, 'with file handles')
    await setPick(page, 'save', { error: 'SecurityError' })
    await clickMenu(page, 'tool_save_as')
    await expect(dialogBox(page)).toContainText('Unable to save "logo.svg"')
    expect((await state(page)).changed).toBe(true)
  })

  test('closing the Save window without a file is silent, and the drawing stays marked as changed', async ({ page }) => {
    const before = await workOnLogo(page, 'with file handles')
    await setPick(page, 'save', { error: 'AbortError' })
    await clickMenu(page, 'tool_save_as')
    await expect.poll(async () => (await asked(page)).at(-1)!.kind, { message: 'HUNG: no Save window', timeout: 120_000 }).toBe('save')
    await settle(page)
    await expect(dialogBox(page)).toHaveCount(0)
    expect(await state(page)).toEqual({ ...before, selected: [] })
    // The file of the drawing is still logo.svg.
    await saveFile(page, 'with file handles', 'logo.svg')
    expect((await state(page)).changed).toBe(false)
  })

  test('a file that was deleted is asked for again, under its name', async ({ page }) => {
    await workOnLogo(page, 'with file handles')
    await page.evaluate(async () => { await (await navigator.storage.getDirectory()).removeEntry('logo.svg') })
    await setPick(page, 'save', { error: 'AbortError' })
    await clickMenu(page, 'tool_save')
    await expect.poll(async () => (await asked(page)).at(-1)!.kind, { message: 'HUNG: no Save window', timeout: 120_000 }).toBe('save')
    await settle(page)
    await expect(dialogBox(page)).toHaveCount(0)

    await setPick(page, 'save', { file: 'back.svg' })
    await clickMenu(page, 'tool_save')
    await expect(title(page)).toHaveText('back.svg')
    expect((await asked(page)).at(-1)).toMatchObject({ kind: 'save', options: { suggestedName: 'logo.svg' } })
    expect(await readFile(page, 'back.svg')).toContain('id="a"')
  })

  test('a save that ends after New does not give the old file to the new drawing', async ({ page }) => {
    await workOnLogo(page, 'with file handles')
    await page.evaluate(() => {
      const w = window as unknown as { letGo: () => void, isWriting?: boolean }
      const gate = new Promise<void>((resolve) => { w.letGo = resolve })
      const { createWritable } = FileSystemFileHandle.prototype
      FileSystemFileHandle.prototype.createWritable = async function () {
        w.isWriting = true
        await gate
        return createWritable.call(this)
      }
    })
    await clickMenu(page, 'tool_save')
    await page.waitForFunction(() => (window as unknown as { isWriting?: boolean }).isWriting)
    await clickMenu(page, 'tool_clear')
    await answerDialog(page, 'Ok')
    await drawRect(page)
    await page.evaluate(() => { (window as unknown as { letGo: () => void }).letGo() })
    await waitForWrite(page, 'logo.svg', LOGO)
    await settle(page)
    await expect(title(page)).toHaveText('untitled.svg')

    const logo = await readFile(page, 'logo.svg')
    await setPick(page, 'save', { file: 'fresh.svg' })
    await clickMenu(page, 'tool_save')
    await expect(title(page)).toHaveText('fresh.svg')
    expect(await readFile(page, 'logo.svg')).toBe(logo)
  })

  for (const [name, load] of Object.entries<(page: Page) => Promise<unknown>>({
    loadFromString: (page) => page.evaluate((text) => window.svgEditor.loadFromString(text), OTHER),
    loadFromURL: async (page) => {
      await page.route('**/by-script.svg', (route) => route.fulfill({ contentType: 'image/svg+xml', body: OTHER }))
      await page.evaluate(() => window.svgEditor.loadFromURL(new URL('by-script.svg', location.href).href))
    },
    loadFromDataURI: (page) => page.evaluate((uri) => window.svgEditor.loadFromDataURI(uri), 'data:image/svg+xml,' + encodeURIComponent(OTHER))
  })) {
    test(`a drawing that a script loads with ${name} does not go into the file opened before`, async ({ page }) => {
      await openFile(page, 'with file handles', 'logo.svg', LOGO)
      await load(page)
      await expect(page.locator('#svgcontent #c')).toHaveCount(1)
      await setPick(page, 'save', { file: 'fresh.svg' })
      expect((await saveFile(page, 'with file handles', 'fresh.svg')).text).toContain('id="c"')
      expect((await asked(page)).at(-1)).toMatchObject({ kind: 'save' })
      expect(await readFile(page, 'logo.svg')).toBe(LOGO)
    })
  }

  for (const [name, edit] of Object.entries<(page: Page) => Promise<unknown>>({
    'Apply Changes in the source dialog': async (page) => {
      await page.locator('#tool_source').click()
      await page.locator('#svg_source_textarea').fill(OTHER)
      await page.locator('#tool_source_save').click()
      await expect(page.locator('#svgcontent #c')).toHaveCount(1)
    },
    'Apply Changes, undo and redo': async (page) => {
      await page.locator('#tool_source').click()
      await page.locator('#svg_source_textarea').fill(OTHER)
      await page.locator('#tool_source_save').click()
      await expect(page.locator('#svgcontent #c')).toHaveCount(1)
      await page.locator('#tool_undo').click()
      await page.locator('#tool_redo').click()
      await expect(page.locator('#svgcontent #c')).toHaveCount(1)
    },
    'an import': async (page) => {
      await page.evaluate((text) => { window.svgEditor.svgCanvas.importSvgString(text) }, OTHER)
      await expect(page.locator('#svgcontent use')).toHaveCount(1)
    },
    'a load by script that fails': async (page) => {
      expect(await page.evaluate(() => window.svgEditor.loadFromString('no drawing', { noAlert: true }).then(() => 'loaded', () => 'failed'))).toBe('failed')
    }
  })) {
    test(`${name} leaves the drawing its file`, async ({ page }) => {
      await openFile(page, 'with file handles', 'logo.svg', LOGO)
      await edit(page)
      await saveFile(page, 'with file handles', 'logo.svg')
      expect((await asked(page)).map(({ kind }) => kind)).toEqual(['open'])
    })
  }

  test('a file opened after another is the one that Save writes', async ({ page }) => {
    await writeFile(page, 'logo.svg', LOGO)
    await openFile(page, 'with file handles', 'logo.svg', LOGO)
    await openFile(page, 'with file handles', 'other.svg', OTHER)
    expect((await saveFile(page, 'with file handles', 'other.svg')).text).toContain('id="c"')
    expect(await readFile(page, 'logo.svg')).toBe(LOGO)
  })
})

test.describe('File inputs', () => {
  test.beforeEach(async ({ page, baseURL }) => {
    await startEditor(page, 'without file handles', baseURL!)
  })

  test('Open asks for SVG files only', async ({ page }) => {
    const chooser = page.waitForEvent('filechooser')
    await clickMenu(page, 'tool_open')
    expect(await (await chooser).element().getAttribute('accept')).toBe('image/svg+xml,.svg')
  })

  test('Open works again after a window that was closed without a word', async ({ page }) => {
    const chooser = page.waitForEvent('filechooser')
    await clickMenu(page, 'tool_open')
    await chooser
    await openFile(page, 'without file handles', 'logo.svg', LOGO)
  })

  test('a download that fails says so, and the drawing stays marked as changed', async ({ page }) => {
    await workOnLogo(page, 'without file handles')
    await page.evaluate(() => { URL.createObjectURL = () => { throw new Error('No room') } })
    await clickMenu(page, 'tool_save')
    await expect(dialogBox(page)).toContainText('Unable to save "logo.svg"')
    expect((await state(page)).changed).toBe(true)
  })
})
