import { test, expect } from './fixtures.js'
import { answerDialog, clickMenu, dialogBox, drawing, openFile, setPick, setWay, title } from './file-helpers.js'
import { dismissStorageDialog } from './helpers.js'
import type { Page } from '@playwright/test'

/**
 * With storage allowed, the editor keeps the drawing when its tab is left, and shows it at the next start.
 * All tabs share one place for it, so a tab may write there only what it has changed.
 */

const WAY = 'with file handles'
const FIRST = drawing('<rect id="a" x="50" y="50" width="60" height="40" fill="red"/>')
const OTHER = drawing('<circle id="c" cx="100" cy="100" r="30"/>')

/** What the browser keeps: the drawing and its title. */
type Stored = [text: string | null, title: string | null]

// The `page` of each test shows no editor. It only looks into the storage that it shares with the tabs.
test.beforeEach(async ({ page, baseURL }) => {
  await page.context().route('**/no-editor.html', route => route.fulfill({ contentType: 'text/html', body: '<p>No editor</p>' }))
  await page.goto('/no-editor.html')
  await allowStorage(page, baseURL!)
})

const allowStorage = (page: Page, baseURL: string) =>
  page.context().addCookies([{ name: 'svgeditstore', value: 'prefsAndContent', url: baseURL }])

const store = (page: Page, text: string, name: string) => page.evaluate(([text, name]) => {
  localStorage.setItem('svgedit-default', text)
  localStorage.setItem('title-svgedit-default', name)
}, [text, name] as const)

const stored = (page: Page) => page.evaluate((): Stored =>
  [localStorage.getItem('svgedit-default'), localStorage.getItem('title-svgedit-default')])

async function openTab (page: Page, address = '/index.html', prepare?: (tab: Page) => Promise<unknown>) {
  const tab = await page.context().newPage()
  await prepare?.(tab)
  await tab.goto(address)
  // From here on the editor hears that its tab is left.
  await tab.waitForFunction(() => window.svgEditor?.extensionsAdded)
  return tab
}

/** Leaves the tab as a person does, or stays when the browser asks. Then the editor has done all that it does at leaving. */
async function leave (page: Page, tab: Page, answer: 'leave' | 'stay' = 'leave') {
  // The editor writes the language at every leaving, and after the drawing.
  await page.evaluate(() => { localStorage.removeItem('svg-edit-lang') })
  const end = answer === 'leave' ? tab.waitForEvent('close') : tab.waitForEvent('dialog')
  tab.once('dialog', (dialog) => { void (answer === 'leave' ? dialog.accept() : dialog.dismiss()) })
  await tab.close({ runBeforeUnload: true })
  await end
  await expect.poll(() => page.evaluate(() => localStorage.getItem('svg-edit-lang')),
    { message: 'HUNG: the editor did nothing when its tab was left', timeout: 120_000 }).not.toBeNull()
}

const shape = (tab: Page, id: string) => tab.locator(`#svgcontent #${id}`)

async function moveShape (tab: Page) {
  await shape(tab, 'a').click()
  await tab.keyboard.press('ArrowRight')
  await expect(shape(tab, 'a')).toHaveAttribute('x', '51')
}

test('an untouched tab leaves the newer drawing of another tab alone', async ({ page }) => {
  await store(page, FIRST, 'first.svg')
  const edited = await openTab(page)
  const untouched = await openTab(page)
  await expect(shape(untouched, 'a')).toHaveAttribute('x', '50')
  await moveShape(edited)
  await leave(page, edited)
  await leave(page, untouched)
  await expect(shape(await openTab(page), 'a')).toHaveAttribute('x', '51')
})

test('an edit in the second tab is stored', async ({ page }) => {
  await store(page, FIRST, 'first.svg')
  await openTab(page)
  const second = await openTab(page)
  await moveShape(second)
  await leave(page, second)
  const next = await openTab(page)
  await expect(shape(next, 'a')).toHaveAttribute('x', '51')
  await expect(title(next)).toHaveText('first.svg')
})

test('a new title alone is stored', async ({ page, baseURL }) => {
  await store(page, FIRST, 'first.svg')
  const tab = await openTab(page, '/index.html', tab => setWay(tab, WAY, baseURL!).then(() => allowStorage(page, baseURL!)))
  await setPick(tab, 'save', { file: 'second.svg' })
  await clickMenu(tab, 'tool_save_as')
  await expect(title(tab)).toHaveText('second.svg')
  await leave(page, tab)
  const next = await openTab(page)
  await expect(title(next)).toHaveText('second.svg')
  await expect(shape(next, 'a')).toHaveAttribute('x', '50')
})

test('a tab that is left before the stored drawing is loaded leaves it alone', async ({ page }) => {
  await store(page, FIRST, 'first.svg')
  // The start waits for the drawing in the address, and this one never comes.
  const tab = await openTab(page, '/index.html?url=held.svg', tab => tab.route('**/held.svg', () => {}))
  expect(await tab.evaluate(() => window.svgEditor.isReady)).toBe(false)
  await expect(shape(tab, 'a')).toHaveCount(0)
  await leave(page, tab)
  expect(await stored(page)).toEqual([FIRST, 'first.svg'])
})

test('with nothing stored and nothing drawn, nothing is written', async ({ page }) => {
  await leave(page, await openTab(page))
  expect(await stored(page)).toEqual([null, null])
})

test('a file that is opened and not edited is stored', async ({ page, baseURL }) => {
  await store(page, FIRST, 'first.svg')
  const tab = await openTab(page, '/index.html', tab => setWay(tab, WAY, baseURL!).then(() => allowStorage(page, baseURL!)))
  // The load of the stored drawing is a step of the history, so the editor asks first.
  await setPick(tab, 'open', { file: 'other.svg' })
  const opened = openFile(tab, WAY, 'other.svg', OTHER)
  await answerDialog(tab, 'Ok')
  await opened
  await leave(page, tab)
  const next = await openTab(page)
  await expect(shape(next, 'c')).toHaveAttribute('cx', '100')
  await expect(title(next)).toHaveText('other.svg')
})

test('a stored text that cannot be loaded stays', async ({ page }) => {
  await store(page, '<svg><g>', 'first.svg')
  const tab = await openTab(page)
  await expect(dialogBox(tab)).toContainText('Unable to load SVG data')
  await leave(page, tab)
  expect(await stored(page)).toEqual(['<svg><g>', 'first.svg'])
})

test('the first drawing is stored again when it is back after a leaving that did not happen', async ({ page }) => {
  await store(page, FIRST, 'first.svg')
  const tab = await openTab(page)
  await moveShape(tab)
  await leave(page, tab, 'stay')
  expect((await stored(page))[0]).toContain('x="51"')
  await tab.locator('#tool_undo').click()
  await expect(shape(tab, 'a')).toHaveAttribute('x', '50')
  await leave(page, tab)
  await expect(shape(await openTab(page), 'a')).toHaveAttribute('x', '50')
})

test('another unit for the numbers is no edit', async ({ page }) => {
  await store(page, FIRST, 'first.svg')
  const tab = await openTab(page)
  await clickMenu(tab, 'tool_editor_prefs')
  await tab.locator('#base_unit').selectOption('cm')
  await tab.locator('#tool_prefs_save').click()
  await expect.poll(() => tab.evaluate(() => window.svgEditor.svgCanvas.getSvgString()),
    { message: 'HUNG: the unit was never changed', timeout: 120_000 }).toContain('width="16.93cm"')
  await leave(page, tab)
  expect(await stored(page)).toEqual([FIRST, 'first.svg'])
})

test.describe('when storage is allowed only later', () => {
  test.beforeEach(({ page }) => page.context().clearCookies())

  test('the empty drawing of the start does not take the place of the stored one', async ({ page }) => {
    await store(page, FIRST, 'first.svg')
    const tab = await openTab(page)
    await dismissStorageDialog(tab)
    await expect(shape(tab, 'a')).toHaveCount(0)
    await leave(page, tab)
    expect(await stored(page)).toEqual([FIRST, 'first.svg'])
  })

  test('a drawing from before that is stored', async ({ page }) => {
    const tab = await openTab(page)
    await tab.evaluate(text => window.svgEditor.loadFromString(text), OTHER)
    await dismissStorageDialog(tab)
    await leave(page, tab)
    expect((await stored(page))[0]).toContain('id="c"')
  })
})

test.describe('a drawing from the address is stored', () => {
  test('when it is there before the editor looks into the storage', async ({ page }) => {
    const tab = await openTab(page, `/index.html?source=${encodeURIComponent(OTHER)}`)
    await expect(shape(tab, 'c')).toHaveCount(1)
    await leave(page, tab)
    expect((await stored(page))[0]).toContain('id="c"')
  })

  test('when it comes later', async ({ page }) => {
    await store(page, FIRST, 'first.svg')
    let send!: () => void
    const sent = new Promise<void>((resolve) => { send = resolve })
    const tab = await openTab(page, '/index.html?url=late.svg', tab => tab.route('**/late.svg', async (route) => {
      await sent
      await route.fulfill({ contentType: 'image/svg+xml', body: OTHER })
    }))
    await expect(shape(tab, 'c')).toHaveCount(0)
    send()
    await expect(shape(tab, 'c')).toHaveCount(1)
    await leave(page, tab)
    expect((await stored(page))[0]).toContain('id="c"')
  })
})
