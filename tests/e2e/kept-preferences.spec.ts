import { test, expect } from './fixtures.js'
import { answerDialog, clickMenu } from './file-helpers.js'
import type { Page } from '@playwright/test'

// What a person chooses in the preferences window for the grid, the unit and the rulers: it works at once, and
// it is there again at the next start when the browser may store it. And what the address says about these settings.

/** The fields of the window, as a person sees them. */
interface Fields { snapping: boolean, step: string, color: string, rulers: boolean, unit: string }

const AT_FIRST: Fields = { snapping: false, step: '10', color: '#000', rulers: true, unit: 'px' }
const OTHERS: Fields = { snapping: true, step: '2.5', color: '#00aa00', rulers: false, unit: 'cm' }

const allowStorage = (page: Page, baseURL: string) =>
  page.context().addCookies([{ name: 'svgeditstore', value: 'prefsOnly', url: baseURL }])

/** Waits for an editor that hears when its page is left. */
const ready = (page: Page) => page.waitForFunction(() => window.svgEditor?.extensionsAdded && window.svgEditor.isReady)

async function open (page: Page, address = '/index.html') {
  await page.goto(address)
  await ready(page)
}

/** Leaves the page, which is when the editor stores the preferences, and starts it again. */
async function reload (page: Page) {
  await page.reload()
  await ready(page)
}

/** Reads the fields of the window, and leaves it with Cancel. */
async function readFields (page: Page): Promise<Fields> {
  await clickMenu(page, 'tool_editor_prefs')
  const fields = {
    snapping: await page.locator('#grid_snapping_on').isChecked(),
    step: await page.locator('#grid_snapping_step').inputValue(),
    color: await page.locator('#grid_color').inputValue(),
    rulers: await page.locator('#show_rulers').isChecked(),
    unit: await page.locator('#base_unit').inputValue()
  }
  await page.locator('#tool_prefs_cancel').click()
  await expect(page.locator('#grid_color')).toBeHidden()
  return fields
}

/** Changes only these fields of the window, and presses OK. */
async function choose (page: Page, { snapping, step, color, rulers, unit }: Partial<Fields>) {
  await clickMenu(page, 'tool_editor_prefs')
  if (snapping !== undefined) await page.locator('#grid_snapping_on').setChecked(snapping)
  if (step !== undefined) await page.locator('#grid_snapping_step').fill(step)
  if (color !== undefined) await page.locator('#grid_color').fill(color)
  if (rulers !== undefined) await page.locator('#show_rulers').setChecked(rulers)
  if (unit !== undefined) await page.locator('#base_unit').selectOption(unit)
  await page.locator('#tool_prefs_save').click()
  await expect(page.locator('#grid_color')).toBeHidden()
}

const RULERS = ['#ruler_x', '#ruler_y', '#ruler_corner']

async function expectRulers (page: Page, areThere: boolean) {
  for (const ruler of RULERS) await expect(page.locator(ruler)).toBeVisible({ visible: areThere })
}

async function zoomTo (page: Page, percent: number) {
  const field = page.locator('#zoom').locator('input')
  await field.click({ clickCount: 3 })
  await page.keyboard.type(String(percent))
  await page.keyboard.press('Enter')
  await expect.poll(() => page.evaluate(() => window.svgEditor.svgCanvas.getZoom()),
    { message: 'HUNG: the zoom never changed', timeout: 120_000 }).toBeCloseTo(percent / 100, 6)
}

/** The picture of both rulers, and how far each is moved along. */
const rulerLook = (page: Page) => page.evaluate(() => ['ruler_x', 'ruler_y'].map((id) => {
  const ruler = document.getElementById(id)!
  return { pictures: [...ruler.querySelectorAll('canvas')].map(canvas => canvas.toDataURL()), at: [ruler.scrollLeft, ruler.scrollTop] }
}))

test.describe('The rulers', () => {
  test.beforeEach(async ({ page, baseURL }) => {
    await allowStorage(page, baseURL!)
    await open(page)
  })

  test('are gone when they are switched off, and a zoom does not bring them back', async ({ page }) => {
    await expectRulers(page, true)
    await choose(page, { rulers: false })
    await expectRulers(page, false)
    await zoomTo(page, 200)
    await expectRulers(page, false)
  })

  test('are there when they are switched on again, with the numbers of the zoom of now', async ({ page }) => {
    const before = await rulerLook(page)
    await choose(page, { rulers: false })
    await expectRulers(page, false)
    await zoomTo(page, 200)
    await choose(page, { rulers: true })
    await expectRulers(page, true)
    const look = await rulerLook(page)
    expect(look).not.toEqual(before)
    expect(look.map(({ at }) => at)).toEqual(await page.locator('#workarea').evaluate(({ scrollLeft, scrollTop }) => [[scrollLeft, 0], [0, scrollTop]]))
    await page.evaluate(() => { window.svgEditor.rulers.updateRulers() })
    expect(look, 'as they are drawn for this zoom').toEqual(await rulerLook(page))
  })
})

test('The grid, the unit and the rulers are as they were chosen after a reload', async ({ page, baseURL }) => {
  await allowStorage(page, baseURL!)
  await open(page)
  expect(await readFields(page)).toEqual(AT_FIRST)

  await choose(page, OTHERS)
  await reload(page)
  expect(await readFields(page)).toEqual(OTHERS)
  await expectRulers(page, false)
  // The canvas has them too, and each is of its own kind.
  expect(await page.evaluate(() => window.svgEditor.svgCanvas.getCurConfig())).toMatchObject({
    gridSnapping: true, snappingStep: 2.5, gridColor: '#00aa00', showRulers: false, baseUnit: 'cm'
  })

  await choose(page, AT_FIRST)
  await reload(page)
  expect(await readFields(page), 'the first ones, chosen again').toEqual(AT_FIRST)
  await expectRulers(page, true)
})

test('What the address sets wins over a stored choice, and is not stored', async ({ page, baseURL }) => {
  await allowStorage(page, baseURL!)
  await open(page)
  await choose(page, { unit: 'mm' })
  await open(page, '/index.html?baseUnit=cm&snappingStep=5')
  expect(await readFields(page)).toEqual({ ...AT_FIRST, unit: 'cm', step: '5' })
  // OK hands over every field of the window, also the two from the address.
  await choose(page, { color: '#00aa00' })
  await open(page)
  expect(await readFields(page)).toEqual({ ...AT_FIRST, unit: 'mm', color: '#00aa00' })
})

test('The text "false" in the address switches a setting off', async ({ page, baseURL }) => {
  await open(page, '/index.html?showRulers=false&gridSnapping=false&storagePrompt=false')
  // The window took the text for a no before, while the canvas and the rulers took it for a yes.
  expect(await page.evaluate(() => Boolean(window.svgEditor.svgCanvas.getCurConfig().gridSnapping)), 'snapping').toBe(false)
  await expectRulers(page, false)
  expect(await readFields(page)).toEqual({ ...AT_FIRST, rulers: false })

  // With `noStorageOnLoad` the editor would not read what is stored.
  await allowStorage(page, baseURL!)
  await open(page)
  await choose(page, { color: '#00aa00' })
  await open(page, '/index.html?noStorageOnLoad=false')
  expect(await readFields(page)).toEqual({ ...AT_FIRST, color: '#00aa00' })
})

test.describe('The language and the background', () => {
  /** What the window shows of them. */
  const readLook = async (page: Page) => {
    await clickMenu(page, 'tool_editor_prefs')
    const look = [await page.locator('#lang_select').inputValue(), await page.locator('.cur_background').getAttribute('data-bg-color')]
    await page.locator('#tool_prefs_cancel').click()
    await expect(page.locator('#lang_select')).toBeHidden()
    return look
  }

  /** Picks a language, and a background by its place in the row, and presses OK. */
  const chooseLook = async (page: Page, { lang, background }: { lang?: string, background?: number }) => {
    await clickMenu(page, 'tool_editor_prefs')
    if (lang !== undefined) await page.locator('#lang_select').selectOption(lang)
    if (background !== undefined) await page.locator('#bg_blocks .color_block').nth(background).click()
    await page.locator('#tool_prefs_save').click()
    if (lang !== undefined) await answerDialog(page, 'Ok')
    await expect(page.locator('#lang_select')).toBeHidden()
  }

  const DRAWING = '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200"><rect id="given" width="40" height="30"/></svg>'

  test.beforeEach(async ({ page, baseURL }) => {
    await allowStorage(page, baseURL!)
    await page.route('**/given.svg', route => route.fulfill({ contentType: 'image/svg+xml', body: DRAWING }))
    await open(page)
    await chooseLook(page, { lang: 'fr', background: 1 })
    await reload(page)
    expect(await readLook(page)).toEqual(['fr', '#888'])
  })

  for (const [name, address] of [['source', `source=${encodeURIComponent(DRAWING)}`], ['url', 'url=given.svg']] as const) {
    test(`stay as they were chosen when a drawing comes by ?${name}=`, async ({ page }) => {
      await open(page, `/index.html?${address}`)
      await expect(page.locator('#svgcontent #given')).toBeVisible()
      const inThisVisit = await readLook(page)
      await open(page)
      expect({ inThisVisit, afterIt: await readLook(page) }).toEqual({ inThisVisit: ['fr', '#888'], afterIt: ['fr', '#888'] })
    })

    test(`are those of the address when it has them beside ?${name}=`, async ({ page }) => {
      await open(page, `/index.html?${address}&lang=de&bkgd_color=000`)
      await expect(page.locator('#svgcontent #given')).toBeVisible()
      expect(await page.evaluate(() => ['lang', 'bkgd_color'].map(key => window.svgEditor.configObj.pref(key)))).toEqual(['de', '#000'])
    })
  }

  // The answer about storing is gone, as after a Cancel in the window that asks for it, and the choices are still there.
  test.describe('are stored, and the editor asks about storing', () => {
    const asks = (page: Page) => page.locator('se-storage-dialog #storage_ok')

    test.beforeEach(async ({ page }) => {
      await page.context().clearCookies({ name: 'svgeditstore' })
      await open(page)
      await expect(asks(page)).toBeVisible()
    })

    test('they are back at the next start after an OK', async ({ page }) => {
      await asks(page).click()
      await open(page)
      expect(await readLook(page)).toEqual(['fr', '#888'])
    })

    test('a background chosen after the OK wins, and the language is back', async ({ page }) => {
      await asks(page).click()
      await chooseLook(page, { background: 2 })
      await open(page)
      expect(await readLook(page)).toEqual(['fr', '#000'])
    })

    test('a language chosen after the OK wins, and the background is back', async ({ page }) => {
      await asks(page).click()
      await chooseLook(page, { lang: 'de' })
      await open(page)
      expect(await readLook(page)).toEqual(['de', '#888'])
    })

    test('what the page around the editor sets while the window is open wins', async ({ page }) => {
      await page.evaluate(() => { window.svgEditor.setConfig({ lang: 'de' }) })
      await asks(page).click()
      await open(page)
      expect(await readLook(page)).toEqual(['de', '#888'])
    })

    test('they stay stored after a no', async ({ page, baseURL }) => {
      await page.locator('se-storage-dialog #se-storage-pref').selectOption('noPrefsOrContent')
      await asks(page).click()
      await page.waitForURL('**storagePrompt=false**')
      await ready(page)
      await chooseLook(page, { lang: 'de', background: 2 })
      // The page is left before the answer changes.
      await page.goto('about:blank')
      await allowStorage(page, baseURL!)
      await open(page)
      expect(await readLook(page)).toEqual(['fr', '#888'])
    })
  })
})

test.describe('After an OK to storing', () => {
  test('all preferences are stored when none was', async ({ page }) => {
    await open(page)
    await page.locator('se-storage-dialog #storage_ok').click()
    await open(page)
    expect(await page.evaluate(() => ({ ...localStorage }))).toMatchObject({
      'svg-edit-lang': 'en',
      'svg-edit-bkgd_color': '#FFF',
      'svg-edit-bkgd_url': '',
      'svg-edit-img_save': 'embed',
      'svg-edit-theme': ''
    })
  })

  test('the theme and the way to save pictures are back at the next start', async ({ page }) => {
    await page.goto('/index.html')
    await page.evaluate(() => {
      localStorage.setItem('svg-edit-theme', 'dark')
      localStorage.setItem('svg-edit-img_save', 'ref')
    })
    await open(page)
    await page.locator('se-storage-dialog #storage_ok').click()
    await open(page)
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
    await expect(page.locator('#se-img-prop')).toHaveAttribute('save', 'ref')
  })
})

test.describe('Without a yes to storing', () => {
  /** Says no in the window about storing. The editor starts again then. */
  const decline = async (page: Page) => {
    await page.locator('se-storage-dialog #se-storage-pref').selectOption('noPrefsOrContent')
    await page.locator('#storage_ok').click()
    await page.waitForURL('**storagePrompt=false**')
    await ready(page)
  }

  /** The names of all preferences that the browser keeps. */
  const kept = (page: Page) => page.evaluate(() =>
    [...Object.keys(localStorage), ...document.cookie.split(/;\s*/)].filter(name => name.startsWith('svg-edit-')))

  test('no choice is stored', async ({ page }) => {
    await open(page)
    await decline(page)
    await choose(page, OTHERS)
    expect(await readFields(page)).toEqual(OTHERS)
    await reload(page)
    expect(await readFields(page)).toEqual(AT_FIRST)
    expect(await kept(page)).toEqual([])
  })

  test('the stored choices go with the other preferences when the host wants that', async ({ page, baseURL }) => {
    await allowStorage(page, baseURL!)
    await page.goto('/index.html')
    await page.evaluate(() => {
      const stored = { lang: 'en', gridSnapping: 'true', snappingStep: '2.5', gridColor: '#00aa00', showRulers: 'false', baseUnit: 'cm' }
      for (const [name, value] of Object.entries(stored)) localStorage.setItem(`svg-edit-${name}`, value)
    })
    await open(page, '/index.html?emptyStorageOnDecline=true&storagePrompt=true')
    await decline(page)
    expect(await kept(page)).toEqual([])
  })
})
