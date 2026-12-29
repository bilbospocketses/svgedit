import { test, expect } from './fixtures.js'
import { setSnapping, undoSize } from './box-helpers.js'
import { clickOn, onScreen, openDrawing, type Place } from './draw-helpers.js'
import { startEditor } from './file-helpers.js'
import type { Page } from '@playwright/test'

// Whoever zooms while a path is drawn goes on with it: its marks and the line to the mouse are where its points are,
// and a click on the first mark closes it.

const BODY = '<path id="p" d="M260,160L300,160L300,200Z" fill="#ffcccc" stroke="#000000"/>'
const [FIRST, SECOND, THIRD, FOURTH]: [Place, Place, Place, Place] = [[330, 230], [380, 230], [380, 280], [340, 290]]
const errors: string[] = []

const getZoom = (page: Page) => page.evaluate(() => window.svgEditor.svgCanvas.getZoom())
/** The point of the screen where a point of the drawing is shown, at any zoom. */
const inView = (page: Page, [x, y]: Place) => page.evaluate(([x, y]): [number, number] => {
  const at = new DOMPoint(x, y).matrixTransform(document.querySelector<SVGGElement>('#svgcontent .layer')!.getScreenCTM()!)
  return [at.x, at.y]
}, [x, y] as const)
const clickInView = async (page: Page, place: Place) => { await page.mouse.click(...await inView(page, place)) }

const waitForZoom = (page: Page, isIn: boolean) =>
  expect.poll(async () => Math.sign(await getZoom(page) - 1), { message: 'HUNG: the zoom never changed', timeout: 120_000 }).toBe(isIn ? 1 : -1)
const isDrawing = (page: Page) => page.evaluate(() => Boolean(window.svgEditor.svgCanvas.getDrawnPath()))
const typeZoom = (value: string) => async (page: Page) => {
  await page.locator('#zoom input').click({ clickCount: 3 })
  await page.keyboard.type(value)
  await page.keyboard.press('Enter')
}
const turnWheel = (key: 'Alt' | 'Shift', by: number) => async (page: Page) => {
  await page.mouse.move(...await onScreen(page, [350, 250]))
  await page.keyboard.down(key)
  await page.mouse.wheel(0, by)
  await waitForZoom(page, by < 0)
  await page.keyboard.up(key)
}
const ZOOMS: Record<string, { zoom: (page: Page) => Promise<void>, isIn: boolean }> = {
  '150 in the zoom field': { zoom: typeZoom('150'), isIn: true },
  '50 in the zoom field': { zoom: typeZoom('50'), isIn: false },
  'Alt and the wheel, in': { zoom: turnWheel('Alt', -100), isIn: true },
  'Alt and the wheel, out': { zoom: turnWheel('Alt', 100), isIn: false },
  'Shift and the wheel, in': { zoom: turnWheel('Shift', -100), isIn: true }
}

/** Zooms, and checks that it did. */
async function zoomBy (page: Page, name: string) {
  const { zoom, isIn } = ZOOMS[name]!
  await zoom(page)
  await waitForZoom(page, isIn)
}

/** `wanted`, when no number is further off than the mouse can be, which stops at whole pixels of the screen. Otherwise what is there. */
const near = (got: readonly unknown[], wanted: readonly unknown[]): readonly unknown[] => {
  const [there, right] = [got.flat(), wanted.flat()]
  return there.length === right.length && right.every((part, i) =>
    typeof part === 'number' ? Math.abs(Number(there[i]) - part) <= 2 : there[i] === part)
    ? wanted
    : got
}
/** The places in the drawing of all marks that show, in the order of their points. */
const marks = (page: Page) => page.evaluate(() => {
  const toDrawing = document.querySelector<SVGGElement>('#svgcontent .layer')!.getScreenCTM()!.inverse()
  return [...document.querySelectorAll<SVGCircleElement>('[id^="pathpointgrip_"]:not(g)')].filter(mark => mark.checkVisibility())
    .sort((a, b) => Number(a.id.split('_')[1]) - Number(b.id.split('_')[1]))
    .map((mark) => {
      const at = new DOMPoint(Number(mark.getAttribute('cx')), Number(mark.getAttribute('cy'))).matrixTransform(toDrawing.multiply(mark.getScreenCTM()!))
      return [Math.round(at.x), Math.round(at.y)]
    })
})

/** The places in the drawing of the two control points that show, and of the ends of the line between them. */
const handles = (page: Page) => page.evaluate(() => {
  const toDrawing = document.querySelector<SVGGElement>('#svgcontent .layer')!.getScreenCTM()!.inverse()
  return [...document.querySelectorAll<SVGGraphicsElement>('[id^="ctrlpointgrip_"], [id^="ctrlLine_"]')].filter(aid => aid.checkVisibility())
    .flatMap(aid => (aid.localName === 'circle' ? [['cx', 'cy']] : [['x1', 'y1'], ['x2', 'y2']]).map(([x, y]) => {
      const at = new DOMPoint(Number(aid.getAttribute(x!)), Number(aid.getAttribute(y!))).matrixTransform(toDrawing.multiply(aid.getScreenCTM()!))
      return [Math.round(at.x), Math.round(at.y)]
    }))
})

/** Where the line to the mouse begins, in the drawing, and whether it ends at the mouse. */
const line = async (page: Page, mouse: Place, start: Place) => {
  const [x, y] = await inView(page, mouse)
  await page.mouse.move(x, y, { steps: 2 })
  const { from, isAtMouse } = await page.locator('#path_stretch_line').evaluate((element, [x, y]) => {
    const path = element as unknown as SVGPathElement
    const toScreen = path.getScreenCTM()!
    const toDrawing = document.querySelector<SVGGElement>('#svgcontent .layer')!.getScreenCTM()!.inverse().multiply(toScreen)
    const from = path.getPointAtLength(0).matrixTransform(toDrawing)
    const to = path.getPointAtLength(path.getTotalLength()).matrixTransform(toScreen)
    return { from: [Math.round(from.x), Math.round(from.y)], isAtMouse: Math.hypot(to.x - x, to.y - y) < 1.5 }
  }, [x, y] as const)
  return { from: near(from, [...start]), isAtMouse }
}

/** The numbers of the path that was drawn last, as whole ones. */
const numbers = async (page: Page) =>
  (await page.locator('#svgcontent path').last().evaluate((path) => {
    const { svgCanvas } = window.svgEditor
    return svgCanvas.pathActions.convertPath(path as unknown as SVGPathElement, false)
  })).match(/[a-z]|-?[\d.]+/gi)!.map(part => /[a-z]/i.test(part) ? part.toUpperCase() : Math.round(Number(part)))
const waitForStep = (page: Page) =>
  expect.poll(async () => [errors.length, await undoSize(page)],
    { message: 'HUNG: no undo step, or an error of the page: [errors, steps]', timeout: 120_000 }).toEqual([0, 1])

/** Opens the points of the path that is there from the beginning. */
const openPoints = async (page: Page) => {
  for (const _ of [1, 2]) await clickOn(page, [290, 170])
  await expect.poll(() => page.evaluate(() => window.svgEditor.svgCanvas.getMode()),
    { message: 'HUNG: the points of the path never opened', timeout: 120_000 }).toBe('pathedit')
}

test.beforeEach(async ({ page, baseURL }) => {
  await startEditor(page, 'without file handles', baseURL!)
  await setSnapping(page, false)
  await openDrawing(page, BODY)
  errors.length = 0
  page.on('pageerror', ({ message }) => { errors.push(message) })
})

for (const name of Object.keys(ZOOMS)) {
  test(`${name}: a click on the mark of the first point closes the path`, async ({ page }) => {
    await page.locator('#tool_path').click()
    for (const place of [FIRST, SECOND, THIRD]) await clickOn(page, place)
    expect(near(await marks(page), [FIRST, SECOND, THIRD]), 'the marks before').toEqual([FIRST, SECOND, THIRD])
    await zoomBy(page, name)
    const first = (await page.locator('#pathpointgrip_0').boundingBox())!
    await page.mouse.click(first.x + first.width / 2, first.y + first.height / 2)
    expect(await isDrawing(page), 'it goes on after the click').toBe(false)
    await waitForStep(page)
    const wanted = ['M', ...FIRST, 'L', ...SECOND, 'L', ...THIRD, 'L', ...FIRST, 'Z']
    expect(near(await numbers(page), wanted)).toEqual(wanted)
    expect(errors).toEqual([])
  })

  test(`${name}: the marks and the line to the mouse are where the points are`, async ({ page }) => {
    await page.locator('#tool_path').click()
    for (const place of [FIRST, SECOND]) await clickOn(page, place)
    await zoomBy(page, name)
    expect.soft(near(await marks(page), [FIRST, SECOND]), 'the marks').toEqual([FIRST, SECOND])
    expect.soft(await line(page, [350, 260], SECOND), 'the line').toEqual({ from: SECOND, isAtMouse: true })
    await clickInView(page, THIRD)
    expect(near(await marks(page), [FIRST, SECOND, THIRD]), 'the marks after the next point').toEqual([FIRST, SECOND, THIRD])
    expect(await line(page, [350, 260], THIRD), 'the line after the next point').toEqual({ from: THIRD, isAtMouse: true })
    expect(errors).toEqual([])
  })
}

for (const name of ['150 in the zoom field', '50 in the zoom field']) {
  test(`${name}: with Shift, the line to the mouse goes straight on from the last point`, async ({ page }) => {
    await page.locator('#tool_path').click()
    for (const place of [FIRST, SECOND]) await clickOn(page, place)
    await zoomBy(page, name)
    await page.keyboard.down('Shift')
    await page.mouse.move(...await inView(page, [430, 236]), { steps: 2 })
    const [from, to] = await page.locator('#path_stretch_line').evaluate((element) => {
      const path = element as unknown as SVGPathElement
      const toDrawing = document.querySelector<SVGGElement>('#svgcontent .layer')!.getScreenCTM()!.inverse().multiply(path.getScreenCTM()!)
      return [0, path.getTotalLength()].map((at) => {
        const { x, y } = path.getPointAtLength(at).matrixTransform(toDrawing)
        return [Math.round(x), Math.round(y)]
      })
    })
    await page.keyboard.up('Shift')
    expect(near(from!, [...SECOND]), 'where it begins').toEqual(SECOND)
    expect(to![1], 'it is level').toBe(from![1])
    expect(errors).toEqual([])
  })

  test(`${name}: a path with curves becomes the one that it is without the zoom`, async ({ page }) => {
    /** Presses at a point and pulls its curve. */
    const pullAt = async (point: Place, to: Place) => {
      await page.mouse.move(...await inView(page, point), { steps: 2 })
      await page.mouse.down()
      await page.mouse.move(...await inView(page, to), { steps: 3 })
      await page.mouse.up()
    }
    const draw = async (between: () => Promise<void>) => {
      await page.locator('#tool_path').click()
      await pullAt(FIRST, [340, 210])
      const pulled = await handles(page)
      expect(pulled, 'the control points show').toHaveLength(4)
      await between()
      expect.soft(near(await handles(page), pulled), 'the control points').toEqual(pulled)
      await pullAt(SECOND, [390, 250])
      await pullAt(FOURTH, [320, 290])
      await page.mouse.move(...await inView(page, FIRST), { steps: 2 })
      await clickInView(page, FIRST)
      await waitForStep(page)
      return numbers(page)
    }
    const wanted = await draw(async () => {})
    expect(wanted.filter(part => typeof part === 'string').join('')).toBe('MCCCZ')
    const again = async (between: () => Promise<void>, label: string) => {
      await page.locator('#tool_undo').click()
      await page.evaluate(() => { window.svgEditor.svgCanvas.undoMgr.resetUndoStack() })
      expect.soft(near(await draw(between), wanted), label).toEqual(wanted)
    }
    await again(() => zoomBy(page, name), 'with the zoom after its first point')
    await again(async () => {}, 'drawn wholly at that zoom')
    expect(errors).toEqual([])
  })

  test(`${name}: the marks of a finished path whose points are open stay on the points`, async ({ page }) => {
    await openPoints(page)
    const before = await marks(page)
    expect(before).toContainEqual([260, 160])
    await zoomBy(page, name)
    expect(near(await marks(page), before)).toEqual(before)
    expect(errors).toEqual([])
  })

  test(`${name}: a sub-path goes on, and the marks of its path stay on that`, async ({ page }) => {
    await openPoints(page)
    await page.locator('#tool_add_subpath').click()
    const old = await marks(page)
    expect(old).toContainEqual([260, 160])
    for (const place of [FIRST, SECOND, THIRD]) await clickOn(page, place)
    await zoomBy(page, name)
    expect.soft(near(await marks(page), [...old, FIRST, SECOND, THIRD]), 'the marks').toEqual([...old, FIRST, SECOND, THIRD])
    const first = (await page.locator('[id^="pathpointgrip_"]:not(g):visible').nth(old.length).boundingBox())!
    await page.mouse.click(first.x + first.width / 2, first.y + first.height / 2)
    expect(await isDrawing(page), 'it goes on after the click').toBe(false)
    await waitForStep(page)
    expect((await numbers(page)).filter(part => typeof part === 'string').join('')).toBe('MLLLZMLLLZ')
    expect(errors).toEqual([])
  })
}
