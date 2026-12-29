import { test, expect } from './fixtures.js'
import { setSvgSource, visitAndApproveStorage } from './helpers.js'
import { distance, drag, expectDrawn, load, outlines, redo, select, shift, undo } from './outlines.js'
import type { Outline } from './outlines.js'
import type { Page } from '@playwright/test'

const PAINT = 'fill="#ff0000" stroke="#000000" stroke-width="6"'
const RECT = `<rect id="t" x="200" y="150" width="100" height="40" ${PAINT}/>`
const OTHER = `<rect id="other" x="200" y="300" width="100" height="40" ${PAINT}/>`
const withTransform = (markup: string, transform: string) => markup.replace('id="t"', `id="t" transform="${transform}"`)

const transformOf = (page: Page, id = 't') => page.locator(`#${id}`).getAttribute('transform')
const selection = (page: Page) =>
  page.evaluate(() => window.svgEditor.svgCanvas.getSelectedElements().map(elem => elem?.id).sort())
const zoomOf = (page: Page) => page.evaluate(() => window.svgEditor.svgCanvas.getZoom())

/** What a click must leave alone. */
const state = (page: Page, id = 't') => page.evaluate((id) => {
  const { undoMgr } = window.svgEditor.svgCanvas
  return {
    transform: document.getElementById(id)!.getAttribute('transform'),
    undo: undoMgr.getUndoStackSize(),
    redo: undoMgr.getRedoStackSize(),
    angle: Number((document.getElementById('angle') as HTMLInputElement).value)
  }
}, id)
const undoSize = async (page: Page) => (await state(page)).undo

const middleOf = async (page: Page, selector: string) => {
  const box = (await page.locator(selector).boundingBox())!
  return [Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2)] as const
}

/** Presses on `t` and moves it by 50, 20 px. The button stays down. */
async function startDrag (page: Page) {
  const [x, y] = await middleOf(page, '#t')
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 25, y + 10, { steps: 3 })
  await page.mouse.move(x + 50, y + 20, { steps: 3 })
  return [x + 50, y + 20] as const
}

/** Lets go of the button without the page hearing of it, as when another window takes the mouse. */
async function loseRelease (page: Page) {
  await page.evaluate(() => { (window as unknown as { deaf: boolean }).deaf = true })
  await page.mouse.up()
  await page.evaluate(() => { (window as unknown as { deaf: boolean }).deaf = false })
}

/** Leaves a step to redo, for a click to keep. */
async function leaveRedo (page: Page) {
  await select(page, ['other'])
  await page.keyboard.press('ArrowRight')
  await undo(page)
}

test.describe('The end of a drag', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      window.addEventListener('mouseup', (evt) => {
        if ((window as unknown as { deaf?: boolean }).deaf) evt.stopImmediatePropagation()
      }, true)
    })
    await visitAndApproveStorage(page)
    await page.evaluate(() => { window.svgEditor.setConfig({ gridSnapping: false }) })
  })

  test('an arrow key in mid-drag moves the shape on from there, each with its own undo step', async ({ page }) => {
    await load(page, RECT)
    await select(page)
    const start = await outlines(page)
    const [steps, zoom] = [await undoSize(page), await zoomOf(page)]
    const [x, y] = await startDrag(page)
    await page.keyboard.press('ArrowRight')
    await page.mouse.move(x + 40, y + 40, { steps: 3 })
    await page.mouse.up()

    const dragged = shift(start, 50 / zoom, 20 / zoom)
    const moved = shift(start, 51 / zoom, 20 / zoom)
    const isAt = async (place: Outline[], label: string) =>
      expect(distance(await outlines(page), place), label).toBeLessThan(0.3)
    expect(await undoSize(page)).toBe(steps + 2)
    await isAt(moved, 'after the key')
    await undo(page)
    await isAt(dragged, 'first undo')
    await undo(page)
    await isAt(start, 'second undo')
    expect(await transformOf(page)).toBeNull()
    await redo(page, 2)
    await isAt(moved, 'redo')
  })

  for (const [name, grip, dx, dy] of [['resize', 'resize_se', 40, 25], ['turn', 'rotate', 60, 20]] as const) {
    test(`an arrow key in mid-${name} ends the ${name}, each with its own undo step`, async ({ page }) => {
      await load(page, withTransform(RECT, 'rotate(20 250 170)'))
      await select(page)
      const start = await outlines(page)
      const [steps, zoom] = [await undoSize(page), await zoomOf(page)]
      const [x, y] = await middleOf(page, `#selectorGrip_${grip}`)
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + dx, y + dy, { steps: 5 })
      const reached = await outlines(page)
      expect(distance(reached, start), 'it changed').toBeGreaterThan(10)
      await page.keyboard.press('ArrowRight')
      await page.mouse.move(x + 90, y + 60, { steps: 3 })
      await page.mouse.up()

      expect(await undoSize(page)).toBe(steps + 2)
      const now = await outlines(page)
      await expectDrawn(page, shift(reached, 1 / zoom, 0), 'after the key')
      await undo(page)
      await expectDrawn(page, reached, 'first undo')
      await undo(page)
      await expectDrawn(page, start, 'second undo')
      expect(await transformOf(page)).toBe('rotate(20 250 170)')
      await redo(page, 2)
      await expectDrawn(page, now, 'redo')
    })
  }

  test('a rubber band whose release was lost is gone, and its selection stays', async ({ page }) => {
    await load(page, RECT + OTHER)
    const steps = await undoSize(page)
    const { x, y, width, height } = (await page.locator('#t').boundingBox())!
    await page.mouse.move(x - 30, y - 30)
    await page.mouse.down()
    await page.mouse.move(x + width + 20, y + height + 20, { steps: 5 })
    await loseRelease(page)
    await page.mouse.move(...await middleOf(page, '#other'), { steps: 3 })
    expect(await selection(page)).toEqual(['t'])
    await expect(page.locator('#selectorRubberBand')).toBeHidden()
    expect(await undoSize(page)).toBe(steps)
  })

  test('Tab in mid-drag leaves the shape where it is and takes the next one', async ({ page }) => {
    await load(page, RECT + OTHER)
    await select(page)
    const [start, other] = [await outlines(page), await outlines(page, 'other')]
    const [steps, zoom] = [await undoSize(page), await zoomOf(page)]
    const [x, y] = await startDrag(page)
    await page.keyboard.press('Tab')
    await page.mouse.move(x + 40, y + 40, { steps: 3 })
    await page.mouse.up()

    expect(await selection(page)).toEqual(['other'])
    expect(await undoSize(page)).toBe(steps + 1)
    await expectDrawn(page, shift(start, 50 / zoom, 20 / zoom), 'the dragged shape')
    await expectDrawn(page, other, 'the next shape', 'other')
    await undo(page)
    await expectDrawn(page, start, 'undo')
    expect(await transformOf(page)).toBeNull()
  })

  test('a tool key in mid-drag ends the drag and picks the tool', async ({ page }) => {
    await load(page, RECT)
    await select(page)
    const start = await outlines(page)
    const [steps, zoom] = [await undoSize(page), await zoomOf(page)]
    const [x, y] = await startDrag(page)
    await page.keyboard.press('r')
    await page.mouse.move(x + 40, y + 40, { steps: 3 })
    await page.mouse.up()

    expect(await page.evaluate(() => window.svgEditor.svgCanvas.getMode())).toBe('rect')
    expect(await page.locator('#svgcontent g.layer rect').count()).toBe(1)
    expect(await undoSize(page)).toBe(steps + 1)
    await expectDrawn(page, shift(start, 50 / zoom, 20 / zoom), 'dragged')
    await undo(page)
    await expectDrawn(page, start, 'undo')
  })

  test('undo by key in mid-drag takes back that drag', async ({ page }) => {
    await load(page, RECT)
    await select(page)
    const start = await outlines(page)
    const steps = await undoSize(page)
    const [x, y] = await startDrag(page)
    await page.keyboard.press('ControlOrMeta+z')
    await page.mouse.move(x + 40, y + 40, { steps: 3 })
    await page.mouse.up()
    expect(await state(page)).toMatchObject({ transform: null, undo: steps, redo: 1 })
    await expectDrawn(page, start, 'undone')
  })

  for (const button of ['right', 'middle'] as const) {
    test(`the ${button} button in mid-drag ends the drag`, async ({ page }) => {
      await load(page, RECT)
      await select(page)
      const start = await outlines(page)
      const [steps, zoom] = [await undoSize(page), await zoomOf(page)]
      const [x, y] = await startDrag(page)
      await page.mouse.down({ button })
      await page.mouse.up({ button })
      await page.mouse.move(x + 40, y + 40, { steps: 3 })
      await page.mouse.up()
      expect(await undoSize(page)).toBe(steps + 1)
      await expectDrawn(page, shift(start, 50 / zoom, 20 / zoom), 'dragged')
      await undo(page)
      await expectDrawn(page, start, 'undo')
      expect(await transformOf(page)).toBeNull()
    })
  }

  test('after a lost release the shape stays where it was dragged to', async ({ page }) => {
    await load(page, RECT)
    await select(page)
    const start = await outlines(page)
    const [steps, zoom] = [await undoSize(page), await zoomOf(page)]
    const [x, y] = await startDrag(page)
    await loseRelease(page)
    // Back over the very point it was pressed on, then on.
    await page.mouse.move(x - 50, y - 20)
    await page.mouse.move(x + 60, y + 60, { steps: 4 })
    await expectDrawn(page, shift(start, 50 / zoom, 20 / zoom), 'dragged')
    expect(await undoSize(page)).toBe(steps + 1)
    await undo(page)
    await expectDrawn(page, start, 'undo')
  })

  test('after a lost release the next drag has an undo step of its own', async ({ page }) => {
    await load(page, RECT)
    await select(page)
    const start = await outlines(page)
    const [steps, zoom] = [await undoSize(page), await zoomOf(page)]
    await startDrag(page)
    await loseRelease(page)
    await page.mouse.down()
    const [x, y] = await middleOf(page, '#t')
    await page.mouse.move(x + 30, y + 40, { steps: 4 })
    await page.mouse.up()
    expect(await undoSize(page)).toBe(steps + 2)
    await undo(page)
    await expectDrawn(page, shift(start, 50 / zoom, 20 / zoom), 'first undo')
    await undo(page)
    await expectDrawn(page, start, 'second undo')
  })

  /** Two layers with `t` in the front one, and the side panel open. */
  async function loadLayers (page: Page) {
    await page.locator('div#sidepanel_handle').first().click()
    await setSvgSource(page, `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg">
      <g class="layer"><title>Back</title></g><g class="layer"><title>Front</title>${RECT}</g></svg>`)
    const back = page.locator('#layerlist td.layername', { hasText: 'Back' })
    await expect(back).toBeVisible()
    await back.evaluate((name) => { name.id = 'back' })
    await select(page)
  }
  const layerName = (page: Page) =>
    page.evaluate(() => window.svgEditor.svgCanvas.getCurrentDrawing().getCurrentLayerName())

  test('after a lost release a click on a panel counts, and the drag has its undo step', async ({ page }) => {
    await loadLayers(page)
    const start = await outlines(page)
    const [steps, zoom] = [await undoSize(page), await zoomOf(page)]
    await startDrag(page)
    await loseRelease(page)
    await page.locator('#back').click()
    expect(await layerName(page)).toBe('Back')
    expect(await undoSize(page)).toBe(steps + 1)
    await expectDrawn(page, shift(start, 50 / zoom, 20 / zoom), 'dragged')
  })

  test('letting go over a panel after a key ended the drag clicks nothing there', async ({ page }) => {
    await loadLayers(page)
    const steps = await undoSize(page)
    await startDrag(page)
    await page.keyboard.press('ArrowRight')
    await page.mouse.move(...await middleOf(page, '#back'))
    await page.mouse.up()
    expect(await layerName(page)).toBe('Front')
    expect(await undoSize(page)).toBe(steps + 2)
    await page.locator('#back').click()
    expect(await layerName(page)).toBe('Back')
  })

  test('a drag goes on while the focus moves into a frame of the page', async ({ page }) => {
    await load(page, RECT)
    await select(page)
    await page.evaluate(() => {
      const frame = document.createElement('iframe')
      frame.id = 'frame'
      document.body.append(frame)
      window.addEventListener('blur', () => { document.title = 'blurred' })
    })
    const start = await outlines(page)
    const [steps, zoom] = [await undoSize(page), await zoomOf(page)]
    const [x, y] = await startDrag(page)
    await page.evaluate(() => { (document.getElementById('frame') as HTMLIFrameElement).contentWindow!.focus() })
    await expect(page).toHaveTitle('blurred')
    await page.mouse.move(x + 30, y + 40, { steps: 3 })
    await page.mouse.up()
    await expectDrawn(page, shift(start, 80 / zoom, 60 / zoom), 'dragged')
    expect(await undoSize(page)).toBe(steps + 1)
  })

  test('a turn by the grip is one undo step for a shape that was moved', async ({ page }) => {
    await load(page, withTransform(RECT, 'translate(40 30)'))
    await select(page)
    const start = await outlines(page)
    const steps = await undoSize(page)
    const [x, y] = await middleOf(page, '#selectorGrip_rotate')
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 60, y + 20, { steps: 5 })
    await page.mouse.up()
    const turned = await outlines(page)
    expect(distance(turned, start), 'it turned').toBeGreaterThan(10)
    expect(await undoSize(page)).toBe(steps + 1)
    await undo(page)
    expect(await transformOf(page)).toBe('translate(40 30)')
    await expectDrawn(page, start, 'undo')
    await redo(page)
    await expectDrawn(page, turned, 'redo')
  })

  test('a drag back to where it began changes nothing', async ({ page }) => {
    const transform = 'translate(40 30) rotate(20 250 170)'
    await load(page, withTransform(RECT, transform) + OTHER)
    await leaveRedo(page)
    await select(page)
    const before = await state(page)
    const [x, y] = await startDrag(page)
    await page.mouse.move(x - 50, y - 20, { steps: 3 })
    await page.mouse.up()
    expect(await state(page)).toEqual(before)
  })
})

test.describe('A click', () => {
  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
    await page.evaluate(() => { window.svgEditor.setConfig({ gridSnapping: false }) })
  })

  const TRANSFORMS = {
    'translate rotate': 'translate(40 30) rotate(20 250 170)',
    'rotate translate': 'rotate(20 290 200) translate(40 30)',
    'matrix rotate': 'matrix(-1 0 0 1 541 0) rotate(20 250 170)'
  }

  for (const [name, transform] of Object.entries(TRANSFORMS)) {
    test(`leaves a shape with ${name} alone, and so does one on a grip`, async ({ page }) => {
      await load(page, withTransform(RECT, transform) + OTHER)
      await leaveRedo(page)
      const { undo: steps } = await state(page)
      // Behind a mirroring, the angle of a rotation is not the one that is seen.
      const untouched = { transform, undo: steps, redo: 1, angle: name === 'matrix rotate' ? 0 : 20 }

      /** Clicks the shape where it is now: a panel that opens moves the canvas down. */
      const click = async (button: 'left' | 'right' = 'left') => page.mouse.click(...await middleOf(page, '#t'), { button })
      for (const label of ['a click', 'a second click']) {
        await click()
        expect(await selection(page), label).toEqual(['t'])
        expect(await state(page), label).toEqual(untouched)
      }
      for (const grip of ['resize_se', 'resize_n', 'rotate']) {
        const place = await middleOf(page, `#selectorGrip_${grip}`)
        await page.mouse.move(...place)
        await page.mouse.down()
        await page.mouse.move(...place) // Some browsers send a move with every press.
        await page.mouse.up()
        expect(await state(page), `a click on ${grip}`).toEqual(untouched)
      }

      const [x, y] = await middleOf(page, '#t')
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + 3, y + 2)
      await page.mouse.up()
      expect(await state(page), 'a click that wobbled').toEqual(untouched)

      await select(page, ['t', 'other'])
      await click()
      expect(await selection(page), 'a click on one of two').toEqual(['other', 't'])
      expect(await state(page), 'a click on one of two').toMatchObject({ transform, undo: steps, redo: 1 })
      await page.keyboard.down('Shift')
      await click()
      await page.keyboard.up('Shift')
      expect(await selection(page), 'Shift+click').toEqual(['other'])
      expect(await state(page), 'Shift+click').toMatchObject({ transform, undo: steps, redo: 1 })
      await click('right')
      expect(await selection(page), 'a right click').toEqual(['t'])
      expect(await state(page), 'a right click').toEqual(untouched)
    })

    test(`leaves the undo of what follows it whole on a shape with ${name}`, async ({ page }) => {
      const grab = async (grip: string, dx: number, dy: number) => {
        const [x, y] = await middleOf(page, `#selectorGrip_${grip}`)
        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 3 })
        await page.mouse.move(x + dx, y + dy, { steps: 3 })
        await page.mouse.up()
      }
      const changes = {
        drag: () => drag(page),
        resize: () => grab('resize_se', 40, 25),
        rotate: () => grab('rotate', 60, 20)
      }
      for (const [how, change] of Object.entries(changes)) {
        await load(page, withTransform(RECT, transform))
        const start = await outlines(page)
        await page.mouse.click(...await middleOf(page, '#t'))
        const steps = await undoSize(page)
        await change()
        const now = await outlines(page)
        expect(distance(now, start), `${how}: it changed`).toBeGreaterThan(4)
        expect(await undoSize(page), `${how}: steps`).toBe(steps + 1)
        await undo(page)
        expect(await transformOf(page), `${how}: undo`).toBe(transform)
        await expectDrawn(page, start, `${how}: undo`)
        await redo(page)
        await expectDrawn(page, now, `${how}: redo`)
      }
    })
  }

  // Entering a rotated group gives its rotation to the shapes in it.
  for (const [name, transform, inside] of [
    ['no transform', null, 30],
    ['one rotate', 'rotate(20 250 170)', 50],
    ['rotate translate', TRANSFORMS['rotate translate'], 50]
  ] as const) {
    test(`that wobbles leaves a rotated group alone, and a shape with ${name} inside it`, async ({ page }) => {
      const around = 'rotate(30 250 170)'
      await load(page, `<g id="grp" transform="${around}">${transform ? withTransform(RECT, transform) : RECT}</g>${OTHER}`)
      await leaveRedo(page)
      const { undo: steps } = await state(page)
      /** Presses on the shape, moves by less than a drag, back to the start if asked to, and lets go. */
      const wobble = async (isBack: boolean) => {
        const [x, y] = await middleOf(page, '#t')
        await page.mouse.move(x, y)
        await page.mouse.down()
        await page.mouse.move(x + 3, y + 2)
        if (isBack) await page.mouse.move(x, y)
        await page.mouse.up()
      }

      const start = await outlines(page)
      for (const isBack of [false, true]) {
        await wobble(isBack)
        expect(await selection(page), 'the group').toEqual(['grp'])
        expect(await state(page, 'grp'), 'the group').toEqual({ transform: around, undo: steps, redo: 1, angle: 30 })
        expect(await transformOf(page), 'the group').toBe(transform)
      }

      await page.mouse.dblclick(...await middleOf(page, '#t'))
      await expectDrawn(page, start, 'going into the group')
      const untouched = { transform: await transformOf(page), undo: steps, redo: 1, angle: inside }
      for (const isBack of [false, true]) {
        await wobble(isBack)
        expect(await selection(page), 'the shape').toEqual(['t'])
        expect(await state(page), 'the shape').toEqual(untouched)
      }
    })
  }

  for (const degrees of [20, 90, 200]) {
    test(`a corner of a shape turned by ${degrees} degrees follows the mouse, the one across stays`, async ({ page }) => {
      await load(page, withTransform(RECT, `translate(40 30) rotate(${degrees} 250 170)`))
      await page.mouse.click(...await middleOf(page, '#t'))
      const zoom = await zoomOf(page)
      /** The box around the drawn shape. */
      const box = async () => {
        const points = (await outlines(page)).flatMap(({ points }) => points)
        const [xs, ys] = [points.map(([x]) => x), points.map(([, y]) => y)]
        return { left: Math.min(...xs), top: Math.min(...ys), right: Math.max(...xs), bottom: Math.max(...ys) }
      }
      const start = await box()
      // The grip at the lower right, whichever corner of the turned shape that is.
      const grips = await Promise.all(['nw', 'ne', 'se', 'sw'].map(dir => middleOf(page, `#selectorGrip_resize_${dir}`)))
      const [x, y] = grips.sort((a, b) => b[0] + b[1] - a[0] - a[1])[0]!
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + 20, y + 12, { steps: 3 })
      await page.mouse.move(x + 40, y + 25, { steps: 3 })
      await page.mouse.up()
      const now = await box()
      // The grips stand a little off the shape, so it follows them by a little less.
      const near = (value: number, wanted: number, label: string) =>
        expect(Math.abs(value - wanted), `${label}: ${value}, wanted ${wanted}`).toBeLessThan(4)
      near(now.left, start.left, 'left')
      near(now.top, start.top, 'top')
      near(now.right, start.right + 40 / zoom, 'right')
      near(now.bottom, start.bottom + 25 / zoom, 'bottom')
    })
  }

  for (const [name, transform] of Object.entries(TRANSFORMS)) {
    test(`that opens a path with ${name} for point editing leaves its look alone`, async ({ page }) => {
      await load(page, `<path id="t" d="M200,150 L300,150 L200,190 Z" ${PAINT} transform="${transform}"/>`)
      const start = await outlines(page)
      const click = async () => page.mouse.click(...await page.evaluate(() => {
        const path = document.getElementById('t') as unknown as SVGPathElement
        const { x, y } = new DOMPoint(230, 165).matrixTransform(path.getScreenCTM()!)
        return [Math.round(x), Math.round(y)] as const
      }))
      const mode = () => page.evaluate(() => window.svgEditor.svgCanvas.getMode())
      await click()
      await click()
      expect(await mode()).toBe('pathedit')
      await expectDrawn(page, start, 'open')
      await page.locator('#tool_select').click()
      expect(await mode()).toBe('select')
      await expectDrawn(page, start, 'closed')
      expect(await transformOf(page)).toBe(transform)
    })
  }
})
