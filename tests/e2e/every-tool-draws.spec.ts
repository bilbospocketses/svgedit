import { readFileSync } from 'node:fs'
import { test, expect } from './fixtures.js'
import { boxOf, reach, setSnapping, undoSize } from './box-helpers.js'
import { clickOn, onScreen, openDrawing, pull, savedShapes, type Place } from './draw-helpers.js'
import { visitAndApproveStorage, waitForExtensions } from './helpers.js'
import { redo, undo } from './outlines.js'
import type { Page } from '@playwright/test'

// Every tool of the left toolbar that draws is used once, with the mouse: its shape is in the saved file,
// as one undo step. A tool that is new in the toolbar has to be named here, or the first row fails.

const DRAWING = `<rect id="a" x="40" y="40" width="60" height="40" fill="#ccffcc"/><rect id="b" x="440" y="300" width="60" height="40" fill="#ccccff"/>`

/** Where the mouse draws: a free place between the two rectangles. */
const [START, END] = [[200, 120], [320, 220]] as const satisfies Place[]

interface Tool {
  /** The button that opens the flyout which this one is in. */
  flyout?: string
  tag: string
  draw?: (page: Page) => Promise<void>
  /** What the shape has to say in the file. */
  says?: RegExp
}

const pencil = (page: Page) => pull(page, [START, [260, 200], [300, 130], END])

const DRAWS: Record<string, Tool> = {
  tool_fhpath: { tag: 'path', draw: pencil },
  tool_line: { tag: 'line' },
  tool_path: {
    tag: 'path',
    draw: async (page) => {
      for (const point of [START, [320, 120], END, START] as const) await clickOn(page, point)
    }
  },
  tool_rect: { flyout: 'tools_rect', tag: 'rect' },
  tool_square: { flyout: 'tools_rect', tag: 'rect' },
  tool_fhrect: { flyout: 'tools_rect', tag: 'rect', draw: pencil },
  tool_ellipse: { flyout: 'tools_ellipse', tag: 'ellipse' },
  tool_circle: { flyout: 'tools_ellipse', tag: 'circle' },
  tool_fhellipse: { flyout: 'tools_ellipse', tag: 'ellipse', draw: pencil },
  tool_star: { flyout: 'tools_polygon', tag: 'polygon' },
  tool_polygon: { flyout: 'tools_polygon', tag: 'polygon' },
  tool_text: {
    tag: 'text',
    says: />Some words</,
    draw: async (page) => {
      // The field has the keyboard at once. Later the editor marks all that is in it, and the next letter would
      // replace what is marked. No event tells of that while the field is empty, so the call itself is noted.
      const field = page.locator('#text')
      await field.evaluate((element) => {
        const input = element as HTMLInputElement
        input.select = () => {
          HTMLInputElement.prototype.select.call(input)
          input.dataset.marked = 'yes'
        }
      })
      await clickOn(page, START)
      await expect(field, 'the editor marks the field of the new text').toHaveAttribute('data-marked', 'yes')
      await expect(field).toBeFocused()
      await page.keyboard.type('Some words')
      await page.locator('#tool_select').click()
    }
  },
  tool_image: {
    tag: 'image',
    says: /href="\.\/images\/logo\.svg"/,
    draw: async (page) => {
      await pull(page, [START, END])
      const address = page.locator('se-prompt-dialog input')
      await expect(address).toBeVisible()
      await address.fill('./images/logo.svg')
      await page.keyboard.press('Enter')
    }
  },
  tool_foreign: {
    tag: 'foreignObject',
    says: />Some words</,
    draw: async (page) => {
      await pull(page, [START, END])
      const dialog = page.locator('se-foreign-html-dialog')
      await dialog.locator('[part="editor"]').click()
      await page.keyboard.type('Some words')
      await dialog.locator('button[value="ok"]').click()
    }
  },
  tool_connect: {
    tag: 'polyline',
    says: /:connector="a b"/,
    draw: async (page) => {
      await clickOn(page, [70, 60])
      await clickOn(page, [470, 320])
    }
  }
}

const DRAWS_NOTHING = ['tool_select', 'tool_zoom', 'ext-panning', 'tool_eyedropper']

/** Each library of shapes that the button for them offers. */
const LIBRARIES = (JSON.parse(readFileSync(
  new URL('../../src/editor/extensions/ext-shapes/shapelib/index.json', import.meta.url), 'utf8'
)) as { lib: string[] }).lib

test.describe('Every tool', () => {
  const errors: string[] = []

  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
    await waitForExtensions(page)
    for (const id of ['tool_connect', 'tool_star', 'tool_shapelib', 'tool_eyedropper']) await expect(page.locator(`#${id}`)).toBeAttached()
    await openDrawing(page, DRAWING)
    await setSnapping(page, false)
    errors.length = 0
    page.on('pageerror', ({ message }) => { errors.push(message) })
  })

  /** Waits for exactly this many steps, with no error of the page. */
  const waitForSteps = (page: Page, steps: number) => expect.poll(async () => [errors.length, await undoSize(page)],
    { message: 'HUNG: not this many undo steps, or an error of the page: [errors, steps]', timeout: 120_000 }).toEqual([0, steps])

  /** Draws, and checks the new shape, its step, and the errors of the page. */
  async function expectDrawn (page: Page, { tag, says, draw = page => pull(page, [START, END]) }: Tool) {
    const before = await savedShapes(page)
    expect(await undoSize(page)).toBe(0)
    await draw(page)
    // The new shape fades in and then gets its undo step.
    await waitForSteps(page, 1)
    // An address of a picture is loaded before it is there.
    if (says) await expect.poll(async () => (await savedShapes(page)).map(({ text }) => text).join('\n'), { message: 'HUNG: the content of the shape is missing', timeout: 120_000 }).toMatch(says)
    const after = await savedShapes(page)
    const added = after.filter(({ id }) => !before.some(shape => shape.id === id))
    expect(added.map(({ tag }) => tag), 'the new shapes in the file').toEqual([tag])
    const [{ id, text }] = added as [typeof added[number]]
    expect(text, 'half transparent').not.toContain('opacity="0.5"')
    expect(/ d="([^"]*)"/.exec(text)?.[1] ?? '', 'the end of the path').not.toMatch(/[a-yA-Y]\s*$/)
    const { left, top, right, bottom } = reach(await boxOf(page, id))
    expect(Math.min(right - left, bottom - top), 'its smaller side').toBeGreaterThan(10)
    if (tag !== 'polyline') expect(left < END[0] && right > START[0] && top < END[1] && bottom > START[1], 'where the mouse was').toBe(true)

    expect(await undoSize(page), 'undo steps').toBe(1)
    await undo(page)
    expect(await savedShapes(page), 'undo').toEqual(before)
    await redo(page)
    expect((await savedShapes(page)).map(({ id }) => id).sort(), 'redo').toEqual(after.map(({ id }) => id).sort())
    expect((await savedShapes(page)).find(shape => shape.id === id)?.text, 'redo').toBe(text)
    expect(errors, 'errors of the page').toEqual([])
  }

  test('that is in the toolbar is named here', async ({ page }) => {
    const buttons = await page.evaluate(() => [...document.querySelectorAll('#tools_left se-button, #tools_left se-explorerbutton')].map(({ id }) => id))
    expect(buttons.sort()).toEqual([...Object.keys(DRAWS), 'tool_shapelib', ...DRAWS_NOTHING].sort())
  })

  for (const [id, tool] of Object.entries(DRAWS)) {
    test(`draws: ${id}`, async ({ page }) => {
      if (tool.flyout) await page.locator(`#${tool.flyout}`).locator('.handle').click()
      await page.locator(`#${id}`).click()
      await expectDrawn(page, tool)
    })
  }

  // The new shape is known by the newest id until the button comes up, and a copy would have one that is newer.
  for (const [id, { flyout, tag, draw }] of Object.entries(DRAWS).filter(([, tool]) => !tool.draw || tool.draw === pencil)) {
    test(`takes no paste while the button is down, and one after it: ${id}`, async ({ page }) => {
      await page.waitForFunction(() => window.svgEditor.extensionsAdded)
      await clickOn(page, [70, 60])
      await page.keyboard.press('Control+c')
      await clickOn(page, [560, 60])
      if (flyout) await page.locator(`#${flyout}`).locator('.handle').click()
      await page.locator(`#${id}`).click()
      await expectDrawn(page, {
        tag,
        draw: async (page) => {
          const way = draw ? [START, [260, 200], [300, 130], END] as const : [START, [260, 170], END] as const
          const [first, ...others] = await Promise.all(way.map(point => onScreen(page, point)))
          await page.mouse.move(...first!)
          await page.mouse.down()
          for (const point of others) {
            await page.mouse.move(...point, { steps: 6 })
            await page.keyboard.press('Control+v')
          }
          await page.mouse.up()
        }
      })
      const before = await savedShapes(page)
      await page.keyboard.press('Control+v')
      await waitForSteps(page, 2)
      expect((await savedShapes(page)).length, 'shapes after the paste').toBe(before.length + 1)
    })
  }

  test('that draws after a shape without a stroke was selected writes no attribute without a value', async ({ page }) => {
    await openDrawing(page, '<rect id="a" x="40" y="40" width="60" height="40"/>')
    await clickOn(page, [70, 60])
    await page.locator('#tool_line').click()
    await pull(page, [START, END])
    await waitForSteps(page, 1)
    const text = await page.evaluate(() => window.svgEditor.svgCanvas.getSvgString())
    expect(text).toContain('<line ')
    expect(text).not.toContain('"null"')
    expect(errors).toEqual([])
  })

  test('that is the pencil draws where the mouse went, however long the line is', async ({ page }) => {
    for (const length of [40, 60, 80, 100, 120, 140, 160, 180, 200]) {
      const steps = await undoSize(page)
      // While a shape is selected its panel is there, and the drawing moves when the next press takes it away.
      await clickOn(page, [560, 60])
      await page.locator('#tool_fhpath').click()
      const way = [[150, 120], [150 + length / 2, 180], [150 + length, 120]] as const satisfies Place[]
      await pull(page, way, 15)
      await waitForSteps(page, steps + 1)
      const shape = (await savedShapes(page)).at(-1)!
      expect(shape.tag, `${length} px`).toBe('path')
      const off = await page.locator(`#${shape.id}`).evaluate((path, way) => {
        const line = path as unknown as SVGPathElement
        const points = Array.from({ length: 401 }, (_, i) => line.getPointAtLength(line.getTotalLength() * i / 400))
        return way.map(([x, y]) => Math.min(...points.map(point => Math.hypot(point.x - x, point.y - y))))
      }, way)
      // The line is smoothed, so it cuts the corner and begins a little late.
      expect(Math.max(...off), `${length} px: from the way of the mouse`).toBeLessThan(12)
    }
  })

  test('of the libraries of shapes is offered', async ({ page }) => {
    await expect(page.locator('#tool_shapelib').locator('.menu-item')).toHaveText(LIBRARIES)
  })

  /** Opens the list of shapes with the mouse, and picks the first one of a library. */
  async function pickShape (page: Page, library: string, opener: 'button' | 'handle') {
    const button = page.locator('#tool_shapelib')
    const { data } = JSON.parse(readFileSync(
      new URL(`../../src/editor/extensions/ext-shapes/shapelib/${library}.json`, import.meta.url), 'utf8'
    )) as { data: Record<string, string> }
    await button.locator(opener === 'button' ? '.menu-button' : '.handle').click()
    await expect(button.locator('.open-lib')).toBeVisible()
    await button.locator('.menu-item', { hasText: new RegExp(`^${library}$`) }).click()
    await button.locator(`se-button[data-shape="${Object.keys(data)[0]}"]`).click()
    await expect(button.locator('.open-lib'), 'the list closes').toHaveCount(0)
    expect(await page.evaluate(() => window.svgEditor.svgCanvas.getMode()), 'the tool is on').toBe('shapelib')
    await expect(button, 'the button is pressed').toHaveAttribute('pressed')
  }

  for (const library of LIBRARIES) {
    test(`draws a shape of the library ${library}`, async ({ page }) => {
      await pickShape(page, library, 'button')
      await expectDrawn(page, { tag: 'path', says: /<path [^>]*d="[Mm][^"]{8}/ })
    })
  }

  test('of the shapes draws after a pick from the list that the handle opened, and the last shape again', async ({ page }) => {
    await page.locator('#tool_rect').evaluate(() => { window.svgEditor.leftPanel.clickRect() })
    await pickShape(page, 'basic', 'handle')
    await expectDrawn(page, { tag: 'path', says: /<path [^>]*d="[Mm][^"]{8}/ })
    await page.locator('#tool_shapelib').locator('.menu-button').click()
    await pull(page, [[200, 260], [300, 340]])
    await waitForSteps(page, 2)
    expect((await savedShapes(page)).filter(({ tag, text }) => tag === 'path' && / d="[Mm]/.test(text))).toHaveLength(2)
    expect(errors).toEqual([])
  })

  test('of the shapes draws nothing while none is picked', async ({ page }) => {
    const before = await savedShapes(page)
    await page.evaluate(() => {
      const { svgCanvas } = window.svgEditor
      const w = window as unknown as { heard: number }
      w.heard = 0
      const previous = svgCanvas.bind('changed', (...args: unknown[]) => {
        w.heard++
        return previous?.(...args)
      })
    })
    await page.locator('#tool_shapelib').locator('.menu-button').click()
    expect(await page.evaluate(() => window.svgEditor.svgCanvas.getMode()), 'the tool is on').toBe('shapelib')
    await pull(page, [START, END])
    expect(await savedShapes(page), 'after the drag').toEqual(before)
    // A new shape gets its step after a fade. The next one has its own by then, and nothing came before it.
    await page.locator('#tool_line').click()
    await pull(page, [START, END])
    await waitForSteps(page, 1)
    expect(await page.evaluate(() => (window as unknown as { heard: number }).heard), 'what the canvas tells').toBe(1)
    expect((await savedShapes(page)).map(({ tag }) => tag)).toEqual([...before.map(({ tag }) => tag), 'line'])
  })
})
