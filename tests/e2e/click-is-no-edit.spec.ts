import { test, expect } from './fixtures.js'
import { setSnapping, takeGrip, undoSize } from './box-helpers.js'
import { clickAt, leaveField, middleOf } from './group-helpers.js'
import { visitAndApproveStorage, waitForExtensions } from './helpers.js'
import { redo, undo } from './outlines.js'
import type { Page } from '@playwright/test'

// A click into a number field only puts the keyboard there. The shape changes when a number is typed, by
// the arrows of the field, by the wheel, or when a script says so.

const DRAWING = `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg"><g class="layer"><title>Layer 1</title>
    <rect id="turned" x="60" y="60" width="60" height="40" fill="#cfc" transform="rotate(30 90 80)"/>
    <rect id="round" x="160" y="60" width="60" height="40" rx="10" fill="#ccf" opacity="0.333"/>
    <g id="group"><rect id="g1" x="260" y="60" width="50" height="40" fill="#cff"/><rect id="g2" x="310" y="60" width="50" height="40" fill="#cfc"/></g>
    <path id="path" d="M400,60 L460,60 L460,100 L400,100 z" fill="#fcc" stroke="#000" stroke-width="2"/>
    <circle id="circle" cx="80" cy="170" r="20" fill="#fcc"/><ellipse id="ellipse" cx="160" cy="170" rx="30" ry="20" fill="#ffc"/>
    <line id="line" x1="220" y1="150" x2="280" y2="190" stroke="#000" stroke-width="6"/>
    <image id="image" x="320" y="150" width="50" height="40" href="data:,"/>
    <text id="plain" x="60" y="260" font-size="24" text-anchor="start">Words</text>
    <text id="spaced" x="260" y="260" font-size="24" text-anchor="start" letter-spacing="3" word-spacing="3" textLength="90">More words</text>
  </g></svg>`

const load = (page: Page) => page.evaluate((source) => {
  const { svgCanvas, leftPanel } = window.svgEditor
  leftPanel.clickSelect()
  if (!svgCanvas.setSvgString(source)) throw new Error('the drawing did not open')
  svgCanvas.undoMgr.resetUndoStack()
  window.svgEditor.updateCanvas()
}, DRAWING)

/** Every element with an id, as it is written. */
const shapes = (page: Page) => page.evaluate(() => Object.fromEntries(
  [...document.querySelectorAll('#svgcontent [id]')].map((element) => {
    const attributes = [...element.attributes].filter(({ name }) => name !== 'style').map(({ name, value }) => `${name}=${value}`)
    return [element.id, `${attributes.join(' ')} ${element.localName === 'filter' ? element.innerHTML : ''}`]
  })
))

const attribute = (page: Page, id: string, name: string) => page.locator(`#${id}`).getAttribute(name)

const inputOf = (page: Page, field: string) => page.locator(`#${field}`).locator('input')
const shown = async (page: Page, field: string) => Number(await inputOf(page, field).inputValue())

/** The keyboard events and the timers of the editor are done. */
const settle = (page: Page) => page.evaluate(() => new Promise((resolve) => { setTimeout(resolve) }))

const grabOf = (id: string) => id === 'group' ? '#g1' : `#${id}`

/** Loads the drawing and selects a shape with the mouse. */
async function choose (page: Page, id: string) {
  await load(page)
  await page.mouse.click(...await middleOf(page, grabOf(id)))
  expect(await page.evaluate(() => window.svgEditor.svgCanvas.getSelectedElements().map(element => element?.id))).toEqual([id])
}

/** Drags the selected shape. The button stays down. */
async function pull (page: Page, id: string) {
  await settle(page)
  const [x, y] = await middleOf(page, grabOf(id))
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 50, y + 20, { steps: 3 })
  await page.mouse.move(x + 100, y + 40, { steps: 3 })
}

async function drag (page: Page, id: string) {
  const before = await shapes(page)
  await pull(page, id)
  await page.mouse.up()
  expect((await shapes(page))[id], 'the drag moves the shape').not.toBe(before[id])
}

/** Goes into a field with one click on its number. */
async function clickInto (page: Page, field: string, clickCount = 1) {
  const { x, y, height } = (await inputOf(page, field).boundingBox())!
  await page.mouse.click(x + 12, y + height / 2, { clickCount })
  await settle(page)
}

/** Clicks one of the two arrows at the right end of a field. */
async function clickArrow (page: Page, field: string, way: 'up' | 'down') {
  const { x, y, width, height } = (await inputOf(page, field).boundingBox())!
  await page.mouse.click(x + width - 9, way === 'up' ? y + 6 : y + height - 6)
  await settle(page)
}

/** The drawing and the number of steps now, to compare with later. */
async function remember (page: Page) {
  const [before, steps] = [await shapes(page), await undoSize(page)]
  return {
    before,
    expectNothing: async (label: string) => {
      expect(await shapes(page), label).toEqual(before)
      expect(await undoSize(page), `${label}: undo steps`).toBe(steps)
    },
    /** One step since then, which Undo takes back and Redo brings back. */
    expectOneStep: async (label: string) => {
      const after = await shapes(page)
      expect(after, `${label}: it changes something`).not.toEqual(before)
      expect(await undoSize(page), `${label}: undo steps`).toBe(steps + 1)
      await undo(page)
      expect(await shapes(page), `${label}: undo`).toEqual(before)
      await redo(page)
      expect(await shapes(page), `${label}: redo`).toEqual(after)
    }
  }
}

const EMPTY = (page: Page) => clickAt(page, 560, 400)

/** Keeps what the canvas tells from now on: each `changed`, with the steps that there were by then. */
const listen = (page: Page) => page.evaluate(() => {
  const { svgCanvas } = window.svgEditor
  const w = window as unknown as { heard: [string, number][] }
  w.heard = []
  const before = svgCanvas.bind('changed', (...args: unknown[]) => {
    w.heard.push([(args[1] as Element[]).map(({ id }) => id).sort().join(), svgCanvas.undoMgr.getUndoStackSize()])
    return before?.(...args)
  })
})
const heard = (page: Page) => page.evaluate(() => (window as unknown as { heard: [string, number][] }).heard)

test.describe('A click into a number field', () => {
  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
    await waitForExtensions(page)
    await setSnapping(page, false)
  })

  const DRAGGED = [
    ['the x of a group', 'group', 'selected_x', '150'], ['the y of a group', 'group', 'selected_y', '90'],
    ['the x of a path', 'path', 'selected_x', '150'], ['the angle of a turned shape', 'turned', 'angle', '45']
  ] as const
  for (const [name, id, field, value] of DRAGGED) {
    test(`after a drag leaves the shape where it is: ${name}`, async ({ page }) => {
      await choose(page, id)
      await drag(page, id)
      const { expectNothing } = await remember(page)
      await clickInto(page, field)
      await expectNothing('one click')
      await clickInto(page, field)
      await expectNothing('a second click')
      await page.keyboard.press('Enter')
      await expectNothing('Enter')
      await leaveField(page, field, () => EMPTY(page))
      await expectNothing('leaving the field')
    })

    for (const how of ['a click', 'Enter'] as const) {
      test(`after a typed number, Enter and a drag does no more than that: ${name}, ${how}`, async ({ page }) => {
        await choose(page, id)
        const { expectOneStep } = await remember(page)
        await clickInto(page, field, 3)
        await page.keyboard.type(value)
        await page.keyboard.press('Enter')
        await expectOneStep('the number')
        await choose(page, id)
        await clickInto(page, field, 3)
        await page.keyboard.type(value)
        await page.keyboard.press('Enter')
        await drag(page, id)
        const { expectNothing } = await remember(page)
        if (how === 'Enter') {
          await page.keyboard.press('Enter')
          await settle(page)
        } else {
          await clickInto(page, field)
        }
        await expectNothing(how)
        await page.keyboard.press('Tab')
        await settle(page)
        await expectNothing('Tab')
      })
    }
  }

  test('changes nothing in any field, whatever the shape', async ({ page }) => {
    const seen = new Set<string>()
    const visit = async (label: string) => {
      const fields = await page.evaluate(() => [...document.querySelectorAll('se-spin-input')]
        .filter(field => field.checkVisibility()).map(({ id }) => id))
      for (const field of fields) {
        seen.add(field)
        const { expectNothing } = await remember(page)
        await clickInto(page, field)
        await expectNothing(`${label}, ${field}`)
        await page.keyboard.press('Enter')
        await expectNothing(`${label}, ${field}, Enter`)
        await page.keyboard.press('Tab')
        await settle(page)
        await expectNothing(`${label}, ${field}, Tab`)
      }
    }
    for (const id of ['turned', 'round', 'group', 'path', 'circle', 'ellipse', 'line', 'image', 'plain', 'spaced']) {
      await choose(page, id)
      await visit(id)
    }
    for (const tool of ['tool_star', 'tool_polygon']) {
      await load(page)
      await page.evaluate((tool) => { document.getElementById(tool)!.click() }, tool)
      const { x, y } = (await page.locator('#workarea').boundingBox())!
      await page.mouse.move(x + 500, y + 300)
      await page.mouse.down()
      await page.mouse.move(x + 560, y + 360, { steps: 3 })
      await page.mouse.up()
      await expect.poll(() => undoSize(page), { message: 'HUNG: the new shape has no undo step', timeout: 120_000 }).toBe(1)
      await visit(tool)
    }
    await choose(page, 'path')
    await page.mouse.click(...await middleOf(page, '#path'))
    await expect(page.locator('#path_node_x')).toBeVisible()
    await visit('a point of the path')
    const all = await page.evaluate(() => [...document.querySelectorAll('se-spin-input')].map(({ id }) => id))
    expect([...seen].sort(), 'every field of the panels was clicked').toEqual(all.sort())
  })

  test('leaves the vertical corner radius of a rectangle alone', async ({ page }) => {
    await choose(page, 'round')
    const { expectNothing, expectOneStep } = await remember(page)
    await clickInto(page, 'rect_rx')
    await expectNothing('one click')
    expect(await attribute(page, 'round', 'ry')).toBeNull()
    await inputOf(page, 'rect_rx').press('ControlOrMeta+a')
    await page.keyboard.type('12')
    await page.keyboard.press('Enter')
    await expectOneStep('a typed number')
    expect([await attribute(page, 'round', 'rx'), await attribute(page, 'round', 'ry')]).toEqual(['12', '12'])
  })

  test('makes no step for a point of a path, nor does its own number typed again', async ({ page }) => {
    await choose(page, 'path')
    await page.mouse.click(...await middleOf(page, '#path'))
    await expect(page.locator('#path_node_x')).toBeVisible()
    for (const field of ['path_node_x', 'path_node_y']) {
      const { expectNothing, expectOneStep } = await remember(page)
      await clickInto(page, field)
      await expectNothing(`${field}: one click`)
      const own = await inputOf(page, field).inputValue()
      await clickInto(page, field, 3)
      await page.keyboard.type(own)
      await page.keyboard.press('Enter')
      await settle(page)
      await expectNothing(`${field}: its own number`)
      await clickInto(page, field, 3)
      await page.keyboard.type('75')
      await page.keyboard.press('Enter')
      await settle(page)
      await expectOneStep(`${field}: another number`)
      expect(await attribute(page, 'path', 'd')).toContain('75')
      // Undo and Redo have closed the points.
      await page.mouse.click(...await middleOf(page, '#path'))
      await page.mouse.click(...await middleOf(page, '#path'))
      await expect(page.locator('#path_node_x')).toBeVisible()
    }
  })

  const SPACES = [['tool_letter_spacing', 'letter-spacing'], ['tool_word_spacing', 'word-spacing'], ['tool_text_length', 'textLength']] as const
  const LEAVE: Record<string, (page: Page) => Promise<void>> = {
    'a click on an empty place': EMPTY,
    'a click on another shape': async (page) => { await page.mouse.click(...await middleOf(page, '#circle')) },
    Enter: page => page.keyboard.press('Enter'),
    Tab: page => page.keyboard.press('Tab')
  }
  for (const [field, name] of SPACES) {
    for (const id of ['plain', 'spaced']) {
      const file = id === 'plain' ? 'a text without it' : 'a text that has it'
      test(`writes no ${name} into ${file}`, async ({ page }) => {
        await listen(page)
        await page.locator(`#${field}`).evaluate((element) => {
          element.addEventListener('change', () => { (window as unknown as { heard: [string, number][] }).heard.push(['the field', 0]) })
        })
        for (const [way, leave] of Object.entries(LEAVE)) {
          await choose(page, id)
          const { expectNothing } = await remember(page)
          await clickInto(page, field)
          await expectNothing('one click')
          await leaveField(page, field, () => leave(page))
          await expectNothing(way)
          expect(await heard(page), `${way}: what the field and the canvas tell`).toEqual([])
        }
      })

      test(`and Escape keeps a number typed for the ${name} of ${file}, as it does for the font size`, async ({ page }) => {
        for (const [typedInto, attributeName] of [['font_size', 'font-size'], [field, name]] as const) {
          await choose(page, id)
          const { expectOneStep } = await remember(page)
          await clickInto(page, typedInto, 3)
          await page.keyboard.type('40')
          await page.keyboard.press('Escape')
          await settle(page)
          expect([await attribute(page, id, attributeName), await shown(page, typedInto)], typedInto).toEqual(['40', 40])
          await page.keyboard.press('Tab')
          await settle(page)
          await expectOneStep(typedInto)
        }
      })

      test(`and a number typed for the ${name} is one step for ${file}, however the field is left`, async ({ page }) => {
        for (const value of ['7', '0', '120']) {
          for (const [way, leave] of Object.entries(LEAVE)) {
            await choose(page, id)
            const { expectOneStep } = await remember(page)
            await clickInto(page, field, 3)
            await page.keyboard.type(value)
            await leaveField(page, field, () => leave(page))
            await settle(page)
            const label = `${value}, ${way}`
            expect(await attribute(page, id, name), label).toBe(value)
            await expectOneStep(label)
          }
        }
      })
    }
  }

  for (const [field, name] of SPACES) {
    test(`and a number typed for the ${name} goes to every text that is selected, as one step`, async ({ page }) => {
      await choose(page, 'plain')
      await page.keyboard.down('Shift')
      await page.mouse.click(...await middleOf(page, '#spaced'))
      await page.keyboard.up('Shift')
      const { expectOneStep } = await remember(page)
      await clickInto(page, field, 3)
      await page.keyboard.type('12')
      await leaveField(page, field, () => EMPTY(page))
      expect([await attribute(page, 'plain', name), await attribute(page, 'spaced', name)]).toEqual(['12', '12'])
      await expectOneStep('two texts')
    })

    test(`and a number typed for the ${name} while the text is open is one step`, async ({ page }) => {
      await choose(page, 'plain')
      await page.mouse.dblclick(...await middleOf(page, '#plain'))
      await expect(page.locator('#text')).toBeFocused()
      const { expectOneStep } = await remember(page)
      await clickInto(page, field, 3)
      await page.keyboard.type('12')
      await page.keyboard.press('Tab')
      await settle(page)
      expect(await attribute(page, 'plain', name)).toBe('12')
      await expectOneStep('an open text')
    })

    test(`and a click on another text leaves that one its own ${name}`, async ({ page }) => {
      await choose(page, 'plain')
      const { before, expectOneStep } = await remember(page)
      await clickInto(page, field, 3)
      await page.keyboard.type('12')
      await page.mouse.click(...await middleOf(page, '#spaced'))
      await page.keyboard.press('Tab')
      await settle(page)
      const after = await shapes(page)
      expect(after.spaced).toBe(before.spaced)
      expect(await attribute(page, 'plain', name)).toBe('12')
      await expectOneStep('the first text')
    })
  }

  for (const [id, field, value] of [['round', 'blur', '25'], ['round', 'rect_width', '77'], ['plain', 'tool_letter_spacing', '12']] as const) {
    test(`after a typed number and Enter makes no second step: ${field}`, async ({ page }) => {
      await choose(page, id)
      const { before, expectOneStep } = await remember(page)
      const steps = await undoSize(page)
      await clickInto(page, field, 3)
      await page.keyboard.type(value)
      await page.keyboard.press('Enter')
      await settle(page)
      expect((await shapes(page))[id]).not.toBe(before[id])
      expect(await undoSize(page), 'Enter: undo steps').toBe(steps + 1)
      await clickInto(page, field)
      await page.keyboard.press('Tab')
      await settle(page)
      await expectOneStep('Enter, a click and Tab')
    })
  }

  // What the click must not take away with it.
  const STEPPED = [
    ['turned', 'rect_width', 1], ['turned', 'angle', 5], ['group', 'selected_x', 1], ['round', 'stroke_width', 1],
    ['round', 'rect_rx', 1], ['plain', 'tool_letter_spacing', 1], ['spaced', 'tool_text_length', 1], ['plain', 'font_size', 1]
  ] as const
  for (const [id, field, by] of STEPPED) {
    test(`on an arrow is one step for each click, and so is a key: ${field} of ${id}`, async ({ page }) => {
      await choose(page, id)
      const press = (key: string) => async () => {
        // In Firefox a click on an arrow does not put the keyboard into the field.
        await clickInto(page, field)
        await page.keyboard.press(key)
        await settle(page)
      }
      let number = await shown(page, field)
      for (const [label, act, way] of [
        ['the arrow up', () => clickArrow(page, field, 'up'), 1], ['the arrow up again', () => clickArrow(page, field, 'up'), 1],
        ['the arrow down', () => clickArrow(page, field, 'down'), -1],
        ['the key up', press('ArrowUp'), 1], ['the key down', press('ArrowDown'), -1]
      ] as const) {
        const [before, steps] = [await shapes(page), await undoSize(page)]
        await act()
        number += way * by
        expect(await shown(page, field), label).toBeCloseTo(number, 6)
        expect((await shapes(page))[id], label).not.toBe(before[id])
        expect(await undoSize(page), `${label}: undo steps`).toBe(steps + 1)
      }
      const { expectNothing } = await remember(page)
      await page.keyboard.press('Tab')
      await settle(page)
      await expectNothing('leaving the field')
    })
  }

  test('on the arrow down changes nothing when the number can go no lower', async ({ page }) => {
    await choose(page, 'plain')
    const { expectNothing } = await remember(page)
    for (const [field] of SPACES) {
      await clickArrow(page, field, 'down')
      await expectNothing(field)
      await clickInto(page, field)
      await page.keyboard.press('ArrowDown')
      await expectNothing(`${field}, the key`)
    }
  })

  // Chromium changes the number of a field with the wheel, Firefox does not.
  test('and the wheel over it: the shape has the number that the field shows', async ({ page, browserName }) => {
    const isEdit = browserName === 'chromium'
    for (const [id, field, name] of [['round', 'rect_width', 'width'], ['spaced', 'tool_letter_spacing', 'letter-spacing']] as const) {
      await choose(page, id)
      const { expectNothing, expectOneStep } = await remember(page)
      const first = await shown(page, field)
      await clickInto(page, field)
      await page.mouse.wheel(0, -100)
      await page.evaluate(() => new Promise((resolve) => { requestAnimationFrame(() => { requestAnimationFrame(resolve) }) }))
      const number = isEdit ? first + 1 : first
      await expect.poll(() => shown(page, field), { message: `HUNG: the wheel has not left ${number} in ${field}`, timeout: 120_000 }).toBe(number)
      await page.keyboard.press('Tab')
      await settle(page)
      expect(Number(await attribute(page, id, name)), field).toBe(number)
      await (isEdit ? expectOneStep(field) : expectNothing(field))
    }
  })

  test('and a script: a value that it sets is an edit', async ({ page }) => {
    for (const [id, field, name, value] of [
      ['round', 'rect_width', 'width', '77'], ['spaced', 'tool_letter_spacing', 'letter-spacing', '9'], ['round', 'stroke_width', 'stroke-width', '4']
    ] as const) {
      for (const isInner of [false, true]) {
        await choose(page, id)
        const { expectOneStep } = await remember(page)
        await page.locator(`#${field}`).evaluate((element, { value, isInner }) => {
          const field = isInner ? element.shadowRoot!.querySelector('input')! : element as HTMLInputElement
          field.value = value
          field.dispatchEvent(new Event('change', { bubbles: true }))
        }, { value, isInner })
        await settle(page)
        const label = `${field}, ${isInner ? 'the input inside' : 'the field'}`
        expect(await attribute(page, id, name), label).toBe(value)
        await expectOneStep(label)
      }
    }
  })

  test('and a script that sets the number typed before the drag brings the shape back there', async ({ page }) => {
    await choose(page, 'group')
    await clickInto(page, 'selected_x', 3)
    await page.keyboard.type('150')
    await page.keyboard.press('Enter')
    await drag(page, 'group')
    const { expectOneStep } = await remember(page)
    await page.locator('#selected_x').evaluate((element) => {
      const input = element.shadowRoot!.querySelector('input')!
      input.value = '150'
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await settle(page)
    expect(await shown(page, 'selected_x')).toBeCloseTo(150, 3)
    await expectOneStep('the same number')
  })

  test('the quality of an export stays, is typed, and follows the arrows', async ({ page }) => {
    const quality = async (act: () => Promise<void>) => {
      const told = page.evaluate(() => new Promise<number>((resolve) => {
        const dialog = document.querySelector('se-export-dialog')!
        const listener = (event: Event) => {
          const { detail } = event as CustomEvent<{ trigger?: string, quality: number } | null>
          // The fields in the dialog tell of their changes too.
          if (detail?.trigger !== 'ok') return
          event.stopImmediatePropagation()
          dialog.removeEventListener('change', listener, true)
          resolve(detail.quality)
        }
        dialog.addEventListener('change', listener, true)
        dialog.setAttribute('dialog', 'open')
      }))
      await expect(inputOf(page, 'se-quality')).toBeVisible()
      await act()
      await page.locator('#export_ok').click()
      return told
    }
    expect(await quality(() => clickInto(page, 'se-quality'))).toBe(100)
    expect(await quality(async () => {
      await clickInto(page, 'se-quality', 3)
      await page.keyboard.type('60')
    })).toBe(60)
    expect(await quality(() => clickArrow(page, 'se-quality', 'up'))).toBe(65)
  })
})

test.describe('After the mouse has changed a shape', () => {
  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
    await waitForExtensions(page)
    await setSnapping(page, false)
  })

  /** Chooses the shape anew and tells what the fields show then. */
  async function shownAnew (page: Page, id: string, fields: readonly string[]) {
    await EMPTY(page)
    await page.mouse.click(...await middleOf(page, grabOf(id)))
    return Promise.all(fields.map(field => shown(page, field)))
  }

  for (const id of ['group', 'path']) {
    test(`the fields show the new place of a ${id}, and the arrows go on from there`, async ({ page }) => {
      const FIELDS = ['selected_x', 'selected_y'] as const
      await choose(page, id)
      const [x, y] = [await shown(page, 'selected_x'), await shown(page, 'selected_y')]
      await drag(page, id)
      expect([await shown(page, 'selected_x'), await shown(page, 'selected_y')]).toEqual([expect.closeTo(x + 100, 3), expect.closeTo(y + 40, 3)])
      const left = async () => (await page.locator(`#${id}`).boundingBox())!.x
      const from = await left()
      await clickInto(page, 'selected_x')
      await page.keyboard.press('ArrowUp')
      await settle(page)
      expect(await left() - from, 'one step to the right').toBeCloseTo(1, 1)
      const now = [await shown(page, 'selected_x'), await shown(page, 'selected_y')]
      for (const [i, number] of (await shownAnew(page, id, FIELDS)).entries()) expect(number, `${FIELDS[i]} chosen anew`).toBeCloseTo(now[i]!, 3)
    })

    test(`the field that the keyboard is in shows the new place of a ${id} too`, async ({ page }) => {
      await choose(page, id)
      await clickInto(page, 'selected_x', 3)
      await page.keyboard.type('150')
      await drag(page, id)
      expect(await shown(page, 'selected_x')).toBeCloseTo(250, 3)
      const { expectNothing } = await remember(page)
      await page.keyboard.press('Tab')
      await settle(page)
      await expectNothing('Tab')
    })

    test(`a digit typed in the middle of a drag of a ${id} stays in the field`, async ({ page }) => {
      await choose(page, id)
      await clickInto(page, 'selected_x', 3)
      await page.keyboard.type('15')
      await pull(page, id)
      await page.keyboard.type('5')
      await settle(page)
      expect(await inputOf(page, 'selected_x').inputValue()).toBe('155')
      await page.mouse.up()
      await page.keyboard.press('Tab')
      await settle(page)
      const [now] = await shownAnew(page, id, ['selected_x'])
      expect(now).toBeCloseTo(155, 3)
    })
  }

  test('the angle of a turned shape stays in its field, as a drag turns nothing', async ({ page }) => {
    await choose(page, 'turned')
    expect(await shown(page, 'angle')).toBe(30)
    await drag(page, 'turned')
    expect(await shown(page, 'angle')).toBe(30)
  })

  test('the angle is new after a turn by the grip, Undo and Redo, and so is the button that hangs on it', async ({ page }) => {
    const angle = async () => [
      await shown(page, 'angle') !== 0, await page.locator('#tool_reorient').evaluate(button => (button as HTMLInputElement).disabled)
    ]
    const chooseAgain = async () => {
      await EMPTY(page)
      await page.mouse.click(...await middleOf(page, '#path'))
    }
    await choose(page, 'path')
    expect(await angle(), 'at first').toEqual([false, true])
    await settle(page)
    await takeGrip(page, 'rotate', [60, 30])
    await page.mouse.up()
    expect(await angle(), 'turned').toEqual([true, false])
    await undo(page)
    await chooseAgain()
    expect(await angle(), 'Undo').toEqual([false, true])
    await redo(page)
    await chooseAgain()
    expect(await angle(), 'Redo').toEqual([true, false])
  })

  test('the fields show the new place of a group after a pull at its left grip', async ({ page }) => {
    await choose(page, 'group')
    const x = await shown(page, 'selected_x')
    await settle(page)
    await takeGrip(page, 'resize_w', [-30, 0])
    await page.mouse.up()
    expect(await shown(page, 'selected_x')).toBeCloseTo(x - 30, 1)
  })

  test('the canvas tells once of a drag, with every shape and when its step is there', async ({ page }) => {
    await choose(page, 'group')
    await listen(page)
    await pull(page, 'group')
    expect(await heard(page), 'while the mouse moves').toEqual([])
    await page.mouse.up()
    expect(await heard(page), 'one shape').toEqual([['group', 1]])

    await choose(page, 'group')
    await page.keyboard.down('Shift')
    await page.mouse.click(...await middleOf(page, '#circle'))
    await page.keyboard.up('Shift')
    await page.evaluate(() => { (window as unknown as { heard: [string, number][] }).heard = [] })
    await drag(page, 'group')
    expect(await heard(page), 'two shapes').toEqual([['circle,group', 1]])
  })

  // A line with an arrow in the middle must not be made anew by a drag: Undo would not find it.
  for (const [name, attributes] of [
    ['arrowheads', 'marker-start="url(#mkr_end_line)" marker-end="url(#mkr_end_line)"'], ['a middle arrow', 'marker-mid="url(#mkr_mid_line)"']
  ] as const) {
    test(`a line with ${name} looks the same after a drag`, async ({ page }) => {
      const id = /#(\w+)/.exec(attributes)![1]!
      await page.evaluate(([attributes, id]) => {
        const { svgCanvas } = window.svgEditor
        svgCanvas.setSvgString(`<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg" xmlns:se="http://svg-edit.googlecode.com">
          <defs><marker id="${id}" se_type="rightarrow" markerUnits="strokeWidth" orient="auto" viewBox="0 0 100 100" markerWidth="5" markerHeight="5" refX="50" refY="50"><path d="M100,50 L0,90 L30,50 L0,10 Z" fill="#ff0000" stroke="#ff0000" stroke-width="10"/></marker></defs>
          <g class="layer"><title>Layer 1</title><line id="line" x1="100" y1="100" x2="200" y2="160" stroke="#ff0000" stroke-width="10" ${attributes}/></g></svg>`)
        svgCanvas.undoMgr.resetUndoStack()
        window.svgEditor.updateCanvas()
      }, [attributes, id] as const)
      const look = () => page.evaluate((id) => {
        const line = document.getElementById('line')!
        const { x, y, width, height } = line.getBoundingClientRect()
        const marker = document.getElementById(id)!.lastElementChild!
        return { kind: line.localName, size: [width, height], place: [x, y], colors: ['fill', 'stroke'].map(name => marker.getAttribute(name)) }
      }, id)
      await page.mouse.click(...await middleOf(page, '#line'))
      const before = await look()
      expect(before.colors, 'the file').toEqual(['#ff0000', '#ff0000'])
      const element = await page.locator('#line').elementHandle()
      await drag(page, 'line')
      const { place: [x, y], ...after } = await look()
      expect(after).toEqual({ kind: 'line', size: before.size.map(size => expect.closeTo(size, 1) as unknown), colors: before.colors })
      expect([x! - before.place[0]!, y! - before.place[1]!]).toEqual([expect.closeTo(100, 1), expect.closeTo(40, 1)])
      expect(await element!.evaluate(line => line.isConnected), 'the same line').toBe(true)
    })
  }

  test('a line that connects a shape has gone along, as when the shape is chosen anew', async ({ page }) => {
    await page.evaluate(() => {
      const { svgCanvas } = window.svgEditor
      svgCanvas.setSvgString(`<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg" xmlns:se="http://svg-edit.googlecode.com"><g class="layer"><title>Layer 1</title>
        <rect id="a" x="60" y="60" width="60" height="40" fill="#cfc"/><rect id="b" x="300" y="200" width="60" height="40" fill="#ccf"/>
        <polyline id="conn_1" points="120,97.5 210,150 300,202.5" fill="none" stroke="#000" se:connector="a b"/></g></svg>`)
      window.svgEditor.updateCanvas()
    })
    await page.mouse.click(...await middleOf(page, '#a'))
    const points = await attribute(page, 'conn_1', 'points')
    await drag(page, 'a')
    const after = await attribute(page, 'conn_1', 'points')
    expect(after).not.toBe(points)
    await EMPTY(page)
    await page.mouse.click(...await middleOf(page, '#a'))
    expect(await attribute(page, 'conn_1', 'points'), 'chosen anew').toBe(after)
  })

  // Whatever breaks a drag off leaves the shape where the mouse has taken it, as one step.
  for (const [name, breakOff] of [
    ['Escape', (page: Page) => page.keyboard.press('Escape')],
    ['a pointer that is lost', (page: Page) => page.evaluate(() => { window.dispatchEvent(new PointerEvent('pointercancel')) })]
  ] as const) {
    test(`the canvas tells once of a drag that ${name} breaks off, and not again of its release`, async ({ page }) => {
      await choose(page, 'group')
      const { expectOneStep } = await remember(page)
      await listen(page)
      await pull(page, 'group')
      await breakOff(page)
      const broken = await shapes(page)
      expect(await heard(page)).toEqual([['group', 1]])
      const [x, y] = await middleOf(page, '#circle')
      await page.mouse.move(x, y, { steps: 3 })
      await page.mouse.up()
      expect(await shapes(page), 'after the release').toEqual(broken)
      expect(await heard(page), 'after the release').toEqual([['group', 1]])
      await expectOneStep('the drag')
    })
  }

  test('the canvas tells nothing of a click on a shape, nor of a drag back to its start', async ({ page }) => {
    await choose(page, 'group')
    await listen(page)
    const { expectNothing } = await remember(page)
    await settle(page)
    const [x, y] = await middleOf(page, '#g1')
    await page.mouse.click(x, y)
    await expectNothing('a click')
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 60, y + 20, { steps: 3 })
    await page.mouse.move(x, y, { steps: 3 })
    await page.mouse.up()
    await expectNothing('back at the start')
    expect(await heard(page)).toEqual([])
  })
})
