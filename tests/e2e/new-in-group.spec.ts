import { test, expect } from './fixtures.js'
import { setSnapping } from './box-helpers.js'
import { answerDialog, clickMenu, drawing, startEditor } from './file-helpers.js'
import { drawRect, enterGroup, middleOf, place } from './group-helpers.js'
import { redo, undo } from './outlines.js'
import type { Page } from '@playwright/test'

// While a person works inside a group, what they draw or import goes into that group. When the group
// leaves the drawing they are out of it, or their work would go with it.

const GROUP = '<g id="g"><rect id="a" x="200" y="150" width="100" height="40" fill="#ff0000"/><rect id="b" x="330" y="160" width="60" height="60" fill="#0000ff"/></g>'
const PLAIN = '<rect id="c" x="20" y="20" width="50" height="50" fill="#00aa00"/>'

const open = (page: Page, body: string) => page.evaluate((source) => {
  if (!window.svgEditor.svgCanvas.setSvgString(source)) throw new Error('the drawing did not open')
  window.svgEditor.svgCanvas.undoMgr.resetUndoStack()
  window.svgEditor.updateCanvas()
}, drawing(body))

async function clickNew (page: Page) {
  await clickMenu(page, 'tool_clear')
  await answerDialog(page, 'Ok')
  await page.waitForFunction(() => document.querySelector('#title_panel > p')!.textContent === 'untitled.svg' &&
    !document.querySelector('#svgcontent rect'))
}

/** Imports a drawing with one circle, and waits until the editor is done with it. */
async function importCircle (page: Page) {
  const chooser = page.waitForEvent('filechooser')
  await clickMenu(page, 'tool_import')
  const files = await chooser
  await page.evaluate(() => {
    const status = document.getElementById('se-status-dialog')!
    const w = window as unknown as { imported: Promise<void> }
    w.imported = new Promise((resolve) => {
      new MutationObserver(() => { if (status.getAttribute('close') === 'true') resolve() }).observe(status, { attributes: true })
    })
  })
  await files.setFiles({
    name: 'circle.svg',
    mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50"><circle cx="25" cy="25" r="20"/></svg>')
  })
  await page.evaluate(() => (window as unknown as { imported: Promise<void> }).imported)
}

const saved = (page: Page) => page.evaluate(() => window.svgEditor.svgCanvas.getSvgString())
const drawn = (page: Page, selector: string) => page.locator(`#svgcontent ${selector}`).count()

test.describe('Leaving a group that is no longer there', () => {
  test.beforeEach(async ({ page, baseURL }) => {
    await startEditor(page, 'without file handles', baseURL!)
    await setSnapping(page, false)
    await open(page, GROUP + PLAIN)
  })

  test('New leaves the group', async ({ page }) => {
    await enterGroup(page, 'a')
    await clickNew(page)
    expect(await place(page)).toEqual({ isInGroup: false, isDrawn: true, panel: false })
  })

  test('an import after New, from inside a group, is in the drawing and is saved', async ({ page }) => {
    await enterGroup(page, 'a')
    await clickNew(page)
    await importCircle(page)
    expect(await drawn(page, 'use')).toBe(1)
    expect(await saved(page)).toContain('<use ')
  })

  test('a shape drawn after New, from inside a group, is in the drawing and is saved', async ({ page }) => {
    await enterGroup(page, 'a')
    await clickNew(page)
    await drawRect(page)
    expect(await drawn(page, 'g.layer > rect')).toBe(1)
    expect(await saved(page)).toContain('<rect ')
  })

  test('an undo that takes the group away leaves it', async ({ page }) => {
    await open(page, PLAIN + '<rect id="a" x="200" y="150" width="100" height="40"/><rect id="b" x="330" y="160" width="60" height="60"/>')
    await page.evaluate(() => {
      const { svgCanvas } = window.svgEditor
      svgCanvas.selectOnly([document.getElementById('a')!, document.getElementById('b')!], true)
      svgCanvas.groupSelectedElements()
    })
    await enterGroup(page, 'a')
    await undo(page)
    expect(await place(page)).toEqual({ isInGroup: false, isDrawn: true, panel: false })
    await drawRect(page)
    expect(await drawn(page, 'g.layer > rect')).toBe(4)
  })

  test('a redo that takes the group away leaves it', async ({ page }) => {
    await page.evaluate(() => {
      const { svgCanvas } = window.svgEditor
      svgCanvas.selectOnly([document.getElementById('g')!], true)
      svgCanvas.deleteSelectedElements()
    })
    await undo(page)
    await enterGroup(page, 'a')
    await redo(page)
    expect(await place(page)).toEqual({ isInGroup: false, isDrawn: true, panel: false })
    await drawRect(page)
    expect(await drawn(page, 'g.layer > rect')).toBe(2)
    expect(await saved(page)).toContain('id="c"')
  })

  // A link goes with its only shape, and a link is taken off by ungrouping it.
  const LINK = (body: string) => `<a id="l" href="https://example.org/">${body}</a>`
  const A = '<rect id="a" x="200" y="150" width="100" height="40" fill="#ff0000"/>'
  const TWO = '<g id="k"><rect id="d" x="330" y="160" width="30" height="60" fill="#0000ff"/><rect id="e" x="370" y="160" width="30" height="60" fill="#0000ff"/></g>'
  for (const [name, body, inside, button, left] of [
    ['deleting the only shape of a link', LINK(A), 'a', '#tool_delete', 1],
    ['ungrouping inside a link', LINK(A + TWO), 'd', '#tool_ungroup', 2]
  ] as const) {
    test(`${name} leaves the link, and the next shape is in the drawing and is saved`, async ({ page }) => {
      await open(page, body + PLAIN)
      const before = await saved(page)
      await enterGroup(page, inside)
      await page.mouse.click(...await middleOf(page, `#${inside}`))
      await page.locator(button).click()
      expect(await drawn(page, '#l')).toBe(0)
      expect(await place(page)).toEqual({ isInGroup: false, isDrawn: true, panel: false })
      expect(await page.locator('#c').getAttribute('opacity'), 'the shapes around it').toBeNull()
      await drawRect(page)
      expect(await drawn(page, 'g.layer > rect'), 'drawn').toBe(left + 1)
      expect((await saved(page)).match(/<rect /g), 'saved').toHaveLength(inside === 'a' ? 2 : 5)

      await undo(page, 2)
      expect(await saved(page), 'undo').toBe(before)
      await redo(page)
      await drawRect(page)
      expect(await drawn(page, 'g.layer > rect'), 'drawn after redo').toBe(left + 1)
    })
  }

  test('an undo inside a group reaches the shapes around it', async ({ page }) => {
    // They are shown weaker while a group is open, and get their own look back when it is left.
    await page.evaluate(() => { window.svgEditor.svgCanvas.changeSelectedAttribute('opacity', 0.5, [document.getElementById('c')!]) })
    await enterGroup(page, 'a')
    await undo(page)
    await page.evaluate(() => { window.svgEditor.svgCanvas.leaveContext() })
    expect(await page.locator('#c').getAttribute('opacity')).toBeNull()
    await redo(page)
    expect(await page.locator('#c').getAttribute('opacity')).toBe('0.5')
  })

  test('an import inside a group goes into the group', async ({ page }) => {
    await enterGroup(page, 'a')
    await importCircle(page)
    expect(await drawn(page, '#g > use')).toBe(1)
    expect(await saved(page)).toContain('<use ')
  })

  test('an import after New, from outside any group, is in the drawing', async ({ page }) => {
    await clickNew(page)
    await importCircle(page)
    expect(await drawn(page, 'g.layer > use')).toBe(1)
  })
})
