import { test, expect } from './fixtures.js'
import { setSvgSource, visitAndApproveStorage } from './helpers.js'
import type { Page } from '@playwright/test'

const source = (kind: string, attrs: string): string => `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <${kind} id="g" ${attrs}>
      <stop offset="0" stop-color="#ff0000" stop-opacity="1"/>
      <stop offset="1" stop-color="#0000ff" stop-opacity="1"/>
    </${kind}>
  </defs>
  <g class="layer">
    <title>Layer 1</title>
    <rect id="r" x="100" y="100" width="100" height="100" fill="url(#g)"/>
  </g>
</svg>`

const LINEAR = 'x1="0" y1="0" x2="1" y2="0" spreadMethod="pad"'
const RADIAL = 'cx="0.5" cy="0.5" r="0.5" spreadMethod="pad"'

const openPicker = async (page: Page, kind: string, attrs: string): Promise<void> => {
  await setSvgSource(page, source(kind, attrs))
  await page.evaluate(() => {
    window.svgEditor.svgCanvas.selectOnly([document.getElementById('r')!], true)
  })
  await page.locator('#fill_color #picker').click()
}

const ok = async (page: Page): Promise<void> => {
  await page.locator('se-gradient-editor .buttons input').first().click()
}

/** An attribute of the gradient the shape uses now. */
const applied = (page: Page, name: string): Promise<string | null> =>
  page.evaluate((name) => {
    const id = document.getElementById('r')!.getAttribute('fill')!.slice(5, -1)
    return document.getElementById(id)!.getAttribute(name)
  }, name)

/** The number box in a slider row, found by the row's label. */
const setNumber = async (page: Page, label: string, value: string): Promise<void> => {
  const input = page.locator('se-gradient-editor .slider-row', { hasText: label }).locator('input')
  await input.fill(value)
  await input.press('Tab')
}

test.describe('Editing only one part of a gradient', () => {
  test.beforeEach(async ({ page }) => { await visitAndApproveStorage(page) })

  test('a changed spread method is applied, and undo restores the old one', async ({ page }) => {
    await openPicker(page, 'linearGradient', LINEAR)
    await page.locator('se-gradient-editor .spread-row select').selectOption('reflect')
    await ok(page)
    expect(await applied(page, 'spreadMethod')).toBe('reflect')
    await page.locator('#tool_undo').click()
    expect(await applied(page, 'spreadMethod')).toBe('pad')
  })

  test('a changed angle and ellipticity are applied', async ({ page }) => {
    await openPicker(page, 'radialGradient', RADIAL)
    await setNumber(page, 'Angle', '30')
    await setNumber(page, 'Ellip', '-20')
    await ok(page)
    const transform = await applied(page, 'gradientTransform')
    expect(transform).toContain('rotate(30')
    expect(transform).toContain('scale(0.8,1)')
  })

  test('dragging a stop keeps the transform and the other stop, and the preview shows both', async ({ page }) => {
    await openPicker(page, 'linearGradient', LINEAR + ' gradientTransform="rotate(45)"')
    const stop = (await page.locator('se-gradient-editor se-gradient-stop svg').first().boundingBox())!
    const track = (await page.locator('se-gradient-editor .stop-track').boundingBox())!
    const y = stop.y + stop.height / 2
    await page.mouse.move(stop.x + stop.width / 2, y)
    await page.mouse.down()
    await page.mouse.move(track.x + track.width * 0.4, y, { steps: 10 })
    await page.mouse.up()
    await page.evaluate(() => new Promise(requestAnimationFrame))

    const read = (grad: Element) => ({
      transform: grad.getAttribute('gradientTransform'),
      stops: [...grad.querySelectorAll('stop')].map((s) => [Number(s.getAttribute('offset')).toFixed(1), s.getAttribute('stop-color')])
    })
    const wanted = { transform: 'rotate(45)', stops: [['0.4', '#ff0000'], ['1.0', '#0000ff']] }
    expect(await page.locator('se-gradient-editor .grad-container linearGradient').evaluate(read)).toEqual(wanted)
    await ok(page)
    const id = (await page.locator('#r').getAttribute('fill'))!.slice(5, -1)
    expect(id).not.toBe('g')
    expect(await page.locator(`[id="${id}"]`).evaluate(read)).toEqual(wanted)
  })

  test('a radial gradient that takes its stops from a linear one keeps their colors', async ({ page }) => {
    await setSvgSource(page, source('linearGradient', LINEAR)
      .replace('</defs>', '<radialGradient id="ring" href="#g" cx="0.5" cy="0.5" r="0.5"/></defs>')
      .replace('#ff0000', 'red')
      .replace('url(#g)', 'url(#ring)'))
    await page.evaluate(() => {
      window.svgEditor.svgCanvas.selectOnly([document.getElementById('r')!], true)
    })
    await page.locator('#fill_color #picker').click()
    const shown = await page.locator('se-gradient-editor se-gradient-stop')
      .evaluateAll((stops) => stops.map((stop) => (stop as unknown as { color: string }).color))
    expect(shown).toEqual(['#ff0000', '#0000ff'])

    await page.locator('se-gradient-editor .spread-row select').selectOption('repeat')
    await ok(page)
    expect(await applied(page, 'spreadMethod')).toBe('repeat')
    const colors = await page.evaluate(() => {
      const id = document.getElementById('r')!.getAttribute('fill')!.slice(5, -1)
      return [...document.getElementById(id)!.querySelectorAll('stop')].map((stop) => stop.getAttribute('stop-color'))
    })
    expect(colors).toEqual(['red', '#0000ff'])
  })

  test('OK without an edit keeps the gradient, its transform included', async ({ page }) => {
    await openPicker(page, 'linearGradient', LINEAR + ' gradientTransform="rotate(45)"')
    await ok(page)
    expect(await page.locator('#r').getAttribute('fill')).toBe('url(#g)')
    expect(await applied(page, 'gradientTransform')).toBe('rotate(45)')
  })
})
