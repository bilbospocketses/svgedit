import { test, expect } from './fixtures.js'
import { startEditor } from './file-helpers.js'
import type { Locator, Page } from '@playwright/test'

// In a small window, all shapes and all their categories can be reached, and the tabs of the color window are on
// the screen. In a window of the usual size nothing scrolls. A 1920 x 1080 screen leaves 1280 x 585 at 150%, and
// 1097 x 500 at 175%.

// Bars that take room, as on most desktops. The browsers would hide them in a test.
test.use({ launchOptions: { ignoreDefaultArgs: ['--hide-scrollbars'], firefoxUserPrefs: { 'widget.gtk.overlay-scrollbars.enabled': false } } })

const SMALL = [{ width: 1024, height: 600 }, { width: 1280, height: 585 }, { width: 1097, height: 500 }]
const USUAL = { width: 1280, height: 800 }
const sizeOf = ({ width, height }: { width: number, height: number }) => `${width} x ${height}`

const shapes = (page: Page) => page.locator('#tool_shapelib .image-lib')
const categories = (page: Page) => page.locator('#tool_shapelib .menu')
const picker = (page: Page) => page.locator('#fill_color #color_picker')

async function start (page: Page, baseURL: string, size: { width: number, height: number }) {
  await page.setViewportSize(size)
  await startEditor(page, 'without file handles', baseURL)
}

/** Whether it has more to show, and a person can get there. */
const isScrolled = (list: Locator) => list.evaluate((element) => {
  element.scrollTop = 1
  const { scrollTop } = element
  element.scrollTop = 0
  return scrollTop > 0
})

/** Turns the wheel over a list until it has come to its end. */
async function wheelToEnd (page: Page, list: Locator) {
  if (!await isScrolled(list)) return
  const { x, y } = (await list.boundingBox())!
  await page.mouse.move(x + 20, y + 20)
  await page.mouse.wheel(0, 2000)
  await expect.poll(() => list.evaluate(({ scrollHeight, scrollTop, clientHeight }) => scrollHeight - scrollTop - clientHeight),
    { message: 'HUNG: the list never came to its end', timeout: 120_000 }).toBeLessThan(1)
}

/** Clicks the middle of an element where it stands now. Nothing scrolls to it first. */
async function clickWhereItIs (page: Page, target: Locator) {
  const { x, y, width, height } = (await target.boundingBox())!
  const { height: bottom } = page.viewportSize()!
  expect(y + height, 'its lower edge is on the screen').toBeLessThanOrEqual(bottom)
  await page.mouse.click(x + width / 2, y + height / 2)
}

async function openShapes (page: Page) {
  await page.locator('#tool_shapelib .handle').click()
  await expect(shapes(page)).toBeVisible()
  await expect(shapes(page).locator('se-button').first()).toBeVisible()
}

const pickCategory = async (page: Page, name: string) => {
  const answer = page.waitForResponse(`**/${name}.json`)
  await categories(page).locator('.menu-item', { hasText: new RegExp(`^${name}$`) }).click()
  await answer
}

/** How many shapes each row has. */
const rows = (page: Page) => shapes(page).locator('se-button').evaluateAll((buttons) => {
  const tops = buttons.map((button) => button.getBoundingClientRect().top)
  return [...new Set(tops)].map((top) => tops.filter((other) => other === top).length)
})

for (const size of SMALL) {
  test.describe(`In a window of ${sizeOf(size)}`, () => {
    test.beforeEach(async ({ page, baseURL }) => { await start(page, baseURL!, size) })

    test('the last category can be picked with the mouse', async ({ page }) => {
      await openShapes(page)
      const last = categories(page).locator('.menu-item').last()
      const name = (await last.textContent())!
      await wheelToEnd(page, categories(page))
      const answer = page.waitForResponse(`**/${name}.json`)
      await clickWhereItIs(page, last)
      await answer
      await expect(last).toHaveClass(/pressed/)
    })

    test('the last of 60 shapes can be picked with the mouse, and five stand in a row', async ({ page }) => {
      await openShapes(page)
      await pickCategory(page, 'raphael_1')
      await expect(shapes(page).locator('se-button')).toHaveCount(60)
      expect(await rows(page)).toEqual(Array.from({ length: 12 }, () => 5))
      await wheelToEnd(page, shapes(page))
      await clickWhereItIs(page, shapes(page).locator('se-button').last())
      await expect(shapes(page), 'the list closes').toBeHidden()
      expect(await page.locator('#tool_shapelib').getAttribute('data-draw')).toMatch(/^m/i)
    })

    test('the tabs of the color window are on the screen with each gradient', async ({ page }) => {
      const tabs = page.locator('se-gradient-editor .tabs li')
      const expectTabs = async (name: string) => {
        const { y } = (await tabs.first().boundingBox())!
        expect(y, `the top of the tabs with ${name}`).toBeGreaterThanOrEqual(0)
      }
      await page.locator('#fill_color #picker').click()
      await tabs.nth(1).click()
      await expectTabs('a linear gradient')
      await clickWhereItIs(page, tabs.nth(2))
      await expect(tabs.nth(2)).toHaveClass(/active/)
      await expectTabs('a radial gradient')
      // Two more fields, for a focal point of its own.
      await page.locator('se-gradient-editor input[type="checkbox"]').click()
      await picker(page).evaluate((element) => { element.scrollTop = 0 })
      await expectTabs('a radial gradient and its focal point')
      await clickWhereItIs(page, tabs.first())
      await expect(tabs.first()).toHaveClass(/active/)
      await tabs.nth(2).click()
      await wheelToEnd(page, picker(page))
      await clickWhereItIs(page, page.locator('se-gradient-editor .buttons input').first())
      await expect(picker(page), 'OK closes it').toHaveCount(0)
    })
  })
}

test.describe(`In a window of ${sizeOf(USUAL)}`, () => {
  test.beforeEach(async ({ page, baseURL }) => { await start(page, baseURL!, USUAL) })

  /** The room that its bars take. */
  const bars = (list: Locator) => list.evaluate((element) => {
    const { clientHeight, clientWidth, offsetHeight, offsetWidth } = element as HTMLElement
    return [offsetWidth - clientWidth, offsetHeight - clientHeight]
  })

  test('no list of shapes scrolls, and all of it is on the screen', async ({ page }) => {
    await openShapes(page)
    await pickCategory(page, 'raphael_1')
    await expect(shapes(page).locator('se-button')).toHaveCount(60)
    expect(await rows(page)).toEqual(Array.from({ length: 12 }, () => 5))
    /** Where the first and the last one stand, from the top of their list. */
    const places = async (list: Locator, items: string) => {
      const { x, y } = (await list.boundingBox())!
      const [first, last] = [(await list.locator(items).first().boundingBox())!, (await list.locator(items).last().boundingBox())!]
      expect(last.y + last.height).toBeLessThan(USUAL.height)
      return [x, first.y - y, last.y - y].map(Math.round)
    }
    for (const list of [shapes(page), categories(page)]) {
      expect(await bars(list)).toEqual([0, 0])
      expect(await isScrolled(list)).toBe(false)
    }
    expect(await places(shapes(page), 'se-button')).toEqual([34, 0, 418])
    expect(await places(categories(page), '.menu-item')).toEqual([205, 0, 351])
  })

  test('the color window does not scroll', async ({ page }) => {
    await page.locator('#fill_color #picker').click()
    for (const tab of [0, 1, 2]) {
      await page.locator('se-gradient-editor .tabs li').nth(tab).click()
      expect(await bars(picker(page)), `tab ${tab}`).toEqual([0, 0])
      expect(await isScrolled(picker(page)), `tab ${tab}`).toBe(false)
      expect((await picker(page).boundingBox())!.y).toBeGreaterThan(0)
    }
  })
})
