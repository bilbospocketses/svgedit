import { writeFile } from 'node:fs/promises'
import { test, expect } from './fixtures.js'
import { clickMenu, dialogBox, drawing, settle, startEditor } from './file-helpers.js'
import type { Page } from '@playwright/test'

// Import SVG in the menu, with files on the disk: the window that says it is loading, and what a file says that
// cannot be imported.

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP4z8AARAwQCgAf7gP9i18U1AAAAABJRU5ErkJggg==', 'base64')
const SVG = drawing('<circle cx="100" cy="100" r="30"/>')

/** Files that must not get in, with what they say. */
const REFUSED: Record<string, { name: string, content: string, says: string }> = {
  'a text file': { name: 'note.txt', content: 'Hello', says: 'Only images can be imported, such as SVG, PNG or JPEG files.' },
  'an SVG file that was cut off': { name: 'cut.svg', content: SVG.slice(0, -20), says: 'Error: Unable to load SVG data' },
  'an empty SVG file': { name: 'empty.svg', content: '', says: 'Error: Unable to load SVG data' },
  'a picture that is none': { name: 'broken.png', content: 'Hello', says: 'This image cannot be read, so it was not imported.' }
}

/** Damaged SVG files. None of them has anything to import. */
const DAMAGED: Record<string, string> = {
  'cut off in the middle': SVG.slice(0, SVG.indexOf('r="30"')),
  'without its end tag': SVG.slice(0, SVG.indexOf('</svg>')),
  empty: '',
  'plain text': 'this is no drawing',
  'a web page': '<html xmlns="http://www.w3.org/1999/xhtml"><body><p>Not found</p></body></html>'
}

type Watched = Window & { seen: string[], letGo: () => void, isRead: Promise<void> }

let errors: string[]

test.beforeEach(async ({ page, baseURL }) => {
  await startEditor(page, 'without file handles', baseURL!)
  // Only then does the editor hear the keys.
  await page.waitForFunction(() => window.svgEditor.extensionsAdded)
  errors = []
  page.on('pageerror', ({ message }) => { errors.push(message) })
  await page.evaluate(() => {
    const { svgCanvas } = window.svgEditor
    svgCanvas.selectOnly([svgCanvas.addSVGElementsFromJson({ element: 'rect', attr: { id: 'mine', x: 10, y: 10, width: 40, height: 30 } })], true)
    // What the window that says it is loading does.
    const w = window as unknown as Watched
    w.seen = []
    new MutationObserver((changes) => {
      for (const { oldValue } of changes) w.seen.push(oldValue === null ? 'opens' : 'closes')
    }).observe(document.getElementById('se-status-dialog')!.shadowRoot!, { subtree: true, attributeOldValue: true, attributeFilter: ['open'] })
  })
})

const loading = (page: Page) => page.locator('se-status-dialog dialog')
const seen = (page: Page) => page.evaluate(() => (window as unknown as Watched).seen)
const state = (page: Page) => page.evaluate(() => ({
  drawing: document.getElementById('svgcontent')!.innerHTML,
  steps: [window.svgEditor.svgCanvas.undoMgr.getUndoStackSize(), window.svgEditor.svgCanvas.undoMgr.getRedoStackSize()],
  selected: window.svgEditor.svgCanvas.getSelectedElements().map((element) => element?.id)
}))

/** Presses Import SVG and picks this file of the disk. The browser tells its type by its name. */
async function importFile (page: Page, name: string, content: string | Buffer) {
  const path = test.info().outputPath(name)
  await writeFile(path, content)
  const chooser = page.waitForEvent('filechooser')
  await clickMenu(page, 'tool_import')
  await (await chooser).setFiles(path)
}

for (const [name, content, shape] of [['shapes.svg', SVG, 'use'], ['dots.png', PNG, 'image']] as const) {
  test(`${name} gets in, and the window opens and closes with it, each time`, async ({ page }) => {
    for (const times of [1, 2]) {
      await importFile(page, name, content)
      await expect(page.locator(`#svgcontent ${shape}`)).toHaveCount(times)
      await settle(page)
      expect(await seen(page), 'the window').toEqual(Array.from({ length: times }, () => ['opens', 'closes']).flat())
      await expect(loading(page)).toBeHidden()
    }
    await expect(dialogBox(page)).toHaveCount(0)
    expect(errors).toEqual([])
  })
}

for (const [what, { name, content, says }] of Object.entries(REFUSED)) {
  test(`${what} says why it does not get in, each time, and changes nothing`, async ({ page }) => {
    const before = await state(page)
    for (const time of ['first', 'second']) {
      await importFile(page, name, content)
      await expect(dialogBox(page), time).toContainText(says)
      await expect(loading(page)).toBeHidden()
      await dialogBox(page).getByRole('button', { name: 'Ok' }).click()
      await expect(dialogBox(page)).toHaveCount(0)
      expect(await state(page), time).toEqual(before)
    }
    const seenNow = await seen(page)
    // Nothing is loaded from a file that is no image.
    expect(seenNow, 'the window').toEqual(name === 'note.txt' ? [] : ['opens', 'closes', 'opens', 'closes'])
    expect(errors).toEqual([])
  })
}

for (const [what, content] of Object.entries(DAMAGED)) {
  test(`a damaged SVG file, ${what}, leaves the drawing, the selection and the undo steps as they are`, async ({ page }) => {
    // A step to undo and one to redo.
    for (const key of ['ArrowRight', 'ArrowDown', 'Control+z']) await page.keyboard.press(key)
    // Undo has dropped the selection.
    await page.locator('#mine').click()
    const before = await state(page)
    expect(before).toMatchObject({ steps: [1, 1], selected: ['mine'] })
    await page.evaluate(() => {
      const w = window as unknown as Watched
      const { readAsText } = FileReader.prototype
      w.isRead = new Promise((resolve) => {
        FileReader.prototype.readAsText = function (file) {
          // The editor's own listener is there by now, so it is done when this one is asked.
          this.addEventListener('loadend', () => { resolve() })
          readAsText.call(this, file)
        }
      })
    })
    await importFile(page, 'damaged.svg', content)
    await page.evaluate(() => (window as unknown as Watched).isRead)
    expect(await state(page)).toEqual(before)
    await expect(dialogBox(page)).toContainText('Error: Unable to load SVG data')
    expect(errors).toEqual([])
  })
}

for (const [name, content, shape] of [['shapes.svg', SVG, 'use'], ['dots.png', PNG, 'image']] as const) {
  test(`${name} takes the selection, and the shape that was selected before stays where it is`, async ({ page }) => {
    await importFile(page, name, content)
    await expect(page.locator(`#svgcontent ${shape}`)).toHaveCount(1)
    await expect(loading(page)).toBeHidden()
    const { selected, mine } = await page.evaluate(() => ({
      selected: window.svgEditor.svgCanvas.getSelectedElements().map((element) => element?.localName),
      mine: ['x', 'y', 'transform'].map((name) => document.getElementById('mine')!.getAttribute(name))
    }))
    expect(selected).toEqual([shape])
    expect(mine).toEqual(['10', '10', null])
    if (shape === 'image') {
      // Half of its 2 px to each side of the middle of the page.
      await expect(page.locator('#svgcontent image')).toHaveAttribute('x', '319')
      await expect(page.locator('#svgcontent image')).toHaveAttribute('y', '239')
    }
  })
}

test('the window stays closed when it is closed by hand before the file is in', async ({ page }) => {
  await page.evaluate(() => {
    const w = window as unknown as Watched
    const gate = new Promise<void>((resolve) => { w.letGo = resolve })
    const { readAsText } = FileReader.prototype
    FileReader.prototype.readAsText = function (file) { void gate.then(() => { readAsText.call(this, file) }) }
  })
  await importFile(page, 'shapes.svg', SVG)
  await expect(loading(page)).toBeVisible()
  await expect(loading(page)).toContainText('Loading image, please wait...')
  await page.keyboard.press('Escape')
  await expect(loading(page)).toBeHidden()
  await page.evaluate(() => { (window as unknown as Watched).letGo() })
  await expect(page.locator('#svgcontent use')).toHaveCount(1)
  await settle(page)
  await expect(loading(page)).toBeHidden()
  expect(await seen(page)).toEqual(['opens', 'closes'])
  expect(errors).toEqual([])
})
