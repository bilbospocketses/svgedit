import { test, expect } from './fixtures.js'
import { boxOf, setSnapping, undoSize } from './box-helpers.js'
import { visitAndApproveStorage } from './helpers.js'
import { distance, keepPixels, load, pixelsOff, redo, select, undo } from './outlines.js'
import type { Page } from '@playwright/test'

// A double click on a shape opens the group around it, so that the shape can be edited alone. That is no
// edit yet: nothing that is drawn changes.

const shape = (transform: string) => `<rect id="a" x="200" y="150" width="100" height="40" fill="#ff0000"${transform && ` transform="${transform}"`}/>`
const OTHER = '<rect id="b" x="330" y="160" width="60" height="60" fill="#0000ff"/>'
const TURN = 'rotate(20 280 185)'

/** Each with the ids of what is drawn. A double click on `b` opens the group `g`. */
const GROUPS: Record<string, string> = {
  'a moved group': `<g id="g" transform="translate(20 10)">${shape('')}${OTHER}</g>`,
  'a turned group': `<g id="g" transform="${TURN}">${shape('')}${OTHER}</g>`,
  'a turned group with a turned shape': `<g id="g" transform="${TURN}">${shape('rotate(30 250 170)')}${OTHER}</g>`,
  'a turned group with a moved and turned shape': `<g id="g" transform="${TURN}">${shape('translate(20 10) rotate(30 250 170)')}${OTHER}</g>`,
  'a turned group with a mirrored and turned shape': `<g id="g" transform="${TURN}">${shape('matrix(-1 0 0 1 500 0) rotate(30 250 170)')}${OTHER}</g>`,
  'a turned group with a shape that is turned back': `<g id="g" transform="${TURN}">${shape('').replace(' x=', ' transform="rotate(-20 280 185)" x=')}${OTHER}</g>`,
  'a turned group with a lone matrix': `<g id="g" transform="${TURN}">${shape('matrix(0.8 0.1 0.2 0.9 10 20)')}${OTHER}</g>`,
  'a moved and turned group': `<g id="g" transform="translate(20 10) ${TURN}">${shape('rotate(30 250 170)')}${OTHER}</g>`,
  'a turned group with a group in it': `<g id="g" transform="${TURN}"><g id="inner" transform="translate(20 10) rotate(30 250 170)">${shape('')}</g>${OTHER}</g>`,
  'a turned group that is half transparent': `<g id="g" transform="${TURN}" opacity="0.5">${shape('')}${OTHER}</g>`,
  'a turned group with a clip path and a pattern in it': `<g id="g" transform="${TURN}">
    <clipPath id="clip"><rect x="210" y="155" width="80" height="60"/></clipPath>
    <pattern id="tiles" width="20" height="20" patternUnits="userSpaceOnUse"><rect width="12" height="8" fill="#00aa00"/></pattern>
    ${shape('').replace('/>', ' clip-path="url(#clip)"/>')}${OTHER.replace('#0000ff', 'url(#tiles)')}</g>`
}

const drawn = async (page: Page) => [...await boxOf(page, 'a'), ...await boxOf(page, 'b')]

/** How strongly a shape is drawn, with every group around it. */
const strength = (page: Page) => page.locator('#a').evaluate((element) => {
  let strength = 1
  for (let at: Element | null = element; at && at.id !== 'svgcontent'; at = at.parentElement) strength *= Number(getComputedStyle(at).opacity)
  return strength
})

/** The drawing as it would be saved, without what the editor itself puts on it. */
const source = (page: Page) => page.evaluate(() => {
  const layer = document.querySelector('#svgcontent g.layer')!.cloneNode(true) as Element
  for (const element of layer.querySelectorAll('[style]')) element.removeAttribute('style')
  return layer.innerHTML
})

/** The same, with the attributes in the order of the alphabet: undo may write one of them behind the others. */
const content = async (page: Page) => (await source(page)).replace(/<(\w+)((?: [\w:-]+="[^"]*")+)/g,
  (_, tag: string, attributes: string) => `<${tag} ${attributes.match(/[\w:-]+="[^"]*"/g)!.sort().join(' ')}`)

const openGroup = (page: Page) =>
  page.evaluate(() => window.svgEditor.svgCanvas.getCurrentGroup()?.id)

async function enter (page: Page, id: string, group: string) {
  const middle = async () => {
    const { x, y, width, height } = (await page.locator(`#${id}`).boundingBox())!
    return [x + width / 2, y + height / 2] as const
  }
  await page.mouse.click(...await middle())
  // The panel for the selection has moved the drawing.
  await page.mouse.dblclick(...await middle())
  expect(await openGroup(page)).toBe(group)
}

const leave = (page: Page) => page.evaluate(() => { window.svgEditor.svgCanvas.leaveContext() })

test.describe('Opening a group', () => {
  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
    await setSnapping(page, false)
  })

  for (const [name, markup] of Object.entries(GROUPS)) {
    test(`${name} is drawn as before when it is opened`, async ({ page }) => {
      await load(page, markup.replace('id="g"', 'id="t"'))
      const [start, look] = [await drawn(page), await strength(page)]
      await keepPixels(page, 'start')
      await enter(page, 'b', 't')
      expect(distance(await drawn(page), start)).toBeLessThan(0.1)
      expect(await strength(page), 'opacity').toBeCloseTo(look, 5)
      expect(await pixelsOff(page, 'start'), 'the picture').toBeLessThan(60)
    })

    test(`${name} is written as before when it is left without an edit`, async ({ page }) => {
      await load(page, markup.replace('id="g"', 'id="t"'))
      const before = await source(page)
      const steps = await undoSize(page)
      await enter(page, 'b', 't')
      await leave(page)
      expect(await source(page)).toBe(before)
      expect(await undoSize(page), 'undo steps').toBe(steps)
    })

    test(`undo after an edit inside ${name} brings everything back`, async ({ page }) => {
      await load(page, markup.replace('id="g"', 'id="t"'))
      const before = await content(page)
      const start = await drawn(page)
      const steps = await undoSize(page)
      await enter(page, 'b', 't')
      await select(page, ['b'])
      await page.keyboard.press('ArrowRight')
      const edited = await drawn(page)
      const added = await undoSize(page) - steps
      await leave(page)
      expect(distance(await drawn(page), edited), 'left').toBeLessThan(0.1)
      await undo(page, added)
      expect(distance(await drawn(page), start), 'undo').toBeLessThan(0.1)
      expect(await content(page), 'undo').toBe(before)
      await redo(page, added)
      expect(distance(await drawn(page), edited), 'redo').toBeLessThan(0.1)
    })

    test(`undo of the ungrouping of ${name} brings everything back`, async ({ page }) => {
      await load(page, markup.replace('id="g"', 'id="t"'))
      const [before, start, look] = [await content(page), await drawn(page), await strength(page)]
      const steps = await undoSize(page)
      await select(page)
      await page.locator('#tool_ungroup').click()
      const now = await drawn(page)
      expect(distance(now, start), 'ungrouped').toBeLessThan(0.1)
      expect(await strength(page), 'opacity').toBeCloseTo(look, 5)
      expect(await undoSize(page), 'undo steps').toBe(steps + 1)
      await undo(page)
      expect(distance(await drawn(page), start), 'undo').toBeLessThan(0.1)
      expect(await content(page), 'undo').toBe(before)
      await redo(page)
      expect(distance(await drawn(page), now), 'redo').toBeLessThan(0.1)
    })
  }

  for (const [name, first] of Object.entries({
    'a name': '<title>Two shapes</title>',
    'a clip path': '<clipPath id="clip"><rect x="0" y="0" width="600" height="400"/></clipPath>',
    'a pattern': '<pattern id="tiles" width="20" height="20" patternUnits="userSpaceOnUse"><rect width="12" height="8"/></pattern>'
  })) {
    test(`ungrouping gives the look of a group to what is drawn, and not to ${name} in front`, async ({ page }) => {
      await load(page, `<filter id="soft"><feGaussianBlur in="SourceGraphic" stdDeviation="3"/></filter>
        <g id="t" opacity="0.5" fill="#ff0000" stroke="#00aa00" filter="url(#soft)">${first}
        <rect id="a" x="200" y="150" width="100" height="40"/><rect id="b" x="330" y="160" width="60" height="60"/></g>`)
      const before = await content(page)
      const read = () => page.evaluate(() => ({
        looks: ['a', 'b'].map(id => ['opacity', 'fill', 'stroke', 'filter'].map(name => document.getElementById(id)!.getAttribute(name))),
        filters: document.querySelectorAll('#svgcontent filter').length,
        others: [...document.querySelectorAll('#clip, #tiles')].flatMap(element =>
          element.getAttributeNames().filter(name => ['opacity', 'fill', 'stroke', 'filter'].includes(name)))
      }))
      const steps = await undoSize(page)
      await select(page)
      await page.locator('#tool_ungroup').click()
      const now = await read()
      expect(now.others, 'on what is not drawn').toEqual([])
      expect(now.looks[0], 'the first shape has the filter of the group').toEqual(['0.5', '#ff0000', '#00aa00', 'url(#soft)'])
      expect(now.looks[1]!.slice(0, 3)).toEqual(['0.5', '#ff0000', '#00aa00'])
      expect(now.filters, 'one for each shape').toBe(2)
      expect(await undoSize(page), 'undo steps').toBe(steps + 1)
      await undo(page)
      expect(await content(page), 'undo').toBe(before)
      await redo(page)
      expect(await read(), 'redo').toEqual(now)
    })
  }

  test('a turned group inside another group is drawn as before when both are opened', async ({ page }) => {
    await load(page, `<g id="t" transform="translate(20 10)"><g id="inner" transform="${TURN}">
      ${shape('translate(20 10) rotate(30 250 170)')}${OTHER}</g><rect x="20" y="20" width="30" height="30"/></g>`)
    const [start, before] = [await drawn(page), await source(page)]
    await enter(page, 'b', 't')
    await enter(page, 'b', 'inner')
    expect(distance(await drawn(page), start)).toBeLessThan(0.1)
    await leave(page)
    expect(await source(page)).toBe(before)
  })
})
