import { test, expect } from './fixtures.js'
import {
  answerDialog, asked, clickMenu, dialogBox, drawing, openFile, readFile, saveFile, setPick, settle, setWay,
  startEditor, waitForWrite, writeFile
} from './file-helpers.js'
import { openEmbedHost } from './embed-helpers.js'
import type { FilesWindow } from './file-helpers.js'
import type { Frame, Page } from '@playwright/test'

const WAY = 'with file handles'
const LOGO = drawing(`<rect id="a" x="50" y="50" width="60" height="40"/>
  <text id="t" x="200" y="200" font-size="40">Hello</text>`)

type KeysWindow = Window & { kept: boolean[] }

/** Writes down, for each Ctrl+S or Cmd+S from here on, whether the editor kept it from the browser. */
const watchKey = (page: Page | Frame) => page.evaluate(() => {
  const w = window as unknown as KeysWindow
  w.kept = []
  window.addEventListener('keydown', (e) => {
    if (e.key.toLowerCase() === 's' && (e.ctrlKey || e.metaKey)) { w.kept.push(e.defaultPrevented) }
  }, true)
})
const kept = (page: Page | Frame) => page.evaluate(() => (window as unknown as KeysWindow).kept)

for (const key of ['Control+s', 'Meta+s']) {
  test.describe(`${key} saves the drawing`, () => {
    test.beforeEach(async ({ page, baseURL }) => {
      await startEditor(page, WAY, baseURL!)
      await openFile(page, WAY, 'logo.svg', LOGO)
      await watchKey(page)
    })

    test('with the focus on the page', async ({ page }) => {
      const saved = await saveFile(page, WAY, 'logo.svg', () => page.keyboard.press(key))
      expect(saved.text).toContain('Hello')
      expect(await kept(page)).toEqual([true])
      expect((await asked(page)).map(({ kind }) => kind)).toEqual(['open'])
    })

    test('while a text is typed, and the typing goes on', async ({ page }) => {
      await page.locator('#t').click()
      await page.locator('#t').dblclick()
      await expect(page.locator('#text')).toBeFocused()
      await page.keyboard.press('End')
      await page.keyboard.type(' you')
      const saved = await saveFile(page, WAY, 'logo.svg', () => page.keyboard.press(key))
      expect(saved.text).toContain('Hello you')
      expect(await kept(page)).toEqual([true])

      // N and S are shortcuts everywhere but in a field.
      await page.keyboard.type(' ns')
      await expect(page.locator('#t')).toHaveText('Hello you ns')
      await expect(page.locator('#t')).toHaveCount(1)
      await expect(dialogBox(page)).toHaveCount(0)
      expect(await page.evaluate(() => window.svgEditor.svgCanvas.getMode())).toBe('textedit')
    })

    test('with what was just typed in a field', async ({ page }) => {
      await page.locator('#a').click()
      const field = page.locator('#rect_width input')
      await field.fill('123')
      const saved = await saveFile(page, WAY, 'logo.svg', () => page.keyboard.press(key))
      expect(saved.text).toMatch(/<rect[^>]* width="123"/)
      expect(await kept(page)).toEqual([true])
      await expect(field).toBeFocused()
      await expect(field).toHaveValue('123')
    })

    test('and leaves the cursor and a marked part of a text where they are', async ({ page }) => {
      const field = page.locator('#text')
      const range = () => field.evaluate((input) => {
        const { selectionStart, selectionEnd, selectionDirection } = input as HTMLInputElement
        return [selectionStart, selectionEnd, selectionDirection === 'backward']
      })
      await page.locator('#t').click()
      await page.locator('#t').dblclick()
      await expect(field).toBeFocused()
      await page.keyboard.press('End')
      await page.keyboard.press('ArrowLeft')
      await page.keyboard.press('ArrowLeft')
      expect(await range()).toEqual([3, 3, false])
      const cursor = () => page.locator('#text_cursor').getAttribute('x1')
      const place = await cursor()
      await saveFile(page, WAY, 'logo.svg', () => page.keyboard.press(key))
      expect(await range()).toEqual([3, 3, false])
      expect(await cursor(), 'the drawn cursor').toBe(place)
      await page.keyboard.type('X')
      await expect(page.locator('#t')).toHaveText('HelXlo')

      await page.keyboard.press('Shift+ArrowLeft')
      await page.keyboard.press('Shift+ArrowLeft')
      expect(await range()).toEqual([2, 4, true])
      await saveFile(page, WAY, 'logo.svg', () => page.keyboard.press(key))
      expect(await range()).toEqual([2, 4, true])
      await page.keyboard.type('Y')
      await expect(page.locator('#t')).toHaveText('HeYlo')
    })

    test('and leaves the cursor in a field with words, and a field with a number, without an error', async ({ page }) => {
      const errors: Error[] = []
      page.on('pageerror', (error) => { errors.push(error) })
      await page.locator('#a').click()
      const number = page.locator('#rect_width input')
      await number.focus()
      await saveFile(page, WAY, 'logo.svg', () => page.keyboard.press(key))
      await expect(number).toBeFocused()

      const words = page.locator('#elem_id input')
      await words.fill('shape')
      await words.evaluate((input) => { (input as HTMLInputElement).setSelectionRange(1, 3) })
      await saveFile(page, WAY, 'logo.svg', () => page.keyboard.press(key))
      await expect(words).toBeFocused()
      expect(await words.evaluate((input) => [(input as HTMLInputElement).selectionStart, (input as HTMLInputElement).selectionEnd])).toEqual([1, 3])
      expect(errors).toEqual([])
    })

    test('with the main menu open', async ({ page }) => {
      await page.locator('#main_button').click()
      await expect(page.locator('#tool_save')).toBeVisible()
      await saveFile(page, WAY, 'logo.svg', () => page.keyboard.press(key))
      expect(await kept(page)).toEqual([true])
    })

    test('but does nothing while a dialog is open', async ({ page }) => {
      const dialogs: Record<string, { open: () => Promise<void>, close: () => Promise<void> }> = {
        source: {
          open: () => page.locator('#tool_source').click(),
          close: () => page.locator('#tool_source_cancel').click()
        },
        question: {
          open: () => clickMenu(page, 'tool_clear'),
          close: () => answerDialog(page, 'Cancel')
        },
        export: {
          open: () => clickMenu(page, 'tool_export'),
          close: () => page.keyboard.press('Escape')
        }
      }
      await setPick(page, 'save', { file: 'wrong.svg' })
      for (const [name, { open, close }] of Object.entries(dialogs)) {
        await open()
        await page.waitForFunction(() => [...document.querySelectorAll('*')]
          .some((element) => element.shadowRoot?.querySelector('dialog[open]')))
        await page.keyboard.press(key)
        await page.evaluate(() => {
          let element = document.activeElement
          while (element?.shadowRoot?.activeElement) { element = element.shadowRoot.activeElement }
          ;(element as HTMLElement | null)?.blur()
        })
        await page.keyboard.press(key)
        await settle(page)
        expect(await readFile(page, 'logo.svg'), name).toBe(LOGO)
        await close()
        await page.waitForFunction(() => ![...document.querySelectorAll('*')]
          .some((element) => element.shadowRoot?.querySelector('dialog[open]')))
      }
      expect(await kept(page)).toEqual([true, true, true, true, true, true])
      expect((await asked(page)).map(({ kind }) => kind)).toEqual(['open'])
    })
  })
}

test('holding Ctrl+S down asks for a file once', async ({ page, baseURL }) => {
  await startEditor(page, WAY, baseURL!)
  await watchKey(page)
  await page.evaluate(() => { (window as unknown as FilesWindow).pickToSave = () => new Promise(() => {}) })
  await page.keyboard.down('Control')
  for (let i = 0; i < 3; i++) { await page.keyboard.down('s') }
  await page.keyboard.up('s')
  await page.keyboard.press('s')
  await page.keyboard.up('Control')
  await settle(page)
  expect(await kept(page)).toEqual([true, true, true, true])
  expect((await asked(page)).map(({ kind }) => kind)).toEqual(['save'])
  await expect(dialogBox(page)).toHaveCount(0)
})

test('Ctrl+S saves in the embedded editor', async ({ page, baseURL }) => {
  await setWay(page, WAY, baseURL!)
  await openEmbedHost(page)
  const editor = page.frames().find((frame) => frame.url().includes('embed=1'))!
  await editor.waitForSelector('#tool_save', { state: 'attached' })
  await writeFile(editor, 'embedded.svg', '')
  await setPick(editor, 'save', { file: 'embedded.svg' })
  await watchKey(editor)
  await editor.locator('#svgcanvas').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('Control+s')
  await waitForWrite(editor, 'embedded.svg')
  expect(await readFile(editor, 'embedded.svg')).toContain('<svg')
  expect(await kept(editor)).toEqual([true])
})
