import { test, expect } from './fixtures.js'
import { boxOf, reach, setSnapping, takeGrip, undoSize } from './box-helpers.js'
import { setSvgSource, visitAndApproveStorage } from './helpers.js'
import { distance, expectDrawn, keepPixels, load, outlines, pixelsOff, redo, select, undo } from './outlines.js'
import type { Point } from './outlines.js'
import type { Page } from '@playwright/test'

// Inside an open group everything lands where the mouse puts it, whatever transforms the group and the
// groups around it have. To open one is no edit: undo does not count it, and nothing is written.

const RECT = '<rect id="t" x="200" y="150" width="100" height="40" fill="#ff0000"/>'
const OTHER = '<rect id="b" x="330" y="160" width="60" height="60" fill="#0000ff"/>'

/** Each with the group to open last, which holds the shapes `t` and `b`. */
const PLACES: Record<string, string> = {
  'a moved group': `<g id="g" transform="translate(60 40)">${RECT}${OTHER}</g>`,
  'a turned group': `<g id="g" transform="rotate(20 280 185)">${RECT}${OTHER}</g>`,
  'a stretched group': `<g id="g" transform="translate(-60 20) scale(1.2 0.8)">${RECT}${OTHER}</g>`,
  'a group inside a moved one': `<g id="around" transform="translate(60 40)"><g id="g">${RECT}${OTHER}</g><rect x="20" y="20" width="9" height="9"/></g>`,
  'a turned group inside a stretched one': `<g id="around" transform="scale(1.2 0.8)"><g id="g" transform="rotate(20 280 185)">${RECT}${OTHER}</g></g>`,
  'a moved link': `<a id="g" transform="translate(60 40)">${RECT}${OTHER}</a>`
}

/** The layer as it is written, without what the editor puts on it to show which group is open. */
const written = (page: Page) => page.evaluate(() => {
  const layer = document.querySelector('#svgcontent g.layer')!.cloneNode(true) as Element
  for (const element of layer.querySelectorAll('[style]')) element.removeAttribute('style')
  return layer.innerHTML
})

/** The drawing as a save writes it. This leaves the group. */
const saved = (page: Page) => page.evaluate(() => window.svgEditor.svgCanvas.getSvgString())
const openGroup = (page: Page) => page.evaluate(() => window.svgEditor.svgCanvas.getCurrentGroup()?.id)
const leave = (page: Page) => page.evaluate(() => { window.svgEditor.svgCanvas.leaveContext() })
const transformOfGroup = (page: Page) => page.evaluate(() => document.getElementById('g')!.getAttribute('transform'))

/** Double-clicks on the shape `b` until the group `g` is open. */
async function enter (page: Page) {
  const middle = async (): Promise<Point> => {
    const { x, y, width, height } = (await page.locator('#b').boundingBox())!
    return [x + width / 2, y + height / 2]
  }
  for (let depth = 0; depth < 2 && await openGroup(page) !== 'g'; depth++) {
    await page.mouse.click(...await middle())
    // The panel for the selection has moved the drawing.
    await page.mouse.dblclick(...await middle())
  }
  expect(await openGroup(page)).toBe('g')
}

const toScreen = (page: Page, [x, y]: Point) => page.evaluate(([x, y]): [number, number] => {
  const matrix = document.querySelector<SVGGElement>('#svgcontent g.layer')!.getScreenCTM()!
  const point = new DOMPoint(x, y).matrixTransform(matrix)
  return [Math.round(point.x), Math.round(point.y)]
}, [x, y] as const)

/** Draws a rectangle with the mouse, waits for its undo step, and returns its id. */
async function drawRect (page: Page, from: Point, to: Point) {
  const steps = await undoSize(page)
  await page.evaluate(() => { window.svgEditor.leftPanel.clickRect() })
  const [start, end] = [await toScreen(page, from), await toScreen(page, to)]
  await page.mouse.move(...start)
  await page.mouse.down()
  await page.mouse.move(...end, { steps: 3 })
  await page.mouse.up()
  await expect.poll(() => undoSize(page), { timeout: 120_000, message: 'HUNG: no undo step for the new shape' }).toBeGreaterThan(steps)
  return page.evaluate(() => window.svgEditor.svgCanvas.getSelectedElements()[0]!.id)
}

test.describe('Editing inside a group', () => {
  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
    await setSnapping(page, false)
  })

  for (const [name, markup] of Object.entries(PLACES)) {
    test(`a new shape in ${name} lands where it is drawn, in one step`, async ({ page }) => {
      await load(page, markup)
      const [before, start, steps] = [await written(page), await outlines(page), await undoSize(page)]
      await enter(page)
      const id = await drawRect(page, [100, 300], [160, 340])
      expect(await undoSize(page), 'one step').toBe(steps + 1)
      const place = { left: 100, top: 300, right: 160, bottom: 340 }
      const expectPlace = async (label: string) => {
        const now = reach(await boxOf(page, id))
        for (const side of Object.keys(place) as Array<keyof typeof place>) {
          expect(Math.abs(now[side] - place[side]), `${label}: ${side} is ${now[side]}`).toBeLessThan(1.01)
        }
      }
      await expectPlace('drawn')
      await expectDrawn(page, start, 'the shape beside it')
      await leave(page)
      await expectPlace('left')
      await expectDrawn(page, start, 'left: the shape beside it')
      await undo(page)
      expect(await written(page), 'undo').toBe(before)
      await redo(page)
      await expectPlace('redo')
      await expectDrawn(page, start, 'redo: the shape beside it')
    })

    test(`a shape in ${name} goes where the mouse takes it`, async ({ page }) => {
      await load(page, markup)
      const [before, start, steps] = [await written(page), await boxOf(page), await undoSize(page)]
      await enter(page)
      const { x, y, width, height } = (await page.locator('#t').boundingBox())!
      await page.mouse.move(x + width / 2, y + height / 2)
      await page.mouse.down()
      await page.mouse.move(x + width / 2 + 25, y + height / 2 + 10, { steps: 3 })
      await page.mouse.move(x + width / 2 + 50, y + height / 2 + 20, { steps: 3 })
      await page.mouse.up()
      const wanted = start.map(({ ordered, points }) => ({ ordered, points: points.map(([x, y]): Point => [x + 50, y + 20]) }))
      expect(distance(await boxOf(page), wanted)).toBeLessThan(0.1)
      expect(await undoSize(page), 'one step').toBe(steps + 1)
      await undo(page)
      expect(await written(page), 'undo').toBe(before)
      await redo(page)
      expect(distance(await boxOf(page), wanted), 'redo').toBeLessThan(0.1)
    })

    test(`${name} is saved as before when it was only opened`, async ({ page }) => {
      await load(page, markup)
      const before = await saved(page)
      await enter(page)
      expect(await saved(page)).toBe(before)
      expect(await openGroup(page)).toBeUndefined()
    })
  }

  /** Changes of the group itself, before it is opened. */
  const CHANGES: Record<string, (page: Page) => Promise<void>> = {
    turned: page => page.evaluate(() => { window.svgEditor.svgCanvas.setRotationAngle(20) }),
    moved: async (page) => { for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight') },
    'moved in the source': async (page) => {
      await setSvgSource(page, (await saved(page)).replace('id="g"', 'id="g" transform="translate(60 40)"'))
    }
  }

  for (const [name, change] of Object.entries(CHANGES)) {
    test(`undo and redo go on after a group that was ${name} was opened`, async ({ page }) => {
      await load(page, `<g id="g">${RECT}${OTHER}</g>`)
      const [before, start, first] = [await written(page), await outlines(page), await undoSize(page)]
      await select(page, ['g'])
      await change(page)
      const [changed, now, last] = [await written(page), await outlines(page), await undoSize(page)]
      expect(distance(now, start), 'it was changed').toBeGreaterThan(4)
      await enter(page)
      await undo(page)
      expect(await openGroup(page), 'undo leaves the group').toBeUndefined()
      expect(await undoSize(page), 'one step back').toBe(last - 1)
      if (last - 1 > first) await undo(page, last - 1 - first)
      await expectDrawn(page, start, 'undo')
      expect(await written(page), 'undo').toBe(before)

      await redo(page, last - first - 1)
      await enter(page)
      await redo(page)
      expect(await openGroup(page), 'redo leaves the group').toBeUndefined()
      await expectDrawn(page, now, 'redo')
      expect(await written(page), 'redo').toBe(changed)
    })
  }

  test('undo of a source edit with the pen open inside a group keeps both drawings', async ({ page }) => {
    await load(page, RECT + OTHER)
    const before = await written(page)
    await setSvgSource(page, `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg"><g class="layer"><title>Layer 1</title>
      ${PLACES['a moved group']}</g></svg>`)
    const second = await written(page)
    await enter(page)
    await page.locator('#tool_path').click()
    for (const point of [[60, 300], [160, 320], [120, 380]] as Point[]) await page.mouse.click(...await toScreen(page, point))
    // The path is finished as a step of its own, and the source edit is the step before it.
    await undo(page)
    expect(await written(page), 'undo of the path').toBe(second)
    expect(await page.locator('#path_stretch_line').count()).toBe(0)
    await undo(page)
    expect(await written(page), 'undo').toBe(before)
    await redo(page)
    expect(await written(page), 'redo').toBe(second)
    expect(await page.locator('#path_stretch_line').count()).toBe(0)
    await redo(page)
    expect(await page.locator('#g > path').count(), 'redo of the path').toBe(1)
    const corners = await page.locator('#g > path').evaluate((path) => {
      const shape = path as unknown as SVGPathElement
      const matrix = document.querySelector<SVGGElement>('#svgcontent g.layer')!.getScreenCTM()!.inverse().multiply(shape.getScreenCTM()!)
      return [0, shape.getTotalLength()].map((length) => {
        const { x, y } = shape.getPointAtLength(length).matrixTransform(matrix)
        return [x, y] as const
      })
    })
    for (const [i, [x, y]] of ([[60, 300], [120, 380]] as Point[]).entries()) {
      expect(Math.hypot(corners[i]![0] - x, corners[i]![1] - y), 'the ends of the path').toBeLessThan(1.5)
    }
    expect(await page.locator('#path_stretch_line').count()).toBe(0)
  })

  /** What leaves the group while a path is drawn in it, after two of its points. */
  const WAYS_OUT: Record<string, (page: Page) => Promise<void>> = {
    'the name of the layer above the drawing': async (page) => {
      await page.mouse.click(...await toScreen(page, [120, 380]))
      await page.locator('#cur_context_panel [data-root]').click()
    },
    'the double click that ends it': async page => page.mouse.dblclick(...await toScreen(page, [120, 380]))
  }

  for (const [name, leaveBy] of Object.entries(WAYS_OUT)) {
    test(`a path that is drawn in a moved group stays where it is when ${name} leaves the group, as one step`, async ({ page }) => {
      await load(page, PLACES['a moved group']!)
      const [before, start, steps] = [await written(page), await outlines(page), await undoSize(page)]
      await enter(page)
      await page.locator('#tool_path').click()
      for (const point of [[60, 300], [160, 320]] as Point[]) await page.mouse.click(...await toScreen(page, point))
      await leaveBy(page)
      expect(await openGroup(page), 'the group is left').toBeUndefined()
      const place = { left: 60, top: 300, right: 160, bottom: 380 }
      const expectPlace = async (label: string) => {
        const now = reach(await boxOf(page, (await page.locator('#g > path').getAttribute('id'))!))
        for (const side of Object.keys(place) as Array<keyof typeof place>) {
          expect(Math.abs(now[side] - place[side]), `${label}: ${side} is ${now[side]}`).toBeLessThan(1.01)
        }
      }
      await expectPlace('left')
      await expect.poll(() => undoSize(page), { timeout: 120_000, message: 'HUNG: no undo step for the path' }).toBe(steps + 1)
      await expectPlace('its step is there')
      await expectDrawn(page, start, 'the shape beside it')
      await undo(page)
      expect(await written(page), 'undo').toBe(before)
      expect(await undoSize(page), 'undo takes back the path alone').toBe(steps)
      await redo(page)
      await expectPlace('redo')
      await expectDrawn(page, start, 'redo: the shape beside it')
    })
  }

  /** Opens the text for typing, as a click on a selected one does. */
  const openText = (page: Page) => page.evaluate(() => {
    const text = document.getElementById('t') as unknown as SVGTextElement
    window.svgEditor.svgCanvas.selectOnly([text], true)
    window.svgEditor.svgCanvas.textActions.start(text)
    window.svgEditor.svgCanvas.textActions.init()
    document.getElementById('text')!.focus()
  })
  const TEXT = `<g id="g" transform="translate(60 40)"><text id="t" x="200" y="150" font-size="24">Word</text>${OTHER}</g>`

  test('typing into a text of a moved group is one step', async ({ page }) => {
    await load(page, TEXT)
    const [before, steps] = [await written(page), await undoSize(page)]
    await enter(page)
    await openText(page)
    await page.keyboard.press('End')
    await page.keyboard.type('ing')
    expect(await page.locator('#t').textContent()).toBe('Wording')
    expect(await undoSize(page), 'one step').toBe(steps + 1)
    await page.locator('#tool_select').click()
    await leave(page)
    const typed = await written(page)
    await undo(page)
    expect(await written(page), 'undo').toBe(before)
    await redo(page)
    expect(await written(page), 'redo').toBe(typed)
  })

  test('letters typed into a text of a moved group and taken out again leave no step', async ({ page }) => {
    await load(page, TEXT)
    const [before, steps] = [await written(page), await undoSize(page)]
    await enter(page)
    await openText(page)
    await page.keyboard.press('End')
    await page.keyboard.type('s')
    expect(await undoSize(page), 'typed').toBe(steps + 1)
    await page.keyboard.press('Backspace')
    expect(await undoSize(page), 'taken out').toBe(steps)
    await page.locator('#tool_select').click()
    expect(await transformOfGroup(page), 'still open').toBeNull()
    await leave(page)
    expect(await written(page)).toBe(before)
  })

  /**
   * Clicks with the text tool and stops the page's clock at the click. The new text fades in for 200 ms,
   * then it gets its undo step, and 100 ms later its field is marked. Nothing of that happens before fadeIn().
   */
  async function placeText (page: Page) {
    await page.locator('#tool_text').click()
    const at = await toScreen(page, [100, 320])
    await page.clock.install()
    // Ten minutes ahead is longer than a test may take, so the target is never in the past.
    await page.clock.pauseAt(await page.evaluate(() => Date.now() + 600_000))
    await page.mouse.click(...at)
    await expect(page.locator('#text')).toBeFocused()
    await expect(page.locator('#g > text > animate'), 'still fading in').toHaveCount(1)
  }
  async function fadeIn (page: Page) {
    await page.clock.runFor(300)
    await expect(page.locator('#g > text > animate'), 'faded in').toHaveCount(0)
    await page.clock.resume()
  }

  for (const when of ['at once', 'after a moment']) {
    test(`a new text in a moved group, typed ${when}, is one step with its letters`, async ({ page }) => {
      await load(page, PLACES['a moved group']!)
      const [before, steps] = [await written(page), await undoSize(page)]
      await enter(page)
      await placeText(page)
      if (when === 'after a moment') await fadeIn(page)
      await page.keyboard.type('New')
      if (when === 'at once') await fadeIn(page)
      expect(await undoSize(page), 'one step').toBe(steps + 1)
      const text = page.locator('#g > text')
      expect(await text.textContent()).toBe('New')
      // A new text stands with its middle where the mouse was pressed.
      const { left, right, bottom } = reach(await boxOf(page, (await text.getAttribute('id'))!))
      expect(Math.abs((left + right) / 2 - 100), `from ${left} to ${right}`).toBeLessThan(5)
      expect(Math.abs(bottom - 320), `bottom ${bottom}`).toBeLessThan(15)
      await page.locator('#tool_select').click()
      await undo(page)
      expect(await written(page), 'undo').toBe(before)
      await redo(page)
      expect(await text.textContent(), 'redo').toBe('New')
    })
  }

  test('a new text in a moved group that is left empty leaves no step', async ({ page }) => {
    await load(page, PLACES['a moved group']!)
    const [before, steps] = [await written(page), await undoSize(page)]
    await enter(page)
    await placeText(page)
    await fadeIn(page)
    await page.locator('#tool_select').click()
    expect(await page.locator('#g > text').count()).toBe(0)
    expect(await undoSize(page), 'undo steps').toBe(steps)
    await leave(page)
    expect(await written(page)).toBe(before)
  })

  test('a text of a moved group that is emptied comes back with undo', async ({ page }) => {
    await load(page, TEXT)
    const [before, steps] = [await written(page), await undoSize(page)]
    await enter(page)
    await openText(page)
    await page.keyboard.press('End')
    for (let i = 0; i < 4; i++) await page.keyboard.press('Backspace')
    await page.locator('#tool_select').click()
    expect(await page.locator('#g > text').count()).toBe(0)
    expect(await undoSize(page), 'one step').toBe(steps + 1)
    await undo(page)
    expect(await written(page), 'undo').toBe(before)
    await redo(page)
    expect(await page.locator('#g > text').count(), 'redo').toBe(0)
  })

  const DEFS = `<defs><clipPath id="cut"><rect x="210" y="140" width="150" height="60"/></clipPath>
    <mask id="mask"><rect x="210" y="140" width="150" height="60" fill="#ffffff"/></mask>
    <filter id="shadow" x="-50%" y="-50%" width="200%" height="200%"><feOffset dx="24" dy="6" result="o"/>
      <feMerge><feMergeNode in="o"/><feMergeNode in="SourceGraphic"/></feMerge></filter></defs>`
  for (const [name, look] of Object.entries({
    'a clip path': 'clip-path="url(#cut)"', 'a clip path in its style': 'style="clip-path: url(#cut)"',
    'a mask': 'mask="url(#mask)"', 'a shadow': 'filter="url(#shadow)"'
  })) {
    test(`a turned group with ${name} looks the same when it is opened, and keeps its transform`, async ({ page }) => {
      await load(page, `${DEFS}<g id="g" ${look} transform="rotate(40 280 185)">${RECT}${OTHER}</g>`)
      await keepPixels(page, 'start')
      await enter(page)
      expect(await pixelsOff(page, 'start'), 'opened').toBeLessThan(60)
      expect(await transformOfGroup(page)).toBe('rotate(40 280 185)')
    })
  }

  for (const [name, transform] of Object.entries({
    turned: 'rotate(40 280 185)', stretched: 'scale(1.3 0.8)', moved: 'translate(60 40)'
  })) {
    test(`a grip of a shape in a ${name} group with a clip path follows the mouse`, async ({ page }) => {
      await load(page, `<defs><clipPath id="cut"><rect x="0" y="0" width="900" height="900"/></clipPath></defs>
        <g id="g" clip-path="url(#cut)" transform="${transform}">${RECT}${OTHER}</g>`)
      await enter(page)
      await select(page)
      const [start, steps] = [(await boxOf(page))[0]!.points, await undoSize(page)]
      // The corners of the box go around from the upper left one: the lower right is the third.
      const grip = async (name: string): Promise<Point> => {
        const { x, y, width, height } = (await page.locator(`#selectorGrip_resize_${name}`).boundingBox())!
        return [x + width / 2, y + height / 2]
      }
      const names = ['nw', 'ne', 'se', 'sw']
      const corner = await toScreen(page, start[2]!)
      const grips = await Promise.all(names.map(async name => ({ name, place: await grip(name) })))
      grips.sort((a, b) => Math.hypot(a.place[0] - corner[0], a.place[1] - corner[1]) - Math.hypot(b.place[0] - corner[0], b.place[1] - corner[1]))
      await takeGrip(page, `resize_${grips[0]!.name}`, [30, 20])
      await page.mouse.up()
      const now = (await boxOf(page))[0]!.points
      expect(Math.hypot(now[0]![0] - start[0]![0], now[0]![1] - start[0]![1]), 'the corner across').toBeLessThan(0.6)
      expect(Math.hypot(now[2]![0] - start[2]![0] - 30, now[2]![1] - start[2]![1] - 20), 'the corner under the mouse').toBeLessThan(0.6)
      expect(await undoSize(page), 'one step').toBe(steps + 1)
    })
  }

  for (const [name, transform] of Object.entries({ moved: 'translate(63 44)', stretched: 'scale(1.3 0.8)' })) {
    test(`a side of a shape in a ${name} group with a clip path that is pulled goes to the grid`, async ({ page }) => {
      await load(page, `<defs><clipPath id="cut"><rect x="0" y="0" width="900" height="900"/></clipPath></defs>
        <g id="g" clip-path="url(#cut)" transform="${transform}">${RECT}${OTHER}</g>`)
      await enter(page)
      await select(page)
      await setSnapping(page, true)
      const start = reach(await boxOf(page))
      await takeGrip(page, 'resize_se', [33, 22])
      await page.mouse.up()
      const now = reach(await boxOf(page))
      expect(now.left, 'left').toBeCloseTo(start.left, 1)
      expect(now.top, 'top').toBeCloseTo(start.top, 1)
      // The grid has a step of ten.
      for (const [side, pull] of [['right', 33], ['bottom', 22]] as const) {
        expect(Math.abs(now[side] - start[side] - pull), `${side}: under the mouse`).toBeLessThan(5.6)
        expect(Math.abs(now[side] - Math.round(now[side] / 10) * 10), `${side} is ${now[side]}`).toBeLessThan(0.1)
      }
    })
  }
})
