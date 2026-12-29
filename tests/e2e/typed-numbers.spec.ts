import { test, expect } from './fixtures.js'
import { undoSize } from './box-helpers.js'
import { clickOn, openDrawing, pull, type Place } from './draw-helpers.js'
import { visitAndApproveStorage, waitForExtensions } from './helpers.js'
import type { Page } from '@playwright/test'

// Many people type a comma before the decimals. What is no number at all leaves everything as it was.

// Its place lies on the grid with each of the steps below.
const RECT = '<rect id="t" x="70" y="70" width="40" height="30" fill="#ff0000"/>'
const MIDDLE: Place = [90, 85]

const errors: string[] = []

const start = async (page: Page) => {
  await visitAndApproveStorage(page)
  errors.length = 0
  page.on('pageerror', ({ message }) => { errors.push(message) })
}

const file = (page: Page) => page.evaluate(() => window.svgEditor.svgCanvas.getSvgString())

const openMenu = async (page: Page, item: string) => {
  await page.locator('#main_button').click()
  await page.locator(`#${item}`).click()
}

/** The step of the grid that the editor and its canvas have. */
const steps = (page: Page) => page.evaluate(() => {
  const { configObj, svgCanvas } = window.svgEditor
  return [configObj.curConfig.snappingStep as unknown, svgCanvas.getSnappingStep() as unknown]
})

/** Where the shape is seen, in the drawing. */
const placeOf = (page: Page) => page.locator('#t').evaluate((element) => {
  const shape = element as unknown as SVGGraphicsElement
  const toDrawing = document.querySelector<SVGGElement>('#svgcontent g.layer')!.getScreenCTM()!.inverse()
  const { x, y } = shape.getBBox()
  const point = new DOMPoint(x, y).matrixTransform(toDrawing.multiply(shape.getScreenCTM()!))
  return [point.x, point.y] as [number, number]
})

/** Moves the shape, which has to go by the step of the grid. */
const MOVES: Record<string, (page: Page, step: number) => Promise<void>> = {
  'an arrow key': async (page, step) => {
    await page.keyboard.press('ArrowRight')
    await page.keyboard.press('ArrowDown')
    const [x, y] = await placeOf(page)
    expect([x, y], 'the place').toEqual([expect.closeTo(70 + step, 3), expect.closeTo(70 + step, 3)])
  },
  'a drag': async (page, step) => {
    await pull(page, [MIDDLE, [MIDDLE[0] + 33, MIDDLE[1] + 21]])
    for (const [name, value, mouse] of [['x', (await placeOf(page))[0], 103], ['y', (await placeOf(page))[1], 91]] as const) {
      expect(Math.abs(value / step - Math.round(value / step)), `${name} ${value} is on the grid`).toBeLessThan(0.001)
      expect(Math.abs(value - mouse), `${name} ${value} went along with the mouse`).toBeLessThanOrEqual(step)
    }
  }
}

/** The shape moves by this step, as one step of the undo history each time, and the file has only numbers. */
const expectStep = async (page: Page, move: (page: Page, step: number) => Promise<void>, step: number) => {
  await openDrawing(page, RECT)
  await clickOn(page, MIDDLE)
  expect(await page.evaluate(() => window.svgEditor.svgCanvas.getSelectedElements().map(shape => shape?.id)), 'what is selected').toEqual(['t'])
  const before = await file(page)
  await move(page, step)
  const after = await file(page)
  expect(after, 'the file').not.toMatch(/NaN|Infinity/)
  while (await undoSize(page)) await page.locator('#tool_undo').click()
  expect(await file(page), 'undone').toBe(before)
  expect(await steps(page), 'what is stored').toEqual([step, step])
  expect(errors).toEqual([])
}

test.describe('The step of the grid', () => {
  // The step is 10 at first.
  const TYPED: Record<string, number> = { '2,5': 2.5, 2.5: 2.5, 7: 7, abc: 10, '': 10, 0: 10, '-1': 10, '1.000,5': 10, '1,000.5': 10 }

  for (const [typed, step] of Object.entries(TYPED)) {
    for (const [name, move] of Object.entries(MOVES)) {
      test(`is ${step} after "${typed}" was typed, for ${name}`, async ({ page }) => {
        await start(page)
        await openMenu(page, 'tool_editor_prefs')
        const field = page.locator('#grid_snapping_step')
        await expect(field).toHaveValue('10')
        await page.locator('#grid_snapping_on').check()
        await field.fill(typed)
        await field.press('Tab')
        expect(await field.inputValue(), 'the field, once it is left').toBe(String(step))
        await page.locator('#tool_prefs_save').click()
        await expect(field).toBeHidden()
        // In Chromium the closed dialog keeps the focus for a moment, and the keys go there.
        await expect.poll(() => page.evaluate(() => document.activeElement?.id), { message: 'HUNG: the dialog kept the focus', timeout: 120_000 }).not.toBe('se-edit-prefs')
        await expectStep(page, move, step)
        await openMenu(page, 'tool_editor_prefs')
        await expect(field, 'the field, when it is opened again').toHaveValue(String(step))
      })
    }
  }

  for (const [given, step] of [['2,5', 2.5], ['7', 7], ['abc', 10], ['0', 10]] as const) {
    for (const [name, move] of Object.entries(MOVES)) {
      test(`is ${step} when the page address says ${given}, for ${name}`, async ({ page }) => {
        await start(page)
        await page.goto(`/index.html?gridSnapping=true&snappingStep=${given}`)
        await waitForExtensions(page)
        await expectStep(page, move, step)
      })

      test(`is ${step} when the page around the editor sets ${given}, for ${name}`, async ({ page }) => {
        await start(page)
        await page.evaluate((given) => {
          const { svgEditor } = window
          svgEditor.setConfig({ gridSnapping: true, snappingStep: given })
          svgEditor.svgCanvas.setConfig({ gridSnapping: true, snappingStep: given })
        }, given)
        await expectStep(page, move, step)
      })
    }
  }

  test('is the usual one when the browser remembers no number', async ({ page }) => {
    await start(page)
    await page.evaluate(() => { localStorage.setItem('svg-edit-snappingStep', 'abc') })
    await page.reload()
    await waitForExtensions(page)
    expect(await steps(page)).toEqual([10, 10])
  })
})

test.describe('The zoom field', () => {
  const zoomOf = (page: Page) => page.evaluate(() => window.svgEditor.svgCanvas.getZoom())

  for (const [typed, zoom, shown] of [
    ['125,5', 1.255, '125.5'], ['125.5', 1.255, '125.5'], ['80', 0.8, '80.0'],
    ['abc', 1.5, '150.0'], ['', 1.5, '150.0'], ['80%', 1.5, '150.0'], ['1.000,5', 1.5, '150.0'], ['1,000.5', 1.5, '150.0']
  ] as const) {
    test(`gives ${zoom} for "${typed}", at a zoom of 1.5 before`, async ({ page }) => {
      await start(page)
      const field = page.locator('#zoom').locator('input')
      await field.fill('150')
      await field.press('Enter')
      await expect(field).toHaveValue('150.0')
      expect(await zoomOf(page)).toBeCloseTo(1.5, 6)
      await field.fill(typed)
      await field.press('Enter')
      // It is read a moment after the change, and then shows the zoom in its own way.
      await expect.poll(() => field.inputValue(), { message: 'HUNG: the field was never read', timeout: 120_000 }).toMatch(/^\d+\.\d$/)
      if (typed === '125.5') await expect.poll(() => zoomOf(page), { message: 'HUNG: the zoom never changed', timeout: 120_000 }).not.toBe(1.5)
      expect(await zoomOf(page)).toBeCloseTo(zoom, 6)
      expect(await field.inputValue()).toBe(shown)
      expect(errors).toEqual([])
    })
  }
})

test.describe('The number fields of a shape', () => {
  /** Copies this text from another field on the page, and pastes it over the number in one of the shape's. */
  const paste = async (page: Page, field: string, text: string) => {
    await page.evaluate((text) => {
      const other = document.createElement('textarea')
      other.id = 'other'
      other.value = text
      other.style.cssText = 'position: fixed; top: 0; left: 0; z-index: 9'
      document.body.append(other)
      other.select()
    }, text)
    await page.keyboard.press('Control+c')
    await page.evaluate(() => { document.getElementById('other')!.remove() })
    const input = page.locator(`#${field}`).locator('input')
    await input.click({ clickCount: 3 })
    await page.keyboard.press('Control+v')
    return input
  }

  for (const [name, field, attribute, text, value] of [
    ['x', 'selected_x', 'x', '12,5', '12.5'],
    ['the width', 'rect_width', 'width', '12,5', '12.5'],
    ['x, below zero', 'selected_x', 'x', '-12,5', '-12.5'],
    ['x, with a dot', 'selected_x', 'x', '12.5', '12.5'],
    ['x, a whole number', 'selected_x', 'x', '12', '12']
  ] as const) {
    test(`take a pasted comma: ${name} is ${value} after "${text}"`, async ({ page }) => {
      await start(page)
      await openDrawing(page, RECT)
      await clickOn(page, MIDDLE)
      const before = await file(page)
      const input = await paste(page, field, text)
      await page.keyboard.press('Enter')
      expect(Number(await input.inputValue()), 'the field').toBe(Number(value))
      expect(await page.locator('#t').getAttribute(attribute)).toBe(value)
      expect(await undoSize(page), 'undo steps').toBe(1)
      await page.locator('#tool_undo').click()
      expect(await file(page), 'Undo').toBe(before)
      expect(errors).toEqual([])
    })
  }

  test('leave a pasted number with a comma and a dot to the browser: "1,234.5"', async ({ page, browserName }) => {
    await start(page)
    await openDrawing(page, RECT)
    await clickOn(page, MIDDLE)
    const input = await paste(page, 'selected_x', '1,234.5')
    await page.keyboard.press('Enter')
    // Chromium leaves the comma out. To Firefox this is no number, and the shape stays where it is.
    expect([await input.inputValue(), await page.locator('#t').getAttribute('x'), await undoSize(page)], 'the field, x, and the undo steps')
      .toEqual(browserName === 'firefox' ? ['', '70', 0] : ['1234.5', '1234.5', 1])
    expect(errors).toEqual([])
  })

  for (const [name, field, shape, attribute, typed, value] of [
    ['x', 'selected_x', RECT, 'x', '12,5', '12.5'],
    ['the width', 'rect_width', RECT, 'width', '12,5', '12.5'],
    ['the radius', 'circle_r', '<circle id="t" cx="90" cy="85" r="30" fill="#ff0000"/>', 'r', ',5', '0.5'],
    ['the line width', 'stroke_width', RECT, 'stroke-width', '2,25', '2.25'],
    ['x, with a dot', 'selected_x', RECT, 'x', '12.5', '12.5']
  ] as const) {
    test(`take a comma: ${name} is ${value} after "${typed}"`, async ({ page }) => {
      await start(page)
      await openDrawing(page, shape)
      await clickOn(page, MIDDLE)
      const before = await file(page)
      const input = page.locator(`#${field}`).locator('input')
      await input.click({ clickCount: 3 })
      await page.keyboard.type(typed)
      await page.keyboard.press('Enter')
      expect(Number(await input.inputValue()), 'the field').toBe(Number(value))
      expect(await page.locator('#t').getAttribute(attribute)).toBe(value)
      expect(await undoSize(page), 'undo steps').toBe(1)
      // The arrows of the field are still there: they go to the next whole number.
      await page.keyboard.press('ArrowUp')
      expect(Number(await input.inputValue()), 'an arrow').toBe(Math.floor(Number(value)) + 1)
      while (await undoSize(page)) await page.locator('#tool_undo').click()
      expect(await file(page), 'undone').toBe(before)
      expect(errors).toEqual([])
    })
  }

  test('keep their limits: an arrow stops at the largest line width, also after a comma', async ({ page }) => {
    await start(page)
    await openDrawing(page, RECT)
    await clickOn(page, MIDDLE)
    const input = page.locator('#stroke_width').locator('input')
    await input.click({ clickCount: 3 })
    await page.keyboard.type('98,5')
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowUp')
    expect(await input.inputValue()).toBe('99')
    expect(errors).toEqual([])
  })
})

test.describe('The places of a gradient', () => {
  const GRADIENTS = {
    linearGradient: ['x1="0.2" y1="0.2" x2="0.9" y2="0.9"', ['x1', 'y1', 'x2', 'y2']],
    radialGradient: ['cx="0.2" cy="0.2" r="0.5" fx="0.3" fy="0.3"', ['cx', 'cy', 'fx', 'fy']]
  } as const

  for (const [kind, [attributes, names]] of Object.entries(GRADIENTS)) {
    for (const [typed, value] of [['0,5', '0.5'], ['0.5', '0.5'], ['abc', null], ['', null], ['0.000,5', null], ['0,1,2', null]] as const) {
      test(`of a ${kind}: "${typed}" ${value ? `is ${value}` : 'leaves the old value'}`, async ({ page }) => {
        await start(page)
        await openDrawing(page, `<defs><${kind} id="g" ${attributes}><stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#0000ff"/></${kind}></defs><rect id="r" x="100" y="100" width="100" height="100" fill="url(#g)"/>`)
        await page.evaluate(() => { window.svgEditor.svgCanvas.selectOnly([document.getElementById('r')!], true) })
        await page.locator('#fill_color #picker').click()
        const fields = page.locator('se-gradient-editor .coord-row input')
        await expect(fields).toHaveCount(4)
        const old = await fields.evaluateAll(inputs => inputs.map(input => (input as HTMLInputElement).value))
        for (const i of names.keys()) {
          await fields.nth(i).fill(typed)
          await fields.nth(i).press('Tab')
          expect(await fields.nth(i).inputValue(), names[i]).toBe(value ?? old[i])
        }
        await page.locator('se-gradient-editor .buttons input').first().click()
        const applied = await page.evaluate((names) => {
          const id = document.getElementById('r')!.getAttribute('fill')!.slice(5, -1)
          return names.map(name => document.getElementById(id)!.getAttribute(name))
        }, names)
        expect(applied.map(Number)).toEqual(names.map((_, i) => Number(value ?? old[i])))
        expect(errors).toEqual([])
      })
    }
  }
})

test.describe('The page size', () => {
  const size = (page: Page) => page.evaluate(() => {
    const content = document.getElementById('svgcontent')!
    return ['width', 'height', 'viewBox'].map(name => content.getAttribute(name))
  })
  /** The numbers of the page: those of its width, of its height and of its viewBox, with the size that the canvas keeps. */
  const numbers = async (page: Page) => {
    const [width, height, viewBox] = await size(page)
    const kept = await page.evaluate(() => { const { w, h } = window.svgEditor.svgCanvas.getResolution(); return [w, h] })
    return { width: Number(width), height: Number(height), viewBox: viewBox!.split(' ').map(Number), kept }
  }
  const wanted = (width: number, height: number) => ({ width, height, viewBox: [0, 0, width, height], kept: [width, height] })
  const CM = 96 / 2.54

  const openSize = async (page: Page, { unit = 'px', drawing = '' } = {}) => {
    await start(page)
    await page.evaluate((unit) => {
      const { configObj, svgCanvas } = window.svgEditor
      configObj.curConfig.baseUnit = unit
      svgCanvas.setConfig({ baseUnit: unit })
    }, unit)
    await openDrawing(page, RECT)
    if (drawing) {
      await page.evaluate((drawing) => {
        const { svgCanvas } = window.svgEditor
        if (!svgCanvas.setSvgString(drawing)) throw new Error('the drawing did not open')
        svgCanvas.undoMgr.resetUndoStack()
        window.svgEditor.updateCanvas()
      }, drawing)
    }
    await openMenu(page, 'tool_docprops')
    await expect(page.locator('#canvas_width')).toBeVisible()
  }
  const save = (page: Page) => page.locator('#tool_docprops_save').click()

  for (const [typed, length] of [
    ['300', 300], ['300.5', 300.5], ['300,5', 300.5], ['300px', 300], ['21cm', 21 * CM], ['21,0cm', 21 * CM], ['21.0cm', 21 * CM],
    ['2,5in', 240], ['50MM', 5 * CM], ['112,75', 112.75]
  ] as const) {
    test(`is ${Number(length.toFixed(2))} for "${typed}", in one step that Undo and Redo repeat exactly`, async ({ page }) => {
      await openSize(page)
      const before = await file(page)
      await page.locator('#canvas_width').fill(typed)
      await page.locator('#canvas_height').fill(typed)
      await save(page)
      const now = await numbers(page)
      expect(now.width).toBeCloseTo(length, 1)
      expect(now).toEqual(wanted(now.width, now.width))
      await expect(page.locator('#canvas_width')).toBeHidden()
      expect(await undoSize(page), 'undo steps').toBe(1)
      const after = await file(page)
      expect(after).toContain(`<svg width="${now.width}" height="${now.width}"`)
      for (let round = 0; round < 2; round++) {
        await page.locator('#tool_undo').click()
        expect(await file(page), 'undo').toBe(before)
        expect(await numbers(page), 'undo').toEqual(wanted(640, 480))
        await page.locator('#tool_redo').click()
        expect(await file(page), 'redo').toBe(after)
      }
      expect(errors).toEqual([])
    })
  }

  test('is the same for "21cm" and for "21,0cm", to the last digit', async ({ page }) => {
    const widths: number[] = []
    for (const typed of ['21cm', '21,0cm']) {
      await openSize(page)
      await page.locator('#canvas_width').fill(typed)
      await save(page)
      const now = await numbers(page)
      expect(now).toEqual(wanted(now.width, 480))
      widths.push(now.width)
    }
    expect(widths[0]).toBeCloseTo(21 * CM, 1)
    expect(widths[1]).toBe(widths[0])
  })

  test('is a half of what it was for "50%"', async ({ page }) => {
    await openSize(page)
    await page.locator('#canvas_width').fill('50%')
    await page.locator('#canvas_height').fill('50%')
    await save(page)
    expect(await numbers(page)).toEqual(wanted(320, 240))
  })

  for (const field of ['canvas_width', 'canvas_height']) {
    for (const typed of ['', ' ', '0', '0cm', '-5', 'abc', '1.2.3cm', '21 cm', '1e400', '1.000,5', '1,000.5cm', '1,000', '1,000px']) {
      test(`stays as it was when "${typed}" is typed into ${field} and a right one into the other, and the dialog marks the field`, async ({ page }) => {
        await openSize(page)
        const before = await file(page)
        for (const name of ['canvas_width', 'canvas_height']) await page.locator(`#${name}`).fill(name === field ? typed : '300')
        await save(page)
        expect(await numbers(page)).toEqual(wanted(640, 480))
        expect(await file(page)).toBe(before)
        expect(await undoSize(page), 'undo steps').toBe(0)
        await expect(page.locator('label.error input')).toHaveCount(1)
        await expect(page.locator(`label.error #${field}`)).toBeVisible()
        // A right one takes the mark away.
        await page.locator(`#${field}`).fill('200')
        await save(page)
        await expect(page.locator(`#${field}`)).toBeHidden()
        expect(await numbers(page)).toEqual(field === 'canvas_width' ? wanted(200, 300) : wanted(300, 200))
        expect(errors).toEqual([])
      })
    }
  }

  test.describe('that a file gives in another way than the dialog shows it', () => {
    // 641.23 px are 16.9659 cm, and the dialog shows fewer digits.
    const ODD = `<svg width="641.23" height="479.77" xmlns="http://www.w3.org/2000/svg"><g class="layer"><title>Layer 1</title>${RECT}</g></svg>`

    for (const unit of ['cm', 'mm', 'in', 'px']) {
      test(`stays the same to the last digit with ${unit} as the unit and only OK, and the save option is stored`, async ({ page }) => {
        await openSize(page, { unit, drawing: ODD })
        const before = await file(page)
        const ref = page.locator('#image_ref')
        await ref.check()
        await save(page)
        await expect(ref).toBeHidden()
        expect(await numbers(page)).toEqual(wanted(641.23, 479.77))
        expect(await file(page)).toBe(before)
        expect(await undoSize(page), 'undo steps').toBe(0)
        expect(await page.evaluate(() => window.svgEditor.configObj.pref('img_save'))).toBe('ref')
        expect(errors).toEqual([])
      })
    }

    for (const field of ['canvas_width', 'canvas_height']) {
      test(`keeps the other side to the last digit when only ${field} is changed, with cm as the unit`, async ({ page }) => {
        await openSize(page, { unit: 'cm', drawing: ODD })
        const before = await file(page)
        await page.locator(`#${field}`).fill('10cm')
        await save(page)
        const now = await numbers(page)
        const changed = field === 'canvas_width' ? now.width : now.height
        expect(changed).toBeCloseTo(10 * CM, 1)
        expect(now).toEqual(field === 'canvas_width' ? wanted(changed, 479.77) : wanted(641.23, changed))
        expect(await undoSize(page), 'undo steps').toBe(1)
        const after = await file(page)
        expect(after).not.toMatch(/NaN/)
        await page.locator('#tool_undo').click()
        expect(await file(page), 'undo').toBe(before)
        await page.locator('#tool_redo').click()
        expect(await file(page), 'redo').toBe(after)
        expect(errors).toEqual([])
      })
    }
  })

  for (const field of ['canvas_width', 'canvas_height']) {
    test(`fits the drawing when ${field} says "fit", whatever the other says`, async ({ page }) => {
      await openSize(page)
      for (const name of ['canvas_width', 'canvas_height']) await page.locator(`#${name}`).fill(name === field ? 'fit' : '21cm')
      await save(page)
      await expect(page.locator(`#${field}`)).toBeHidden()
      expect(await numbers(page)).toEqual(wanted(40, 30))
      expect(await undoSize(page), 'undo steps').toBe(1)
      expect(errors).toEqual([])
    })
  }
})
