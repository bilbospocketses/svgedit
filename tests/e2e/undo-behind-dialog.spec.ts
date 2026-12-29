import { test, expect } from './fixtures.js'
import { setSnapping, undoSize } from './box-helpers.js'
import { openDrawing, pull } from './draw-helpers.js'
import { clickMenu, startEditor } from './file-helpers.js'
import type { Page } from '@playwright/test'

// While a dialog is open, Undo and Redo do nothing. What is typed there belongs to the drawing as it is.

const saved = (page: Page) => page.evaluate(() => window.svgEditor.svgCanvas.getSvgString())
const history = (page: Page) => page.evaluate(() => {
  const { undoMgr } = window.svgEditor.svgCanvas
  return [undoMgr.getUndoStackSize(), undoMgr.getRedoStackSize()]
})
const openDialogs = (page: Page) => page.evaluate(() =>
  [...document.querySelectorAll('*')].filter(element => element.shadowRoot?.querySelector('dialog[open]')).map(({ localName }) => localName))

const DIALOGS: Record<string, (page: Page) => Promise<unknown>> = {
  'the source dialog': page => page.locator('#tool_source').click(),
  'the dialog for an HTML box': async (page) => {
    await page.locator('#tool_foreign').click()
    await pull(page, [[300, 100], [420, 180]])
  },
  'the document properties': page => clickMenu(page, 'tool_docprops'),
  'the preferences': page => clickMenu(page, 'tool_editor_prefs'),
  'the export dialog': page => clickMenu(page, 'tool_export'),
  'a question of the editor': page => page.evaluate(() => { void (window as unknown as { sePrompt: (text: string, value: string) => Promise<unknown> }).sePrompt('Name?', 'One') })
}

for (const [name, open] of Object.entries(DIALOGS)) {
  test(`Undo and Redo do nothing behind ${name}, wherever the focus is`, async ({ page, baseURL }) => {
    await startEditor(page, 'without file handles', baseURL!)
    await setSnapping(page, false)
    await openDrawing(page, '<rect id="a" x="60" y="160" width="60" height="40" fill="#aa0000"/>')
    await page.evaluate(() => {
      const { svgCanvas } = window.svgEditor
      for (const color of ['#00aa00', '#0000aa', '#aaaa00']) svgCanvas.changeSelectedAttribute('fill', color, [document.getElementById('a')!])
      svgCanvas.undoMgr.undo()
    })
    const file = await saved(page)
    await open(page)
    await expect.poll(async () => (await openDialogs(page)).length, { message: 'HUNG: no dialog has opened', timeout: 120_000 }).toBe(1)
    const dialogs = await openDialogs(page)
    const steps = await history(page)
    expect(steps).toEqual([2, 1])
    // With the focus in the dialog, and then with none: a script can take it away.
    for (const focus of ['in the dialog', 'nowhere']) {
      if (focus === 'nowhere') {
        await page.evaluate(() => {
          let element = document.activeElement
          while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement
          ;(element as HTMLElement | null)?.blur()
        })
      }
      for (const key of ['Control+z', 'Control+y']) {
        await page.keyboard.press(key)
        expect(await history(page), `${key}, the focus is ${focus}`).toEqual(steps)
      }
    }
    for (const id of ['tool_undo', 'tool_redo']) {
      await page.evaluate((id) => { document.getElementById(id)!.click() }, id)
      expect(await history(page), id).toEqual(steps)
    }
    expect(await openDialogs(page), 'the dialog').toEqual(dialogs)
    await expect(page.locator('#a')).toHaveAttribute('fill', '#0000aa')

    await page.keyboard.press('Escape')
    await expect.poll(async () => (await openDialogs(page)).length, { message: 'HUNG: the dialog has not closed', timeout: 120_000 }).toBe(0)
    // The empty HTML box goes when its dialog has closed.
    await expect.poll(() => saved(page), { message: 'HUNG: never the drawing from before the dialog', timeout: 120_000 }).toBe(file)
    await page.locator('#tool_undo').click()
    await expect(page.locator('#a')).toHaveAttribute('fill', '#00aa00')
    expect(await undoSize(page), 'Undo works again').toBe(1)
  })
}
