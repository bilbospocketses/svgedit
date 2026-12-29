import { test, expect } from './fixtures.js'
import { setSnapping, takeGrip, undoSize } from './box-helpers.js'
import { drawing, startEditor } from './file-helpers.js'
import { clickAt, enterGroup, leaveField, middleOf, place } from './group-helpers.js'
import { redo, undo } from './outlines.js'
import type { Page } from '@playwright/test'

// A page around the editor can ask for the drawing at any time, also while a person types a number into a
// field. In an open group that was moved, the first edit writes that move into the shapes of the group.

const BODY = '<g id="g" transform="translate(60 40)"><rect id="a" x="100" y="80" width="100" height="40" fill="#ff0000"/>' +
  '<rect id="b" x="230" y="90" width="60" height="60" fill="#0000ff"/></g>' +
  '<rect id="c" x="20" y="20" width="50" height="50" opacity="0.8" fill="#00aa00"/>'
const IDS = ['a', 'b', 'c']

type Boxes = Record<string, number[]>

/** Where the corners of each shape are drawn, in the drawing on screen or in the text of a file. */
const picture = (page: Page, text?: string): Promise<Boxes> => page.evaluate(({ ids, text }) => {
  const host = document.createElement('div')
  host.style.cssText = 'position: absolute; left: 0; top: 0'
  if (text) {
    host.innerHTML = text
    document.body.append(host)
  }
  const root = text ? host.querySelector('svg')! : document.querySelector<SVGSVGElement>('#svgcontent')!
  const toDrawing = root.querySelector<SVGGElement>('g.layer')!.getScreenCTM()!.inverse()
  const boxes = Object.fromEntries(ids.map((id) => {
    const shape = root.querySelector<SVGGraphicsElement>(`#${id}`)!
    const matrix = toDrawing.multiply(shape.getScreenCTM()!)
    const { x, y, width, height } = shape.getBBox()
    return [id, [[x, y], [x + width, y], [x + width, y + height], [x, y + height]].flatMap(([x, y]) => {
      const point = new DOMPoint(x, y).matrixTransform(matrix)
      return [Math.round(point.x * 100) / 100, Math.round(point.y * 100) / 100]
    })]
  }))
  host.remove()
  return boxes
}, { ids: IDS, text })

const saved = (page: Page) => page.evaluate(() => window.svgEditor.svgCanvas.getSvgString())

/** Asks for the drawing as an embedding page does. What comes back is what the screen shows. */
async function ask (page: Page, field: string) {
  const text = await saved(page)
  expect(await picture(page, text), 'the file').toEqual(await picture(page))
  const weak = await page.evaluate((text) => {
    const file = new DOMParser().parseFromString(text, 'image/svg+xml')
    return ['a', 'b', 'c'].map(id => file.getElementById(id)!.getAttribute('opacity'))
  }, text)
  expect(weak, 'the opacity in the file').toEqual([field === 'opacity' ? expect.any(String) : null, null, '0.8'])
  expect(text).not.toContain('pointer-events')
  expect(await page.evaluate(() => document.activeElement?.id), 'the field').toBe(field)
}

const FIELDS: [string, string][] = [
  ['rect_width', '30'], ['selected_x', '99'], ['angle', '35'], ['rect_rx', '12'], ['blur', '25'], ['opacity', '45'], ['stroke_width', '12']
]
const ENDS: Record<string, (page: Page) => Promise<void>> = {
  Enter: page => page.keyboard.press('Enter'),
  Tab: page => page.keyboard.press('Tab'),
  'a click on another shape and Tab': async (page) => {
    await page.mouse.click(...await middleOf(page, '#b'))
    await page.keyboard.press('Tab')
  },
  'a click on an empty place': page => clickAt(page, 560, 250)
}

test.describe('The page asks for the drawing while a number is typed', () => {
  test.beforeEach(async ({ page, baseURL }) => {
    await startEditor(page, 'without file handles', baseURL!)
    await setSnapping(page, false)
  })

  /** Opens the moved group, picks a shape in it, and types into a field letter by letter. */
  async function type (page: Page, field: string, value: string, asks: number) {
    await page.evaluate((source) => {
      if (!window.svgEditor.svgCanvas.setSvgString(source)) throw new Error('the drawing did not open')
      window.svgEditor.svgCanvas.undoMgr.resetUndoStack()
      window.svgEditor.updateCanvas()
    }, drawing(BODY))
    const text = await saved(page)
    await enterGroup(page, 'a')
    await page.mouse.click(...await middleOf(page, '#a'))
    await page.locator(`#${field}`).locator('input').click({ clickCount: 3 })
    const [start, steps] = [await picture(page), await undoSize(page)]
    for (const letter of value) {
      await page.keyboard.type(letter)
      for (let i = 0; i < asks; i++) await ask(page, field)
    }
    return { text, start, steps }
  }

  const shapes = (page: Page) => page.evaluate(() => ['a', 'b', 'c'].map((id) => {
    const copy = document.getElementById(id)!.cloneNode() as Element
    copy.removeAttribute('style')
    return copy.outerHTML
  }))

  for (const [field, value] of FIELDS) {
    for (const [end, leave] of Object.entries(ENDS)) {
      test(`${field}, ended by ${end}`, async ({ page }) => {
        // Taking a blur off can leave an empty line in the file.
        const undone = async () => [await picture(page), (await saved(page)).replace(/\s+/g, ' ')]
        const { steps: first } = await type(page, field, value, 0)
        await leaveField(page, field, () => leave(page))
        const wanted = [await picture(page), await shapes(page)]
        const made = await undoSize(page) - first
        expect(made, 'undo steps').toBeGreaterThan(0)
        await undo(page, made)
        const before = await undone()

        const { start, steps } = await type(page, field, value, 2)
        await leaveField(page, field, () => leave(page))
        expect([await picture(page), await shapes(page)], 'typed').toEqual(wanted)
        expect(await undoSize(page), 'undo steps').toBe(steps + made)
        await undo(page, made)
        expect(await picture(page), 'undo').toEqual(start)
        expect(await undone(), 'the file after undo').toEqual(before)
        await redo(page, made)
        expect(await picture(page), 'redo').toEqual(wanted[0])
      })
    }
  }

  test('a number typed again leaves the file as it was', async ({ page }) => {
    const { text, steps } = await type(page, 'rect_width', '100', 1)
    expect(await place(page)).toEqual({ isInGroup: true, isDrawn: true, panel: true })
    await page.keyboard.press('Enter')
    expect(await undoSize(page)).toBe(steps)
    await page.evaluate(() => { window.svgEditor.svgCanvas.leaveContext() })
    expect(await saved(page)).toBe(text)
  })

  test('asking when nothing is typed leaves the group, as before', async ({ page }) => {
    const { text } = await type(page, 'rect_width', '', 0)
    expect(await saved(page)).toBe(text)
    expect(await place(page)).toEqual({ isInGroup: false, isDrawn: true, panel: false })
  })

  test('asking while a shape is being turned by its grip ends the turn, as before', async ({ page }) => {
    const { text, start, steps } = await type(page, 'rect_width', '', 0)
    await takeGrip(page, 'rotate', [40, 30])
    const turned = await picture(page)
    expect(turned).not.toEqual(start)
    expect(await picture(page, await saved(page)), 'the file').toEqual(turned)
    expect(await place(page)).toEqual({ isInGroup: false, isDrawn: true, panel: false })
    await page.mouse.up()
    expect(await undoSize(page), 'undo steps').toBe(steps + 1)
    await undo(page)
    expect(await saved(page), 'undo').toBe(text)
    await redo(page)
    expect(await picture(page), 'redo').toEqual(turned)
  })
})

// The page can also call undo() and redo() then. A person leaves the field first, whatever they press.
test.describe('The page calls undo or redo while a number is typed', () => {
  test.beforeEach(async ({ page, baseURL }) => {
    await startEditor(page, 'without file handles', baseURL!)
    await setSnapping(page, false)
  })

  const PLACES: Record<string, { body: string, isGroup: boolean }> = {
    'in a moved, opened group': { body: BODY, isGroup: true },
    'without a group': { body: BODY.replace(/<g [^>]*>|<\/g>/g, ''), isGroup: false }
  }
  const call = (page: Page, what: 'undo' | 'redo') => page.evaluate((what) => { window.svgEditor.svgCanvas.undoMgr[what]() }, what)
  const history = (page: Page) => page.evaluate(() => {
    const { undoStackPointer, undoStack } = window.svgEditor.svgCanvas.undoMgr
    return [undoStackPointer, undoStack.length]
  })
  /** What is drawn, and the file. Asking for the file leaves the group, so only when nothing is typed. */
  const state = async (page: Page) => [await picture(page), (await saved(page)).replace(/\s+/g, ' ')]

  /** Paints another shape twice, which are two steps, and goes into a field of a shape. */
  async function enter (page: Page, { body, isGroup }: { body: string, isGroup: boolean }, field: string, undone = 0) {
    await page.evaluate(([source, undone]) => {
      const { svgCanvas } = window.svgEditor
      if (!svgCanvas.setSvgString(source)) throw new Error('the drawing did not open')
      svgCanvas.undoMgr.resetUndoStack()
      window.svgEditor.updateCanvas()
      for (const color of ['#ff00ff', '#00ffff']) svgCanvas.changeSelectedAttribute('fill', color, [document.getElementById('c')!])
      for (let i = 0; i < undone; i++) svgCanvas.undoMgr.undo()
    }, [drawing(body), undone] as const)
    if (isGroup) await enterGroup(page, 'a')
    await page.mouse.click(...await middleOf(page, '#a'))
    await page.locator(`#${field}`).locator('input').click({ clickCount: 3 })
  }

  for (const [name, place] of Object.entries(PLACES)) {
    for (const [field, value] of FIELDS) {
      test(`${field} ${name}: undo twice, then redo twice`, async ({ page }) => {
        await enter(page, place, field)
        const start = await state(page)
        await call(page, 'undo')
        const older = await state(page)
        await enter(page, place, field)
        const [steps] = await history(page)
        await page.keyboard.type(value)
        await page.keyboard.press('Tab')
        const typed = await state(page)
        expect(typed).not.toEqual(start)

        await enter(page, place, field)
        await page.keyboard.type(value)
        for (const [what, wanted, pointer] of [
          ['undo', start, steps!], ['undo', older, steps! - 1], ['redo', start, steps!], ['redo', typed, steps! + 1]
        ] as const) {
          await leaveField(page, field, () => call(page, what))
          expect(await state(page), `${what} to ${pointer}`).toEqual(wanted)
          expect(await history(page), `${what} to ${pointer}: the history`).toEqual([pointer, steps! + 1])
        }
      })
    }

    test(`${name}, a field that is open but unchanged makes no step`, async ({ page }) => {
      await enter(page, place, 'rect_width', 1)
      const older = await state(page)
      await enter(page, place, 'rect_width')
      const start = await state(page)
      for (const value of ['', '100']) {
        await enter(page, place, 'rect_width')
        await page.keyboard.type(value)
        for (const [what, wanted, pointer] of [['undo', older, 1], ['redo', start, 2]] as const) {
          await leaveField(page, 'rect_width', () => call(page, what))
          expect(await state(page), `"${value}", ${what}`).toEqual(wanted)
          expect(await history(page), `"${value}", ${what}: the history`).toEqual([pointer, 2])
        }
      }
    })

    test(`${name}, redo makes a step of the number, and no redo is left`, async ({ page }) => {
      const errors: string[] = []
      page.on('pageerror', ({ message }) => { errors.push(message) })
      // The click into the opacity or the line width is a step already, and leaves nothing to redo.
      for (const [field, value] of FIELDS.slice(0, 5)) {
        await enter(page, place, field, 1)
        const start = await state(page)
        await enter(page, place, field, 1)
        await page.keyboard.type(value)
        expect(await history(page), field).toEqual([1, 2])
        await leaveField(page, field, () => call(page, 'redo'))
        const typed = await state(page)
        expect(typed, field).not.toEqual(start)
        expect(await history(page), `${field}: redo`).toEqual([2, 2])
        await call(page, 'redo')
        expect(await history(page), `${field}: redo again`).toEqual([2, 2])
        await call(page, 'undo')
        expect(await state(page), `${field}: undo`).toEqual(start)
        expect(await history(page), `${field}: undo`).toEqual([1, 2])
        await call(page, 'redo')
        expect(await state(page), `${field}: redo the number`).toEqual(typed)
      }
      expect(errors).toEqual([])
    })
  }
})
