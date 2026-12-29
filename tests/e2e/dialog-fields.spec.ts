import { test, expect } from './fixtures.js'
import { undoSize } from './box-helpers.js'
import { visitAndApproveStorage } from './helpers.js'
import type { Page } from '@playwright/test'

// Each field of the preferences and of the document properties shows what the editor has, whenever the dialog
// opens. What was typed before a Cancel is gone.

const errors: string[] = []

const openMenu = async (page: Page, item: string) => {
  await page.locator('#main_button').click()
  await page.locator(`#${item}`).click()
}

/** What stands in every field of the open dialog, and which of its fields are off or marked as wrong. */
const fields = (page: Page, dialog: string) => page.locator(`#${dialog}`).evaluate((element) => {
  const root = element.shadowRoot!
  const values: Record<string, unknown> = {}
  for (const field of root.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input, select')) {
    values[field.id] = 'checked' in field && ['checkbox', 'radio'].includes(field.type) ? field.checked : field.value
    if (field.disabled) values[`${field.id} is off`] = true
  }
  values.background = root.querySelector('.cur_background')?.getAttribute('data-bg-color') ?? null
  values.marked = root.querySelectorAll('.error').length
  return values
})

/** The settings of the editor that the two dialogs change, and the drawing. */
const settings = (page: Page) => page.evaluate(() => {
  const { configObj, svgCanvas } = window.svgEditor
  const { gridSnapping, snappingStep, gridColor, showRulers, baseUnit } = configObj.curConfig
  return {
    gridSnapping,
    snappingStep,
    gridColor,
    showRulers,
    baseUnit,
    lang: configObj.pref('lang'),
    bkgd_color: configObj.pref('bkgd_color'),
    bkgd_url: configObj.pref('bkgd_url'),
    img_save: configObj.pref('img_save'),
    title: svgCanvas.getDocumentTitle() ?? '',
    size: [svgCanvas.getResolution().w, svgCanvas.getResolution().h],
    file: svgCanvas.getSvgString(),
    alert: Boolean(document.querySelector('se-alert-dialog')?.shadowRoot?.querySelector('dialog[open]'))
  }
})

const PREFERENCES = { dialog: 'se-edit-prefs', item: 'tool_editor_prefs', first: '#lang_select', ok: '#tool_prefs_save', cancel: '#tool_prefs_cancel' }
const PROPERTIES = { dialog: 'se-img-prop', item: 'tool_docprops', first: '#canvas_title', ok: '#tool_docprops_save', cancel: '#tool_docprops_cancel' }
type Dialog = typeof PREFERENCES

const open = async (page: Page, { item, first }: Dialog) => {
  await openMenu(page, item)
  await expect(page.locator(first)).toBeVisible()
}

const LEAVE: Record<string, (page: Page, dialog: Dialog) => Promise<void>> = {
  'its button': (page, { cancel }) => page.locator(cancel).click(),
  Escape: page => page.keyboard.press('Escape')
}

/** Another value for each field, as a person gives it. */
const CHANGES: [string, Dialog, Record<string, (page: Page) => Promise<unknown>>][] = [
  ['the preferences', PREFERENCES, {
    'the language': page => page.locator('#lang_select').selectOption('de'),
    'the background': page => page.locator('.color_block[data-bg-color="#888"]').click(),
    'the address of the background': page => page.locator('#canvas_bg_url').fill('images/logo.svg'),
    'the snapping': page => page.locator('#grid_snapping_on').click(),
    'the step': page => page.locator('#grid_snapping_step').fill('7'),
    'the color of the grid': page => page.locator('#grid_color').fill('#123456'),
    'the rulers': page => page.locator('#show_rulers').click(),
    'the unit': page => page.locator('#base_unit').selectOption('cm')
  }],
  ['the document properties', PROPERTIES, {
    'the title': page => page.locator('#canvas_title').fill('Another title'),
    'the width': page => page.locator('#canvas_width').fill('900'),
    'the height': page => page.locator('#canvas_height').fill('900'),
    'a size from the list': page => page.locator('#resolution').selectOption('800x600'),
    'the size that fits the drawing': page => page.locator('#resolution').selectOption('content'),
    'the images as links': page => page.locator('#image_ref').check(),
    'a width that is refused': async (page) => {
      await page.locator('#canvas_width').fill('abc')
      await page.locator('#tool_docprops_save').click()
      await expect(page.locator('label.error')).toBeVisible()
    }
  }]
]

const DRAWING = '<svg width="641.23" height="479.77" xmlns="http://www.w3.org/2000/svg"><title>My drawing</title><g class="layer"><title>Layer 1</title><rect id="t" x="70" y="70" width="40" height="30" fill="#ff0000"/></g></svg>'

const start = async (page: Page, given: Record<string, unknown> = {}) => {
  await visitAndApproveStorage(page)
  errors.length = 0
  page.on('pageerror', ({ message }) => { errors.push(message) })
  await page.evaluate(([drawing, given]) => {
    const { svgCanvas, configObj, rulers } = window.svgEditor
    if (!svgCanvas.setSvgString(drawing)) throw new Error('the drawing did not open')
    svgCanvas.undoMgr.resetUndoStack()
    window.svgEditor.setConfig(given)
    svgCanvas.setConfig(configObj.curConfig)
    rulers.display(configObj.curConfig.showRulers)
    window.svgEditor.updateCanvas()
  }, [DRAWING, given] as const)
}

/** None of it is what the editor has at first. */
const OTHERS = {
  gridSnapping: true, snappingStep: 2.5, gridColor: '#00ff00', showRulers: false, baseUnit: 'cm', lang: 'fr',
  bkgd_color: '#888', bkgd_url: 'images/logo.svg', img_save: 'ref'
}

for (const [name, dialog, changes] of CHANGES) {
  test.describe(`A canceled entry in ${name}`, () => {
    for (const [what, change] of Object.entries(changes)) {
      for (const [way, leave] of Object.entries(LEAVE)) {
        test(`does not come back: ${what}, left by ${way}`, async ({ page }) => {
          await start(page)
          const before = await settings(page)
          await open(page, dialog)
          const shown = await fields(page, dialog.dialog)
          await change(page)
          expect(await fields(page, dialog.dialog), 'it was changed').not.toEqual(shown)
          await leave(page, dialog)
          await expect(page.locator(dialog.first)).toBeHidden()
          expect(await settings(page), 'after Cancel').toEqual(before)
          await open(page, dialog)
          expect(await fields(page, dialog.dialog), 'opened again').toEqual(shown)
          await page.locator(dialog.ok).click()
          await expect(page.locator(dialog.first)).toBeHidden()
          expect(await settings(page), 'only OK').toEqual(before)
          expect(await undoSize(page), 'undo steps').toBe(0)
          expect(errors).toEqual([])
        })
      }
    }
  })
}

test.describe('The fields', () => {
  for (const [given, name] of [[{}, 'at first'], [OTHERS, 'after a script or the address has set all of them']] as const) {
    test(`show what the editor has ${name}, and only OK changes nothing`, async ({ page }) => {
      await start(page, given)
      const before = await settings(page)
      await open(page, PREFERENCES)
      expect(await fields(page, PREFERENCES.dialog)).toEqual({
        lang_select: before.lang, background: before.bkgd_color, canvas_bg_url: before.bkgd_url, grid_snapping_on: before.gridSnapping,
        grid_snapping_step: String(before.snappingStep), grid_color: before.gridColor, show_rulers: before.showRulers, base_unit: before.baseUnit, marked: 0
      })
      await page.locator(PREFERENCES.ok).click()
      await expect(page.locator(PREFERENCES.first)).toBeHidden()
      expect(await settings(page), 'the preferences').toEqual(before)

      const isCm = before.baseUnit === 'cm'
      await open(page, PROPERTIES)
      expect(await fields(page, PROPERTIES.dialog)).toEqual({
        canvas_title: 'My drawing', canvas_width: isCm ? expect.stringMatching(/^16\.9\d*cm$/) : '641.23', canvas_height: isCm ? expect.stringMatching(/^12\.6\d*cm$/) : '479.77',
        resolution: 'Select predefined:', image_embed: before.img_save !== 'ref', image_ref: before.img_save === 'ref', background: null, marked: 0
      })
      await page.locator(PROPERTIES.ok).click()
      await expect(page.locator(PROPERTIES.first)).toBeHidden()
      expect(await settings(page), 'the document properties').toEqual(before)
      expect(await undoSize(page), 'undo steps').toBe(0)
      expect(errors).toEqual([])
    })
  }

  test('show what was saved with OK, also an address that was taken out', async ({ page }) => {
    await start(page, { bkgd_url: 'images/logo.svg' })
    await open(page, PREFERENCES)
    await page.locator('#canvas_bg_url').fill('')
    await page.locator('#grid_color').fill('#123456')
    await page.locator('#show_rulers').click()
    const typed = await fields(page, PREFERENCES.dialog)
    await page.locator(PREFERENCES.ok).click()
    await expect(page.locator(PREFERENCES.first)).toBeHidden()
    expect(await settings(page)).toMatchObject({ bkgd_url: '', gridColor: '#123456', showRulers: false })
    await open(page, PREFERENCES)
    expect(await fields(page, PREFERENCES.dialog)).toEqual(typed)
    expect(errors).toEqual([])
  })
})

for (const [given, step] of [['2,5', 2.5], ['7', 7], ['abc', 10], ['0', 10], [undefined, 10]] as const) {
  test(`A canvas that a page builds itself with the step ${given} has the step ${step}`, async ({ page }) => {
    await start(page)
    expect(await page.evaluate((given) => {
      const container = document.createElement('div')
      document.body.append(container)
      const { svgCanvas, configObj } = window.svgEditor
      const { snappingStep, ...others } = configObj.curConfig
      const Canvas = svgCanvas.constructor as new (container: HTMLElement, config: object) => typeof svgCanvas
      return new Canvas(container, given === undefined ? others : { ...others, snappingStep: given ?? snappingStep }).getSnappingStep() as unknown
    }, given)).toBe(step)
  })
}
