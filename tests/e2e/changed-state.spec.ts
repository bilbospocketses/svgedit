import { test, expect } from './fixtures.js'
import {
  answerDialog, clickMenu, drawing, openFile, pickFile, readFile, saveFile, settle, setWay, startEditor, title,
  waitForWrite
} from './file-helpers.js'
import { openEmbedHost } from './embed-helpers.js'
import type { Frame, Page } from '@playwright/test'

/** What makes the editor ask before it closes, and what does not. */

const WAY = 'with file handles'
const HTML = '<foreignObject id="html" x="400" y="300" width="120" height="60"><div xmlns="http://www.w3.org/1999/xhtml">Hi</div></foreignObject>'
const FILE = `<svg width="1000" height="700" xmlns="http://www.w3.org/2000/svg">
<g class="layer"><title>Back</title><rect id="z" x="600" y="400" width="60" height="40"/></g>
<g class="layer"><title>Front</title>
<rect id="a" x="50" y="50" width="60" height="40" fill="red"/>
<circle id="b" cx="230" cy="70" r="30"/>
<path id="p" d="M300,40L380,40L380,100Z"/>
<g id="g"><rect id="g1" x="50" y="200" width="60" height="40"/><rect id="g2" x="130" y="200" width="60" height="40"/></g>
<text id="t" x="250" y="230" font-size="40">Hello</text>
${HTML}</g></svg>`

const isChanged = (page: Page | Frame) => page.evaluate(() => window.svgEditor.showSaveWarning)
const undoSize = (page: Page | Frame) => page.evaluate(() => window.svgEditor.svgCanvas.undoMgr.getUndoStackSize())
const shape = (page: Page, id: string) => page.locator(`#svgcontent #${id}`)
const layer = (page: Page, name: string) =>
  page.locator('#layerlist tr.layer', { has: page.locator('td.layername', { hasText: name }) })

async function setField (page: Page, id: string, value: string) {
  const input = page.locator(`#${id} input`)
  await input.fill(value)
  await input.press('Enter')
}

async function answerPrompt (page: Page, text: string) {
  const input = page.locator('se-prompt-dialog input')
  await input.fill(text)
  await input.press('Enter')
}

/** Selects a shape and double-clicks it. Selecting can make the top panel grow, which moves the drawing. */
async function openShape (page: Page, id: string) {
  await shape(page, id).click()
  await shape(page, id).dblclick()
}

async function selectTwo (page: Page) {
  await shape(page, 'a').click()
  await shape(page, 'b').click({ modifiers: ['Shift'] })
}

/** An edit of the kind that has always marked the drawing as changed. */
async function moveShape (page: Page) {
  await shape(page, 'a').click()
  await page.keyboard.press('ArrowRight')
}

async function startEmpty (page: Page, baseURL: string) {
  await startEditor(page, WAY, baseURL)
  await page.locator('div#sidepanel_handle').first().click()
}

/** Closes the page as a user does, and says whether the browser asked first. */
async function closeAsks (page: Page) {
  // A browser asks only on a page that the user has touched.
  await page.locator('#main_button').click()
  const answer = Promise.race([
    page.waitForEvent('dialog').then(async (dialog) => {
      const kind = dialog.type()
      await dialog.dismiss()
      return kind === 'beforeunload'
    }),
    page.waitForEvent('close').then(() => false)
  ])
  await page.close({ runBeforeUnload: true })
  return answer
}

/** What a user can do to a drawing, each with one step to undo. */
const EDITS: Record<string, (page: Page) => Promise<void>> = {
  'Apply Changes in the source dialog': async (page) => {
    await page.locator('#tool_source').click()
    await page.locator('#svg_source_textarea').fill(drawing('<circle id="c" cx="100" cy="100" r="30"/>'))
    await page.locator('#tool_source_save').click()
    await expect(shape(page, 'c')).toHaveCount(1)
  },
  'the width field': async (page) => {
    await shape(page, 'a').click()
    await setField(page, 'rect_width', '77')
    await expect(shape(page, 'a')).toHaveAttribute('width', '77')
  },
  'the position field': async (page) => {
    await shape(page, 'a').click()
    await setField(page, 'selected_x', '77')
    await expect(shape(page, 'a')).toHaveAttribute('x', '77')
  },
  'the opacity field': async (page) => {
    await shape(page, 'a').click()
    await setField(page, 'opacity', '50')
    await expect(shape(page, 'a')).toHaveAttribute('opacity', '0.5')
  },
  'the blur field': async (page) => {
    await shape(page, 'a').click()
    await setField(page, 'blur', '5')
    await expect(shape(page, 'a')).toHaveAttribute('filter', /url/)
  },
  grouping: async (page) => {
    await selectTwo(page)
    await page.locator('#tool_group_elements').click()
    await expect(page.locator('#svgcontent g > #a + #b')).toHaveCount(1)
    await expect(page.locator('#svgcontent g.layer > #a')).toHaveCount(0)
  },
  ungrouping: async (page) => {
    await shape(page, 'g1').click()
    await page.locator('#tool_ungroup').click()
    await expect(shape(page, 'g')).toHaveCount(0)
  },
  'hiding a layer': async (page) => {
    await layer(page, 'Back').locator('td.layervis').click()
    await expect(page.locator('#svgcontent g.layer').first()).toHaveAttribute('display', 'none')
  },
  'moving a layer': async (page) => {
    await layer(page, 'Front').locator('td.layername').click()
    await page.locator('#layer_down').click()
    await expect(page.locator('#svgcontent g.layer').first().locator('#a')).toHaveCount(1)
  },
  'moving a shape to another layer': async (page) => {
    await shape(page, 'a').click()
    await page.locator('#selLayerNames').evaluate((list) => {
      list.dispatchEvent(new CustomEvent('change', { detail: { value: 'Back' } }))
    })
    await answerDialog(page, 'Ok')
    await expect(page.locator('#svgcontent g.layer').first().locator('#a')).toHaveCount(1)
  },
  'renaming a layer': async (page) => {
    await layer(page, 'Front').locator('td.layername').click()
    await page.locator('#layer_rename').click()
    await answerPrompt(page, 'Top')
    await expect(layer(page, 'Top')).toHaveCount(1)
  },
  'a new layer': async (page) => {
    await page.locator('#layer_new').click()
    await answerPrompt(page, 'Third')
    await expect(layer(page, 'Third')).toHaveCount(1)
  },
  'typing into a text': async (page) => {
    await openShape(page, 't')
    await expect(page.locator('#text')).toBeFocused()
    await page.keyboard.type('X')
    await expect(shape(page, 't')).toHaveText(/X/)
  },
  'editing the text of an HTML box': async (page) => {
    await openShape(page, 'html')
    await page.locator('se-foreign-html-dialog [part="editor"]').click()
    await page.keyboard.type('X')
    await page.locator('se-foreign-html-dialog button[value="ok"]').click()
    await expect(shape(page, 'html')).toContainText('X')
  },
  'emptying an HTML box': async (page) => {
    await openShape(page, 'html')
    await page.locator('se-foreign-html-dialog [part="editor"]').click()
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Delete')
    await page.locator('se-foreign-html-dialog button[value="ok"]').click()
    await expect(shape(page, 'html')).toHaveCount(0)
  },
  'the page size': async (page) => {
    await clickMenu(page, 'tool_docprops')
    await page.locator('#canvas_width').fill('900')
    await page.locator('#tool_docprops_save').click()
    await expect(page.locator('#svgcontent')).toHaveAttribute('width', '900')
  },
  'moving a shape': async (page) => {
    await moveShape(page)
    await expect(shape(page, 'a')).toHaveAttribute('x', '51')
  },
  'deleting a shape': async (page) => {
    await shape(page, 'a').click()
    await page.keyboard.press('Delete')
    await expect(shape(page, 'a')).toHaveCount(0)
  },
  'the fill': async (page) => {
    await shape(page, 'a').click()
    await page.locator('#palette').evaluate((palette) => {
      palette.dispatchEvent(new CustomEvent('change', { detail: { picker: 'fill', color: '#00ff00' } }))
    })
    await expect(shape(page, 'a')).toHaveAttribute('fill', '#00ff00')
  }
}

/** What a user can do without touching the drawing. */
const LOOKS: Record<string, (page: Page) => Promise<void>> = {
  'selecting shapes': async (page) => {
    for (const id of ['a', 'b', 'p', 'g1', 't', 'html']) {
      await shape(page, id).click()
      await expect.poll(() => page.evaluate(() => window.svgEditor.svgCanvas.getSelectedElements().length),
        { message: `HUNG: ${id} was never selected`, timeout: 120_000 }).toBe(1)
    }
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Tab')
  },
  zooming: async (page) => {
    await page.locator('#tool_zoom').click()
    await shape(page, 'a').click()
    expect(await page.evaluate(() => window.svgEditor.svgCanvas.getZoom())).not.toBe(1)
    await setField(page, 'zoom', '70')
  },
  'changing the tool': async (page) => {
    for (const key of ['q', 'l', 'p', 'r', 'e', 't', 'z', 'v']) { await page.keyboard.press(key) }
    for (const tool of ['image', 'foreign', 'select']) { await page.locator(`#tool_${tool}`).click() }
  },
  'the preferences': async (page) => {
    await clickMenu(page, 'tool_editor_prefs')
    await page.locator('#canvas_bg_url').fill('images/logo.svg')
    await page.locator('#show_rulers').click()
    await page.locator('#tool_prefs_save').click()
    await expect(page.locator('#rulers')).toBeHidden()
  },
  'the wireframe': async (page) => { await page.locator('#tool_wireframe').click() },
  'choosing another layer': async (page) => {
    await layer(page, 'Back').locator('td.layername').click()
    expect(await page.evaluate(() => window.svgEditor.svgCanvas.getCurrentDrawing().getCurrentLayerName())).toBe('Back')
  },
  'a look at the source': async (page) => {
    await page.locator('#tool_source').click()
    await page.locator('#tool_source_cancel').click()
  },
  'going into a text and out again': async (page) => {
    await openShape(page, 't')
    await expect(page.locator('#text')).toBeFocused()
    await page.keyboard.press('ArrowLeft')
    await page.locator('#tool_select').click()
  },
  'going into a path and out again': async (page) => {
    await shape(page, 'p').click()
    await shape(page, 'p').click()
    expect(await page.evaluate(() => window.svgEditor.svgCanvas.getMode())).toBe('pathedit')
    await page.locator('#tool_select').click()
  },
  'going into a group and out again': async (page) => {
    await openShape(page, 'g1')
    expect(await page.evaluate(() => window.svgEditor.svgCanvas.getCurrentGroup()?.id)).toBe('g')
    await shape(page, 'g2').click()
    await page.locator('#cur_context_panel [data-root]').click()
    expect(await page.evaluate(() => window.svgEditor.svgCanvas.getCurrentGroup())).toBe(null)
  }
}

test.describe('The drawing counts as changed', () => {
  test.beforeEach(async ({ page, baseURL }) => {
    await startEmpty(page, baseURL!)
    await openFile(page, WAY, 'file.svg', FILE)
    expect(await isChanged(page)).toBe(false)
  })

  for (const [name, edit] of Object.entries(EDITS)) {
    test(`after ${name}, and closing asks`, async ({ page }) => {
      await edit(page)
      expect(await isChanged(page)).toBe(true)
      await expect(page.locator('#tool_undo')).toHaveJSProperty('disabled', false)
      expect(await closeAsks(page)).toBe(true)
    })
  }

  test('after more typing into a text that was saved in the middle of it', async ({ page }) => {
    await openShape(page, 't')
    await expect(page.locator('#text')).toBeFocused()
    await page.keyboard.press('End')
    await page.keyboard.type('!')
    await saveFile(page, WAY, 'file.svg', () => page.keyboard.press('Control+s'))
    await expect.poll(() => isChanged(page), { message: 'HUNG: the save never ended', timeout: 120_000 }).toBe(false)
    await expect(page.locator('#text')).toBeFocused()
    await page.keyboard.press('End')
    await page.keyboard.type('?')
    await expect(shape(page, 't')).toHaveText('Hello!?')
    expect(await isChanged(page)).toBe(true)
  })

  test('after an undo and after a redo', async ({ page }) => {
    const eye = layer(page, 'Back').locator('td.layervis')
    await eye.click()
    await eye.click()
    for (const [name, undo, noRedo] of [['undo', 1, false], ['redo', 2, true]] as const) {
      await page.evaluate(() => { window.svgEditor.markSaved() })
      await page.locator(`#tool_${name}`).click()
      expect(await isChanged(page), name).toBe(true)
      expect(await undoSize(page), name).toBe(undo)
      await expect(page.locator('#tool_undo')).toHaveJSProperty('disabled', false)
      await expect(page.locator('#tool_redo')).toHaveJSProperty('disabled', noRedo)
    }
    expect(await closeAsks(page)).toBe(true)
  })

  test('after an edit made while a save is still writing', async ({ page }) => {
    await moveShape(page)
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
    await shape(page, 'b').click()
    await page.keyboard.press('ArrowRight')
    await page.evaluate(() => { (window as unknown as { letGo: () => void }).letGo() })
    await waitForWrite(page, 'file.svg', FILE)
    await settle(page)
    expect(await readFile(page, 'file.svg')).toContain('cx="230"')
    expect(await isChanged(page)).toBe(true)

    expect((await saveFile(page, WAY, 'file.svg')).text).toContain('cx="231"')
    await expect.poll(() => isChanged(page), { message: 'HUNG: the save never ended', timeout: 120_000 }).toBe(false)
  })
})

test.describe('The drawing does not count as changed', () => {
  test.beforeEach(async ({ page, baseURL }) => {
    await startEmpty(page, baseURL!)
  })

  for (const [name, look] of Object.entries(LOOKS)) {
    test(`after ${name}, and closing asks nothing`, async ({ page }) => {
      await openFile(page, WAY, 'file.svg', FILE)
      await look(page)
      expect(await isChanged(page)).toBe(false)
      expect(await undoSize(page)).toBe(0)
      expect(await closeAsks(page)).toBe(false)
    })
  }

  test('after a file was opened over an edited drawing', async ({ page }) => {
    await openFile(page, WAY, 'file.svg', FILE)
    await moveShape(page)
    const picked = pickFile(page, WAY, 'other.svg', drawing('<circle id="c" cx="100" cy="100" r="30"/>'))
    await answerDialog(page, 'Ok')
    await picked
    await expect(title(page)).toHaveText('other.svg')
    expect(await isChanged(page)).toBe(false)
    expect(await closeAsks(page)).toBe(false)
  })

  test('after New over an edited drawing with another page size and zoom', async ({ page }) => {
    await openFile(page, WAY, 'file.svg', FILE)
    await moveShape(page)
    await page.evaluate(() => { window.svgEditor.zoomImage(2) })
    await clickMenu(page, 'tool_clear')
    await answerDialog(page, 'Ok')
    await expect(title(page)).toHaveText('untitled.svg')
    await expect(page.locator('#svgcontent')).toHaveAttribute('width', '640')
    expect(await isChanged(page)).toBe(false)
    expect(await undoSize(page)).toBe(0)
    await expect(page.locator('#tool_undo')).toHaveJSProperty('disabled', true)
    expect(await closeAsks(page)).toBe(false)
  })
})

test('A drawing the editor starts with does not count as changed', async ({ page, baseURL }) => {
  await setWay(page, WAY, baseURL!)
  await page.goto('/index.html?source=' + encodeURIComponent('data:image/svg+xml,' + encodeURIComponent(FILE)))
  await expect(shape(page, 'a')).toHaveCount(1)
  expect(await isChanged(page)).toBe(false)
  await moveShape(page)
  expect(await isChanged(page)).toBe(true)
})

test('A drawing that comes from the page around the editor leaves the mark as it was', async ({ page, baseURL }) => {
  await setWay(page, WAY, baseURL!)
  await openEmbedHost(page)
  const editor = page.frames().find((frame) => frame.url().includes('embed=1'))!
  const load = () => page.evaluate((file) => window.__svgeditEmbed.editor.loadFromString!(file), FILE)
  await load()
  expect(await isChanged(editor)).toBe(false)
  await editor.locator('#svgcontent #a').click()
  await page.keyboard.press('ArrowRight')
  expect(await isChanged(editor)).toBe(true)
  await load()
  expect(await isChanged(editor)).toBe(true)
})
