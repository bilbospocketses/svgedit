import { test, expect } from './fixtures.js'
import { drawnColor, setSvgSource, visitAndApproveStorage } from './helpers.js'
import { inXml, XML_BLANKS } from '../unit/helpers/referenceSpellings.js'
import type { Page } from '@playwright/test'

// Opening a drawing reads the address of a link as the browser itself does.

const file = (body: string): string => '<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg" ' +
  'xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:se="http://svg-edit.googlecode.com">' +
  `<g class="layer"><title>Layer 1</title>${body}</g></svg>`

const RECT = '<rect x="100" y="100" width="100" height="100"/>'
const saved = (page: Page) => page.evaluate(() => window.svgEditor.svgCanvas.getSvgString())

/** Each kind of link, with one address in it. */
const LINKS: Record<string, (href: string) => string> = {
  'a link': href => `<a href="${href}">${RECT}</a>`,
  'a link in formatted text': href => '<foreignObject x="0" y="0" width="99" height="99">' +
    `<div xmlns="http://www.w3.org/1999/xhtml"><a href="${href}">x</a></div></foreignObject>`,
  'a picture': href => `<image x="0" y="0" width="9" height="9" href="${href}"/>`
}

test.describe('The address of a link', () => {
  test.beforeEach(async ({ page }) => { await visitAndApproveStorage(page) })

  for (const [name, link] of Object.entries(LINKS)) {
    test(`${name} stays exactly when the browser reads a web address in it`, async ({ page }) => {
      const written = 'ftp://example.invalid/x'
      const hrefs = XML_BLANKS.flatMap(blank => [0, 1, 3, 4, written.length].map(at =>
        written.slice(0, at) + inXml(blank) + written.slice(at)))
      await setSvgSource(page, file([...hrefs, '#x', 'x.png', 'https://example.invalid/x'].map(link).join('')))
      const { wrong, kept, count } = await page.evaluate(({ hrefs }) => {
        const content = window.svgEditor.svgCanvas.getSvgContent()
        const elements = [...content.querySelectorAll('.layer > a, .layer a:not(.layer > a), .layer image')]
        const read = document.createElement('a')
        const text = document.createElement('textarea')
        const wrong: string[] = []
        let kept = 0
        elements.forEach((element, i) => {
          text.innerHTML = hrefs[i]!
          read.setAttribute('href', text.value)
          const stays = ['http:', 'https:'].includes(read.protocol)
          if (element.hasAttribute('href')) kept++
          if (element.hasAttribute('href') !== stays) wrong.push(hrefs[i]!)
        })
        return { wrong, kept, count: elements.length }
      }, { hrefs: [...hrefs, '#x', 'x.png', 'https://example.invalid/x'] })
      expect(count).toBe(hrefs.length + 3)
      expect(wrong).toEqual([])
      expect(kept, 'some stay, and some do not').toBeGreaterThan(3)
      expect(kept).toBeLessThan(count)
    })
  }

  test('of two link attributes the one stays that the browser reads', async ({ page }) => {
    const both = 'href="https://example.invalid/new" xlink:href="https://example.invalid/old"'
    await setSvgSource(page, file(`<a ${both}>${RECT}</a><a xlink:href="https://example.invalid/only">${RECT}</a>`))
    await expect(page.locator('#svgcontent rect')).toHaveCount(2)
    const text = await saved(page)
    expect(text).toContain('/new"')
    expect(text).toContain('/only"')
    expect(text).not.toContain('/old"')
    expect(text).not.toContain('xlink:href')
  })

  test('a gradient that names two others is drawn as the browser draws it', async ({ page }) => {
    const gradient = (id: string, color: string) =>
      `<linearGradient id="${id}"><stop offset="0" stop-color="${color}"/><stop offset="1" stop-color="${color}"/></linearGradient>`
    await setSvgSource(page, file(`${gradient('green', '#00aa00')}${gradient('red', '#aa0000')}
      <linearGradient id="g" href="#green" xlink:href="#red"/>${RECT.replace('/>', ' fill="url(#g)"/>')}`))
    await expect(page.locator('#svgcontent rect')).toHaveCount(1)
    expect(await drawnColor(page, '#svgcontent rect')).toEqual([0, 170, 0])
  })

  test('an attribute of another kind that is named like a link does not stay as one', async ({ page }) => {
    await setSvgSource(page, file(`<a xmlns:other="http://svg-edit.googlecode.com" other:href="https://example.invalid/x">${RECT}</a>`))
    await expect(page.locator('#svgcontent rect')).toHaveCount(1)
    expect(await saved(page)).not.toContain('example.invalid')
  })
})
