import { test, expect } from './fixtures.js'
import { setSnapping, takeGrip, undoSize } from './box-helpers.js'
import { clickAt, leaveField, middleOf } from './group-helpers.js'
import { visitAndApproveStorage } from './helpers.js'
import { redo, undo } from './outlines.js'
import type { Page } from '@playwright/test'

// A number typed into a field belongs to the shape that was selected then, however the field is left.

const DRAWING = `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg">
  <g class="layer"><title>Under</title><rect id="u" x="560" y="20" width="20" height="20"/></g>
  <g class="layer"><title>Layer 1</title>
    <rect id="rect" x="60" y="60" width="60" height="40" fill="#cfc"/><rect id="rect2" x="150" y="60" width="50" height="30" fill="#ccf"/>
    <circle id="circle" cx="250" cy="80" r="20" fill="#fcc"/><circle id="circle2" cx="310" cy="80" r="25" fill="#fcc"/>
    <ellipse id="ellipse" cx="390" cy="80" rx="30" ry="20" fill="#ffc"/><ellipse id="ellipse2" cx="480" cy="80" rx="35" ry="25" fill="#ffc"/>
    <g id="group"><rect id="g1" x="60" y="140" width="50" height="40" fill="#cff"/><rect id="g2" x="110" y="140" width="50" height="40" fill="#cfc"/></g>
    <line id="line" x1="200" y1="140" x2="260" y2="180" stroke="#000" stroke-width="6"/><line id="line2" x1="290" y1="140" x2="350" y2="190" stroke="#000" stroke-width="6"/>
    <image id="image" x="380" y="140" width="50" height="40" href="data:,"/><image id="image2" x="450" y="140" width="60" height="30" href="data:,"/>
    <text id="words" x="80" y="240" font-size="24" text-anchor="start">Words</text><text id="words2" x="200" y="240" font-size="30" text-anchor="start">More</text>
  </g></svg>`

const load = (page: Page) => page.evaluate((source) => {
  const { svgCanvas, leftPanel } = window.svgEditor
  leftPanel.clickSelect()
  if (!svgCanvas.setSvgString(source)) throw new Error('the drawing did not open')
  svgCanvas.undoMgr.resetUndoStack()
  window.svgEditor.updateCanvas()
  window.svgEditor.layersPanel.populateLayers()
}, DRAWING)

/** Every element with an id, as it is written. */
const shapes = (page: Page) => page.evaluate(() => Object.fromEntries(
  [...document.querySelectorAll('#svgcontent [id]')].map((element) => {
    const attributes = [...element.attributes].filter(({ name }) => name !== 'style').map(({ name, value }) => `${name}=${value}`)
    return [element.id, `${attributes.join(' ')} ${element.localName === 'filter' ? element.innerHTML : ''}`]
  })
))

const selected = (page: Page) => page.evaluate(() =>
  window.svgEditor.svgCanvas.getSelectedElements().filter(Boolean).map(element => element!.id))

const clickShape = async (page: Page, id: string) => { await page.mouse.click(...await middleOf(page, `#${id}`)) }

type Way = (page: Page, other: string) => Promise<void>
const EMPTY: Way = page => clickAt(page, 560, 250)
const OTHER: Way = clickShape
const OTHER_TAB: Way = async (page, other) => {
  await clickShape(page, other)
  await page.keyboard.press('Tab')
}

/** Selects a shape with the mouse and goes into a field with it. */
async function enterField (page: Page, id: string, field: string) {
  await load(page)
  await clickShape(page, id === 'group' ? 'g1' : id)
  expect(await selected(page)).toEqual([id])
  await page.locator(`#${field}`).locator('input').click({ clickCount: 3 })
}

/** Types a value, leaves the field this way, and checks who got the value. */
async function expectKept (page: Page, id: string, field: string, value: string, other: string, leave: Way) {
  await enterField(page, id, field)
  await leaveField(page, field, () => leave(page, other))
  const selection = await selected(page)

  await enterField(page, id, field)
  await page.keyboard.type(value)
  await page.keyboard.press('Enter')
  const wanted = await shapes(page)

  await enterField(page, id, field)
  const [before, steps] = [await shapes(page), await undoSize(page)]
  expect(wanted[id], 'the value changes the shape').not.toBe(before[id])
  await page.keyboard.type(value)
  await leaveField(page, field, () => leave(page, other))
  expect(await shapes(page), 'after leaving').toEqual(wanted)
  expect(await undoSize(page), 'undo steps').toBe(steps + 1)
  expect(await selected(page), 'the selection').toEqual(selection)
  await undo(page)
  expect(await shapes(page), 'undo').toEqual(before)
  await redo(page)
  expect(await shapes(page), 'redo').toEqual(wanted)
}

const getMode = (page: Page) => page.evaluate(() => window.svgEditor.svgCanvas.getMode())

/** What the mouse can do to a shape that stays selected: the grip it takes, how far it goes, the mode meanwhile. */
const ACTS = {
  drags: { grip: null, by: [100, 40], mode: 'select' },
  turns: { grip: 'rotate', by: [60, 30], mode: 'rotate' },
  resizes: { grip: 'resize_e', by: [40, 0], mode: 'resize' }
} as const

/** Drags, turns or resizes the selected shape. */
async function act (page: Page, id: string, { grip, by: [dx, dy], mode }: typeof ACTS[keyof typeof ACTS]) {
  // The selection box follows what is typed in a timer of its own. This one comes after it.
  await page.evaluate(() => new Promise((resolve) => { setTimeout(resolve) }))
  if (grip) {
    await takeGrip(page, grip, [dx, dy])
  } else {
    const [x, y] = await middleOf(page, `#${id === 'group' ? 'g1' : id}`)
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 3 })
    await page.mouse.move(x + dx, y + dy, { steps: 3 })
  }
  expect(await getMode(page), 'the mouse does what is meant').toBe(mode)
  await page.mouse.up()
}

/** Undo goes back through these states of the drawing, the last one first, and Redo comes back to it. */
async function expectSteps (page: Page, steps: number, states: Record<string, string>[]) {
  expect(await shapes(page), 'after leaving').toEqual(states.at(-1))
  expect(await undoSize(page), 'undo steps').toBe(steps + states.length - 1)
  for (const [i, state] of states.slice(0, -1).reverse().entries()) {
    await undo(page)
    expect(await shapes(page), `undo ${i + 1}`).toEqual(state)
  }
  for (const [i, state] of states.slice(1).entries()) {
    await redo(page)
    expect(await shapes(page), `redo ${i + 1}`).toEqual(state)
  }
}

/** Goes from a text that is being edited into a field. */
async function enterFieldFromText (page: Page, field: string) {
  await load(page)
  await clickShape(page, 'words')
  // The panel for the selection has moved the drawing.
  await page.mouse.dblclick(...await middleOf(page, '#words'))
  await expect(page.locator('#text')).toBeFocused()
  await page.locator(`#${field}`).locator('input').click({ clickCount: 3 })
  expect(await getMode(page), 'the text is being edited').toBe('textedit')
}

test.describe('Leaving a field of a panel', () => {
  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
    await setSnapping(page, false)
    await page.locator('div#sidepanel_handle').first().click()
  })

  const WAYS: Record<string, Way> = {
    'a click on an empty place': EMPTY,
    'a click on another shape': OTHER,
    'a click on a shape without this field': page => clickShape(page, 'circle'),
    'a click on another shape and Tab': OTHER_TAB,
    'a click on the name of a layer': page => page.locator('#layerlist td.layername', { hasText: 'Under' }).click(),
    'a click on a tool': page => page.locator('#tool_line').click()
  }
  for (const [name, id, field, value] of [
    ['width', 'rect', 'rect_width', '77'], ['x', 'rect', 'selected_x', '99'],
    ['angle', 'rect', 'angle', '30'], ['x of a group', 'group', 'selected_x', '99']
  ] as const) {
    for (const [way, leave] of Object.entries(WAYS)) {
      test(`${way} keeps the ${name} that was typed, for its own shape`, async ({ page }) => {
        await expectKept(page, id, field, value, 'rect2', leave)
      })
    }
  }

  for (const [id, field, value] of [
    ['rect', 'selected_y', '45'], ['rect', 'rect_height', '55'], ['rect', 'rect_rx', '12'],
    ['circle', 'circle_cx', '245'], ['circle', 'circle_cy', '95'], ['circle', 'circle_r', '15'],
    ['ellipse', 'ellipse_cx', '385'], ['ellipse', 'ellipse_cy', '95'], ['ellipse', 'ellipse_rx', '25'], ['ellipse', 'ellipse_ry', '15'],
    ['line', 'line_x1', '210'], ['line', 'line_y1', '150'], ['line', 'line_x2', '250'], ['line', 'line_y2', '170'],
    ['image', 'image_width', '45'], ['image', 'image_height', '35'],
    ['words', 'font_size', '18'], ['rect', 'blur', '20'], ['rect', 'opacity', '40'], ['rect', 'stroke_width', '12']
  ] as const) {
    test(`${field} keeps what was typed, for its own shape`, async ({ page }) => {
      for (const leave of [EMPTY, OTHER, OTHER_TAB]) await expectKept(page, id, field, value, `${id}2`, leave)
    })
  }

  const SAME: [string, string, string, string, keyof typeof ACTS, 'Tab' | 'Enter'][] = [
    ...(['drags', 'turns', 'resizes'] as const).flatMap(does => (['Tab', 'Enter'] as const).flatMap(key => [
      ['width', 'rect', 'rect_width', '77', does, key], ['x', 'rect', 'selected_x', '99', does, key],
      ['angle', 'rect', 'angle', '30', does, key]
    ] satisfies [string, string, string, string, keyof typeof ACTS, 'Tab' | 'Enter'][])),
    ['radius of a circle', 'circle', 'circle_r', '15', 'drags', 'Tab'],
    ['end of a line', 'line', 'line_x2', '250', 'drags', 'Tab'],
    ['width of an image', 'image', 'image_width', '45', 'drags', 'Tab'],
    ['x of a group', 'group', 'selected_x', '99', 'drags', 'Tab'],
    ['font size', 'words', 'font_size', '18', 'drags', 'Tab'],
    ['corner radius', 'rect', 'rect_rx', '12', 'drags', 'Tab'],
    ['blur', 'rect', 'blur', '20', 'drags', 'Tab'],
    ['line width', 'rect', 'stroke_width', '12', 'drags', 'Tab'],
    ['opacity', 'rect', 'opacity', '40', 'drags', 'Tab']
  ]
  for (const [name, id, field, value, does, key] of SAME) {
    test(`${name}: typing it, then a mouse that ${does} the same shape, then ${key} is two steps`, async ({ page }) => {
      await enterField(page, id, field)
      const [before, steps] = [await shapes(page), await undoSize(page)]
      await page.keyboard.type(value)
      const typed = await shapes(page)
      await act(page, id, ACTS[does])
      const moved = await shapes(page)
      expect(moved[id], 'the mouse changes the shape').not.toBe(typed[id])
      await page.keyboard.press(key)
      await expectSteps(page, steps, [before, typed, moved])
    })
  }

  test('width: a digit typed while the mouse drags the same shape ends the drag, and comes on top', async ({ page }) => {
    const dragAndType = async (isReleasedFirst: boolean) => {
      await enterField(page, 'rect', 'rect_width')
      const [before, steps] = [await shapes(page), await undoSize(page)]
      await page.keyboard.type('80')
      const typed = await shapes(page)
      const [x, y] = await middleOf(page, '#rect')
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + 50, y + 20, { steps: 3 })
      expect(await getMode(page), 'the mouse does what is meant').toBe('select')
      if (isReleasedFirst) await page.mouse.up()
      const moved = await shapes(page)
      expect(moved.rect, 'the mouse moves the shape').not.toBe(typed.rect)
      await page.keyboard.type('5')
      if (!isReleasedFirst) {
        await page.mouse.move(x + 100, y + 40, { steps: 3 })
        await page.mouse.up()
      }
      const released = await shapes(page)
      await page.keyboard.press('Tab')
      return { steps, released, states: [before, typed, moved, await shapes(page)] }
    }
    // The key after the release shows what the key in mid-drag has to give.
    const { states } = await dragAndType(true)
    expect(states[3]!.rect, 'the number changes the shape').toContain('width=805 ')
    const { steps, released } = await dragAndType(false)
    expect(released, 'after the release').toEqual(states[3])
    await expectSteps(page, steps, states)
  })

  for (const [field, value, next] of [['rect_width', '77', '33'], ['selected_x', '99', '170'], ['angle', '30', '45']] as const) {
    test(`${field}: what is typed after a drag of the same shape starts where the drag ended`, async ({ page }) => {
      await enterField(page, 'rect', field)
      const [before, steps] = [await shapes(page), await undoSize(page)]
      await page.keyboard.type(value)
      await page.keyboard.press('Enter')
      const typed = await shapes(page)
      await act(page, 'rect', ACTS.drags)
      const moved = await shapes(page)
      await page.locator(`#${field}`).locator('input').click({ clickCount: 3 })
      await page.keyboard.type(next)
      await page.keyboard.press('Enter')
      const wanted = await shapes(page)

      await enterField(page, 'rect', field)
      await page.keyboard.type(value)
      await act(page, 'rect', ACTS.drags)
      // The keyboard is still in the field.
      await page.keyboard.press('ControlOrMeta+a')
      await page.keyboard.type(next)
      await page.keyboard.press('Tab')
      await expectSteps(page, steps, [before, typed, moved, wanted])
    })
  }

  for (const [field, value] of [['font_size', '48'], ['selected_x', '120'], ['selected_y', '150'], ['blur', '25']] as const) {
    test(`${field}: typing it while the text is being edited is one step`, async ({ page }) => {
      await enterFieldFromText(page, field)
      const [before, steps] = [await shapes(page), await undoSize(page)]
      await page.keyboard.type(value)
      const typed = await shapes(page)
      expect(typed.words, 'the value changes the text').not.toBe(before.words)
      await page.keyboard.press('Tab')
      await expectSteps(page, steps, [before, typed])
    })
  }

  test('font size: typing it while the text is being edited, then a drag of the text is two steps', async ({ page }) => {
    await enterFieldFromText(page, 'font_size')
    const [before, steps] = [await shapes(page), await undoSize(page)]
    await page.keyboard.type('48')
    const typed = await shapes(page)
    await act(page, 'words', ACTS.drags)
    const moved = await shapes(page)
    await page.keyboard.press('Tab')
    await expectSteps(page, steps, [before, typed, moved])
  })

  for (const button of ['middle', 'left with space held'] as const) {
    test(`moving the view with the mouse (${button}) while a number is typed keeps it, as one step`, async ({ page }) => {
      const view = () => page.evaluate(() => {
        const { scrollLeft, scrollTop } = document.getElementById('workarea')!
        return [scrollLeft, scrollTop]
      })
      await load(page)
      await clickShape(page, 'rect')
      if (button !== 'middle') await page.keyboard.down('Space')
      await page.locator('#rect_width').locator('input').click({ clickCount: 3 })
      const [before, steps, from] = [await shapes(page), await undoSize(page), await view()]
      await page.keyboard.type('77')
      const typed = await shapes(page)
      const [x, y] = await middleOf(page, '#rect')
      await page.mouse.move(x, y)
      await page.mouse.down({ button: button === 'middle' ? 'middle' : 'left' })
      await page.mouse.move(x - 40, y - 30, { steps: 3 })
      expect(await getMode(page)).toBe('ext-panning')
      await page.mouse.up({ button: button === 'middle' ? 'middle' : 'left' })
      expect(await view(), 'the view moves').not.toEqual(from)
      await page.keyboard.press('Tab')
      await expectSteps(page, steps, [before, typed])
    })
  }

  test('what is typed after a click on another shape is for that one', async ({ page }) => {
    for (const [field, value, next] of [
      ['rect_width', '77', '33'], ['selected_x', '99', '170'], ['angle', '30', '45'],
      ['rect_rx', '12', '8'], ['blur', '20', '15'], ['opacity', '40', '60'], ['stroke_width', '12', '15']
    ] as const) {
      await enterField(page, 'rect', field)
      await page.keyboard.type(value)
      await page.keyboard.press('Enter')
      const { rect } = await shapes(page)
      await enterField(page, 'rect2', field)
      await page.keyboard.type(next)
      await page.keyboard.press('Enter')
      const { rect2 } = await shapes(page)

      await enterField(page, 'rect', field)
      const [before, steps] = [await shapes(page), await undoSize(page)]
      await page.keyboard.type(value)
      await clickShape(page, 'rect2')
      // The keyboard is still in the field.
      await page.keyboard.press('ControlOrMeta+a')
      await page.keyboard.type(next)
      await page.keyboard.press('Tab')
      const after = await shapes(page)
      expect([after.rect, after.rect2], field).toEqual([rect, rect2])
      expect(await undoSize(page), `${field}: undo steps`).toBe(steps + 2)
      await undo(page)
      expect((await shapes(page)).rect, `${field}: undo`).toBe(rect)
      await undo(page)
      expect((await shapes(page)).rect, `${field}: undo twice`).toBe(before.rect)
    }
  })
})
