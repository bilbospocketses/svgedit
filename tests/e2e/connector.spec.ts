import { test, expect } from './fixtures.js'
import { ASKS, look } from './ask-helpers.js'
import { reach, setSnapping, undoSize } from './box-helpers.js'
import { clickOn, onScreen, openDrawing, pull, savedShapes, type Place } from './draw-helpers.js'
import { enterGroup } from './group-helpers.js'
import { visitAndApproveStorage, waitForExtensions } from './helpers.js'
import { outlines, redo, undo } from './outlines.js'
import type { Page } from '@playwright/test'

// The connector tool draws a line between two shapes. It belongs to them: it goes along with each, and
// what the tool does not finish leaves nothing behind.

/** The boxes of the shapes: left, top, width, height. */
type Box = [number, number, number, number]
const BOXES: Record<string, Box> = { a: [40, 40, 60, 40], b: [300, 200, 60, 40], c: [440, 60, 60, 40] }
const RECTS = Object.entries(BOXES).map(([id, [x, y, width, height]]) =>
  `<rect id="${id}" x="${x}" y="${y}" width="${width}" height="${height}" fill="#ccffcc"/>`).join('')

const [A, B, C] = ['a', 'b', 'c'].map((id): Place => {
  const [x, y, width, height] = BOXES[id]!
  return [x + width / 2, y + height / 2]
}) as [Place, Place, Place]
const NOWHERE: Place = [200, 320]

const errors: string[] = []

/** The connectors as they are drawn, with the box of each shape at that time. An id with a space must be in one of the pairs. */
const lines = (page: Page, pairs: string[] = []) => page.evaluate((pairs) => {
  const toDrawing = document.querySelector<SVGGElement>('#svgcontent g.layer')!.getScreenCTM()!.inverse()
  const place = (element: SVGGraphicsElement, x: number, y: number) => {
    const point = new DOMPoint(x, y).matrixTransform(toDrawing.multiply(element.getScreenCTM()!))
    return [point.x, point.y] as [number, number]
  }
  return [...document.querySelectorAll<SVGPolylineElement>('#svgcontent [id^="conn_"]')].map((line) => {
    const mark = line.getAttributeNS('http://svg-edit.googlecode.com', 'connector')
    const ends = (pairs.find(pair => pair.replace('-', ' ') === mark)?.split('-') ?? mark?.split(' ')) ?? []
    const { points } = line
    return {
      ends,
      from: place(line, points.getItem(0).x, points.getItem(0).y),
      to: place(line, points.getItem(points.numberOfItems - 1).x, points.getItem(points.numberOfItems - 1).y),
      boxes: ends.map((id) => {
        const shape = document.getElementById(id) as unknown as SVGGraphicsElement
        const { x, y, width, height } = shape.getBBox()
        const corners = [[x, y], [x + width, y], [x, y + height], [x + width, y + height]].map(([x, y]) => place(shape, x!, y!))
        const [across, down] = [corners.map(([x]) => x), corners.map(([, y]) => y)]
        return [[Math.min(...across), Math.min(...down)], [Math.max(...across), Math.max(...down)]] as [[number, number], [number, number]]
      })
    }
  })
}, pairs)

/** How far a point is from the edge of a box. */
const fromEdge = ([x, y]: Place, [[left, top], [right, bottom]]: readonly [Place, Place]) => {
  const outside = Math.hypot(Math.max(left - x, 0, x - right), Math.max(top - y, 0, y - bottom))
  return outside || Math.min(x - left, right - x, y - top, bottom - y)
}

/** There are lines between these pairs of shapes and no others, and each touches both of its shapes. */
async function expectConnected (page: Page, pairs: string[], label: string) {
  const all = await lines(page, pairs)
  expect(all.map(({ ends }) => ends.join('-')).sort(), label).toEqual([...pairs].sort())
  for (const { ends, from, to, boxes } of all) {
    expect(fromEdge(from, boxes[0]!), `${label}: ${ends.join('-')} touches ${ends[0]}`).toBeLessThan(1)
    expect(fromEdge(to, boxes[1]!), `${label}: ${ends.join('-')} touches ${ends[1]}`).toBeLessThan(1)
  }
}

const chooseTool = (page: Page) => page.locator('#tool_connect').click()

/** The new line fades in and then gets its undo step. */
const waitForStep = (page: Page, steps: number) =>
  expect.poll(async () => [errors.length, await undoSize(page)],
    { message: 'HUNG: not this many undo steps, or an error of the page: [errors, steps]', timeout: 120_000 }).toEqual([0, steps])

const WAYS: Record<string, (page: Page, from: Place, to: Place) => Promise<void>> = {
  'two clicks': async (page, from, to) => {
    await clickOn(page, from)
    await page.mouse.move(...await onScreen(page, [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]), { steps: 3 })
    await clickOn(page, to)
  },
  'one pull': (page, from, to) => pull(page, [from, to])
}

async function connect (page: Page, from: Place, to: Place, way = 'two clicks') {
  const steps = await undoSize(page)
  await chooseTool(page)
  await WAYS[way]!(page, from, to)
  expect((await lines(page)).map(({ ends }) => ends.length), 'each line has two shapes').not.toContain(0)
  await waitForStep(page, steps + 1)
}

/** One step since then, which Undo takes back and Redo brings back, in the saved file too. */
async function expectOneStep (page: Page, before: Awaited<ReturnType<typeof savedShapes>>, steps: number, label: string) {
  const after = await savedShapes(page)
  expect(after, `${label}: it changes something`).not.toEqual(before)
  expect(await undoSize(page), `${label}: undo steps`).toBe(steps + 1)
  await undo(page)
  expect(await savedShapes(page), `${label}: undo`).toEqual(before)
  await redo(page)
  expect(await savedShapes(page), `${label}: redo`).toEqual(after)
  expect(errors, `${label}: errors of the page`).toEqual([])
}

test.describe('The connector tool', () => {
  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
    await waitForExtensions(page)
    await expect(page.locator('#tool_connect')).toBeAttached()
    await setSnapping(page, false)
    await openDrawing(page, RECTS)
    errors.length = 0
    page.on('pageerror', ({ message }) => { errors.push(message) })
  })

  for (const way of Object.keys(WAYS)) {
    test(`draws a line between two shapes by ${way}, as one step`, async ({ page }) => {
      const before = await savedShapes(page)
      await connect(page, A, B, way)
      await expectConnected(page, ['a-b'], 'drawn')
      const line = (await savedShapes(page)).filter(({ tag }) => tag === 'polyline')
      expect(line).toHaveLength(1)
      expect(line[0]!.text).toMatch(/:connector="a b"/)
      expect(line[0]!.text, 'behind the shapes').toBe((await savedShapes(page))[0]!.text)
      await expectOneStep(page, before, 0, 'the line')
      await expectConnected(page, ['a-b'], 'after redo')
    })

    test(`starts at a shape whose middle is at 0, by ${way}`, async ({ page }) => {
      for (const [id, box, press] of [['x', 'x="-30" y="100"', [15, 120]], ['y', 'x="150" y="-20"', [180, 12]], ['both', 'x="-30" y="-20"', [15, 10]]] as const) {
        await openDrawing(page, `<rect id="zero" ${box} width="60" height="40" fill="#ccccff"/><rect id="b" x="300" y="200" width="60" height="40"/>`)
        const before = await savedShapes(page)
        await connect(page, press, B, way)
        await expectConnected(page, ['zero-b'], id)
        await expectOneStep(page, before, 0, id)
      }
    })
  }

  for (const [name, from] of [['first', A], ['second', B]] as const) {
    test(`: its line goes along when the ${name} shape is dragged, and Undo takes both back`, async ({ page }) => {
      await connect(page, A, B)
      await page.locator('#tool_select').click()
      const before = await savedShapes(page)
      const [x, y] = await onScreen(page, from)
      await page.mouse.click(x, y)
      expect(await savedShapes(page), 'a click on the shape').toEqual(before)
      const steps = await undoSize(page)
      const [grabX, grabY] = await onScreen(page, from)
      await page.mouse.move(grabX, grabY)
      await page.mouse.down()
      await page.mouse.move(grabX + 60, grabY + 50, { steps: 4 })
      await expectConnected(page, ['a-b'], 'while the button is down')
      await page.mouse.move(grabX + 40, grabY + 90, { steps: 4 })
      await page.mouse.up()
      await expectConnected(page, ['a-b'], 'let go')
      await expectOneStep(page, before, steps, 'the drag')
      await expectConnected(page, ['a-b'], 'after redo')
      // The next move starts from where Undo has left the shapes.
      await undo(page)
      await clickOn(page, from === A ? B : A)
      await page.keyboard.press('ArrowDown')
      await expectConnected(page, ['a-b'], 'the other shape, by a key')
      await expectOneStep(page, before, steps, 'the key')
    })
  }

  test(': its line goes along when a number is typed for the shape, and with a drag back to the start', async ({ page }) => {
    await connect(page, A, B)
    await page.locator('#tool_select').click()
    const [before, steps] = [await savedShapes(page), await undoSize(page)]
    await clickOn(page, B)
    const [x, y] = await onScreen(page, B)
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 60, y + 50, { steps: 4 })
    await page.mouse.move(x, y, { steps: 4 })
    await page.mouse.up()
    expect(await savedShapes(page), 'back at the start').toEqual(before)
    expect(await undoSize(page), 'back at the start: undo steps').toBe(steps)
    await page.locator('#rect_width').locator('input').click({ clickCount: 3 })
    await page.keyboard.type('120')
    await page.keyboard.press('Enter')
    await expectConnected(page, ['a-b'], 'typed')
    await expectOneStep(page, before, steps, 'typed')
  })

  test(': its line still goes along in a drawing that was saved and opened again', async ({ page }) => {
    await connect(page, A, B)
    await page.evaluate(() => {
      const { svgCanvas } = window.svgEditor
      if (!svgCanvas.setSvgString(svgCanvas.getSvgString())) throw new Error('the drawing did not open')
      svgCanvas.undoMgr.resetUndoStack()
      window.svgEditor.updateCanvas()
    })
    await page.locator('#tool_select').click()
    const before = await savedShapes(page)
    await clickOn(page, A)
    await pull(page, [A, [120, 130]])
    await expectConnected(page, ['a-b'], 'dragged')
    await expectOneStep(page, before, 0, 'dragged')
  })

  test(': a shape moved by the arrow keys, Undo and Redo leave shape and line exactly where they were', async ({ page }) => {
    await connect(page, A, B)
    await page.locator('#tool_select').click()
    const steps = await undoSize(page)
    const states = [await savedShapes(page)]
    const move = async (key: string) => {
      await page.evaluate(() => { window.svgEditor.svgCanvas.selectOnly([document.getElementById('a')!], true) })
      await page.keyboard.press(key)
      await expectConnected(page, ['a-b'], key)
      states.push(await savedShapes(page))
      expect(await undoSize(page), key).toBe(steps + states.length - 1)
    }
    await move('ArrowDown')
    await undo(page)
    expect(await savedShapes(page), 'undo').toEqual(states[0])
    await redo(page)
    expect(await savedShapes(page), 'redo').toEqual(states[1])
    await move('ArrowRight')
    await move('ArrowDown')
    for (const i of [2, 1, 0]) {
      await undo(page)
      expect(await savedShapes(page), `back to ${i}`).toEqual(states[i])
    }
    // The next step starts from there, and not from what the line had before Undo.
    states.length = 1
    await move('ArrowRight')
    await undo(page)
    expect(await savedShapes(page), 'after a new step').toEqual(states[0])
  })

  for (const [name, place] of [['lies beside its shapes', 'points="130,20 200,10 290,150"'], ['has a transform', 'points="100,60 200,140 300,220" transform="translate(15 25)"']] as const) {
    test(`: a line in a file that ${name} is left alone until one of the shapes moves`, async ({ page }) => {
      await openDrawing(page, `${RECTS}<polyline id="conn_1" ${place} fill="none" stroke="#000000" stroke-width="4" se:connector="a b"/>`)
      const before = await savedShapes(page)
      for (const shape of [A, B, NOWHERE, A]) {
        await clickOn(page, shape)
        expect(await savedShapes(page), 'a click').toEqual(before)
      }
      expect(await undoSize(page), 'undo steps').toBe(0)
      await pull(page, [A, [120, 130], A])
      expect(await savedShapes(page), 'a drag back to the start').toEqual(before)
      expect(await undoSize(page), 'a drag back to the start: undo steps').toBe(0)
      await pull(page, [A, [120, 130]])
      await expectConnected(page, ['a-b'], 'dragged')
      await expectOneStep(page, before, 0, 'dragged')
    })
  }

  const [SHAPE_A, SHAPE_B] = [RECTS.slice(0, RECTS.indexOf('<rect id="b"')), RECTS.slice(RECTS.indexOf('<rect id="b"'))]
  const INSIDE: Record<string, string> = {
    'a group': `<g>${SHAPE_A}<rect x="40" y="100" width="60" height="20"/></g>${SHAPE_B}`,
    'a text, as a part of it': `<text x="40" y="70" font-size="30" text-anchor="start"><tspan id="a">HHH</tspan></text>${SHAPE_B}`,
    'a group that was moved': `<g transform="translate(60 50)">${SHAPE_A}</g>${SHAPE_B}`,
    'a group that is turned': `<g transform="rotate(30 70 60)">${SHAPE_A}</g>${SHAPE_B}`,
    'a group that is stretched': `<g transform="translate(60 10) scale(2 1.5)">${SHAPE_A}</g>${SHAPE_B}`,
    'a turned group in a moved group': `<g transform="translate(60 50)"><g transform="rotate(30 70 60)">${SHAPE_A}</g></g>${SHAPE_B}`,
    'the same group as the other shape': `<g transform="translate(30 20)">${RECTS}</g>`
  }

  /** The middle of a shape as it is seen. */
  const middleOf = async (page: Page, id: string): Promise<Place> => {
    const { x, y, width, height } = (await page.locator(`#${id}`).boundingBox())!
    const [left, top] = await onScreen(page, [0, 0])
    return [x + width / 2 - left, y + height / 2 - top]
  }

  for (const [name, body] of Object.entries(INSIDE)) {
    if (body.includes('transform')) {
      test(`draws a line that touches a shape in ${name}`, async ({ page }) => {
        await openDrawing(page, body)
        const before = await savedShapes(page)
        const [a, b] = [await middleOf(page, 'a'), await middleOf(page, 'b')]
        await chooseTool(page)
        await clickOn(page, a)
        await page.mouse.move(...await onScreen(page, [220, 160]), { steps: 3 })
        const { from } = (await lines(page))[0]!
        await clickOn(page, b)
        await waitForStep(page, 1)
        await expectConnected(page, ['a-b'], 'drawn')
        expect(fromEdge(from, (await lines(page))[0]!.boxes[0]!), 'the begun line touched it too').toBeLessThan(1)
        await expectOneStep(page, before, 0, 'drawn')
      })
    }

    test(`: its line goes along when a shape in ${name} is dragged, and Undo takes both back`, async ({ page }) => {
      await openDrawing(page, `${body}<polyline id="conn_1" points="100,60 200,140 300,220" fill="none" stroke="#000000" se:connector="a b"/>`)
      const before = await savedShapes(page)
      await clickOn(page, await middleOf(page, 'a'))
      // The panel for the group may have moved the canvas.
      const [x, y] = await onScreen(page, await middleOf(page, 'a'))
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + 60, y + 50, { steps: 4 })
      await expectConnected(page, ['a-b'], 'while the button is down')
      await page.mouse.move(x + 40, y + 90, { steps: 4 })
      await page.mouse.up()
      await expectConnected(page, ['a-b'], 'let go')
      await expectOneStep(page, before, 0, 'the drag')
      await expectConnected(page, ['a-b'], 'after redo')
    })
  }

  /** How far the start of the line is from the outline of shape `a` as it is seen. */
  const fromOutline = (page: Page) => page.evaluate(() => {
    const line = document.querySelector<SVGPolylineElement>('#svgcontent [id^="conn_"]')!
    const shape = document.getElementById('a') as unknown as SVGGeometryElement
    const start = line.points.getItem(0).matrixTransform(line.getScreenCTM()!)
    const [matrix, length] = [shape.getScreenCTM()!, shape.getTotalLength()]
    return Math.min(...Array.from({ length: 2001 }, (_, i) => {
      const point = shape.getPointAtLength(length * i / 2000).matrixTransform(matrix)
      return Math.hypot(point.x - start.x, point.y - start.y)
    }))
  })

  // The line ends at the upright box around what is seen. A circle fills its box all but the corners: 4.5 px.
  for (const [name, shape, limit] of [
    ['a circle', '<circle id="a" cx="100" cy="90" r="30" fill="#ccffcc"/>', 6],
    ['a turned rectangle', '<rect id="a" x="70" y="70" width="60" height="40" fill="#ccffcc" transform="rotate(45 100 90)"/>', 1]
  ] as const) {
    test(`draws a line that ends close to ${name} in a turned group, and leaves nothing else`, async ({ page }) => {
      await openDrawing(page, `<g transform="rotate(45 100 90)">${shape}</g>${SHAPE_B}`)
      const before = await savedShapes(page)
      await connect(page, [100, 90], B)
      expect(await fromOutline(page), 'from the outline').toBeLessThan(limit)
      expect((await savedShapes(page)).filter(({ tag }) => tag !== 'polyline'), 'the other shapes').toEqual(before)
      await expectOneStep(page, before, 0, 'drawn')
      await page.locator('#tool_select').click()
      const drawn = await savedShapes(page)
      await clickOn(page, [100, 90])
      await pull(page, [[100, 90], [130, 160]])
      expect(await fromOutline(page), 'from the outline, dragged').toBeLessThan(limit)
      await expectOneStep(page, drawn, 1, 'dragged')
    })
  }

  // Both are read from the same corners: only their number and their size say what they are.
  for (const [name, field, says] of [
    ['star', 'starNumPoints', 'shape="star" point="4" r="40" starRadiusMultiplier="2" radialshift="0"'],
    ['polygon', 'polySides', 'shape="regularPoly" sides="4" edge="56.57"']
  ] as const) {
    test(`: its line goes along when a ${name} gets another number of corners, in one step`, async ({ page }) => {
      const shape = (transform = '') => `<polygon id="p" ${says} points="120,180 160,220 120,260 80,220 120,180" fill="#ccccff"${transform}/>`
      const type = async (number: string) => {
        await clickOn(page, [120, 220])
        // Not with the mouse: another button can lie over the last field of the panel.
        await page.locator(`#${field}`).locator('input').press('ControlOrMeta+a')
        await page.keyboard.type(number)
        await page.keyboard.press('Enter')
      }
      await openDrawing(page, `${RECTS}${shape()}<polyline id="conn_1" points="160,200 300,150 440,90" fill="none" stroke="#000000" se:connector="p c"/>`)
      for (const [steps, number] of ['3', '9'].entries()) {
        const before = await savedShapes(page)
        await type(number)
        await expectConnected(page, ['p-c'], number)
        await expectOneStep(page, before, steps, number)
        await expectConnected(page, ['p-c'], `${number}, after redo`)
      }
      const after = await savedShapes(page)
      await type('9')
      expect(await savedShapes(page), 'its own number').toEqual(after)
      expect(await undoSize(page), 'its own number: undo steps').toBe(2)

      await openDrawing(page, `${RECTS}${shape(' transform="rotate(30 120 220)"')}`)
      const turned = await savedShapes(page)
      await type('3')
      await expectOneStep(page, turned, 0, 'a turned one')
    })
  }

  /** Which of the two buttons are hidden themselves, whether or not their panel is shown. */
  const hiddenButtons = (page: Page) => page.evaluate(() =>
    ['tool_clone', 'tool_topath'].filter(id => getComputedStyle(document.getElementById(id)!).display === 'none'))

  for (const [name, leave] of [
    ['nothing is selected any more', page => clickOn(page, NOWHERE)],
    ['the last line is deleted', page => page.keyboard.press('Delete')],
    ['a drawing without a line is opened', page => openDrawing(page, RECTS)]
  ] as const satisfies [string, (page: Page) => Promise<void>][]) {
    test(`: its line hides Clone and To path, and they come back when ${name}`, async ({ page }) => {
      await connect(page, A, B)
      await page.locator('#tool_select').click()
      await clickOn(page, NOWHERE)
      await clickOn(page, [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2])
      expect(await hiddenButtons(page), 'the line is selected').toEqual(['tool_clone', 'tool_topath'])
      await leave(page)
      expect(await hiddenButtons(page), name).toEqual([])
      await clickOn(page, C)
      expect(await page.evaluate(() => window.svgEditor.svgCanvas.getSelectedElements().map(element => element?.id))).toEqual(['c'])
      for (const id of ['tool_clone', 'tool_topath']) await expect(page.locator(`#${id}`), 'for a shape').toBeVisible()
      expect(errors).toEqual([])
    })
  }

  for (const isHeld of [false, true]) {
    test(`forgets a line that is begun when another drawing is opened${isHeld ? ' while the button is down' : ''}`, async ({ page }) => {
      await chooseTool(page)
      await page.mouse.move(...await onScreen(page, A))
      await page.mouse.down()
      if (!isHeld) await page.mouse.up()
      await page.mouse.move(...await onScreen(page, [200, 200]), { steps: 3 })
      expect(await lines(page), 'the line is begun').toHaveLength(1)
      await openDrawing(page, '<rect id="x" x="100" y="80" width="60" height="40" fill="#ffcccc"/><rect id="y" x="300" y="260" width="60" height="40" fill="#ffffcc"/>')
      const before = await savedShapes(page)
      await page.mouse.move(...await onScreen(page, [130, 100]), { steps: 3 })
      if (isHeld) await page.mouse.up()
      expect(await page.evaluate(() => window.svgEditor.svgCanvas.getStarted()), 'nothing is being drawn').toBe(false)
      expect(await savedShapes(page), 'the mouse moves on').toEqual(before)
      await clickOn(page, [130, 100])
      await page.mouse.move(...await onScreen(page, [230, 190]), { steps: 3 })
      expect(await undoSize(page), 'the first click: undo steps').toBe(0)
      await clickOn(page, [330, 280])
      await waitForStep(page, 1)
      await expectConnected(page, ['x-y'], 'the new line')
      await expectOneStep(page, before, 0, 'the new line')
    })
  }

  test(': its line touches a shape in a group in a layer that has a transform, and goes along', async ({ page }) => {
    await openDrawing(page, INSIDE['a group that is turned']!)
    await page.evaluate(() => { document.querySelector('#svgcontent g.layer')!.setAttribute('transform', 'translate(40 20) scale(1.2)') })
    await connect(page, await middleOf(page, 'a'), await middleOf(page, 'b'))
    await expectConnected(page, ['a-b'], 'drawn')
    await page.locator('#tool_select').click()
    const [before, steps] = [await savedShapes(page), await undoSize(page)]
    await clickOn(page, await middleOf(page, 'a'))
    const [x, y] = await middleOf(page, 'a')
    await pull(page, [[x, y], [x + 50, y + 70]])
    await expectConnected(page, ['a-b'], 'dragged')
    await expectOneStep(page, before, steps, 'dragged')
  })

  test(': its line stays between the shapes when everything is dragged at once', async ({ page }) => {
    await connect(page, A, B)
    await page.locator('#tool_select').click()
    const [before, steps] = [await savedShapes(page), await undoSize(page)]
    await clickOn(page, NOWHERE)
    await page.keyboard.press('ControlOrMeta+a')
    await pull(page, [A, [130, 110]])
    await expectConnected(page, ['a-b'], 'everything')
    await expectOneStep(page, before, steps, 'everything')
  })

  const MIDDLE: Place = [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2]
  const saveAndOpen = (page: Page) => page.evaluate(() => {
    const { svgCanvas } = window.svgEditor
    if (!svgCanvas.setSvgString(svgCanvas.getSvgString())) throw new Error('the drawing did not open')
    svgCanvas.undoMgr.resetUndoStack()
    window.svgEditor.updateCanvas()
  })

  /** Draws the line from `a` to `b` and selects it alone, with a click. */
  async function selectLine (page: Page) {
    if (!(await lines(page)).length) await connect(page, A, B)
    await page.locator('#tool_select').click()
    await clickOn(page, NOWHERE)
    await clickOn(page, MIDDLE)
    expect(await page.evaluate(() => window.svgEditor.svgCanvas.getSelectedElements().map(element => element?.id)), 'the line is selected')
      .toEqual([expect.stringMatching(/^conn_/)])
  }

  /** Counts what the canvas tells of changes, as each `change` of an embedding page comes from one. */
  const countChanged = (page: Page) => page.evaluateHandle(() => {
    const count = { changed: 0 }
    const { svgCanvas } = window.svgEditor
    const previous = svgCanvas.bind('changed', (...args: unknown[]) => {
      count.changed++
      return previous?.(...args)
    })
    return count
  })

  /** The lines as they are written in the page itself. The saved file rounds their numbers. */
  const written = (page: Page) => page.evaluate(() => [...document.querySelectorAll('#svgcontent [id^="conn_"]')]
    .map(line => [line.getAttribute('points'), line.getAttribute('transform')]))

  /** Types a number into a field of the top panel. */
  async function typeInto (page: Page, field: string, number: string, key: string | null = 'Enter') {
    await page.locator(`#${field}`).locator('input').press('ControlOrMeta+a')
    await page.keyboard.type(number)
    if (key) await page.keyboard.press(key)
  }

  /** Another edit, which has nothing to do with the line: its Undo and Redo change nothing else. */
  async function expectOwnStep (page: Page, label: string) {
    await clickOn(page, NOWHERE)
    await clickOn(page, C)
    const [before, steps] = [await savedShapes(page), await undoSize(page)]
    await typeInto(page, 'rect_width', '90')
    await expectOneStep(page, before, steps, `the width of another shape after ${label}`)
  }

  const EDITS_OF_A_LINE: Record<string, (page: Page) => Promise<void>> = {
    'is dragged': page => pull(page, [MIDDLE, [MIDDLE[0] + 60, MIDDLE[1] + 90]]),
    'gets an angle': page => typeInto(page, 'angle', '45'),
    'is turned by a script': page => page.evaluate(() => { window.svgEditor.svgCanvas.setRotationAngle(30) }),
    'gets an arrow key': page => page.keyboard.press('ArrowDown'),
    'is aligned to the page': page => page.evaluate(() => { window.svgEditor.svgCanvas.alignSelectedElements('l', 'page') }),
    'is flipped': page => page.locator('#tool_flip_h').click(),
    'gets another place by its field': page => typeInto(page, 'selected_x', '10'),
    'gets another place by a script': page => page.evaluate(() => { window.svgEditor.svgCanvas.changeSelectedAttribute('x', 10) })
  }
  for (const [name, edit] of Object.entries(EDITS_OF_A_LINE)) {
    for (const isOpened of [false, true]) {
      test(`: its line stays where it is, without a step, when it alone ${name}${isOpened ? ', in a file that was opened' : ''}`, async ({ page }) => {
        await connect(page, A, B)
        if (isOpened) await saveAndOpen(page)
        // Undo leaves a step for Redo.
        await page.locator('#tool_select').click()
        await clickOn(page, C)
        await page.keyboard.press('ArrowDown')
        const moved = await savedShapes(page)
        await undo(page)
        await selectLine(page)
        await page.evaluate(() => { window.svgEditor.markSaved() })
        /** What the editor shows and knows of the line and of the history. */
        const look = async () => ({
          fields: await Promise.all(['angle', 'selected_x', 'selected_y'].map(id => page.locator(`#${id}`).locator('input').inputValue())),
          // Firefox keeps more digits of a line that was drawn anew than its text has.
          outline: (await page.locator('#selectedBox0').getAttribute('d'))!.replace(/\d+\.\d+/g, number => Number(number).toFixed(2)),
          turned: await page.locator('#selectedBox0').evaluate(box => box.parentElement!.getAttribute('transform') || null),
          isUnsaved: await page.evaluate(() => window.svgEditor.showSaveWarning),
          redo: await page.evaluate(() => window.svgEditor.svgCanvas.undoMgr.getRedoStackSize()),
          buttons: await page.evaluate(() => ['tool_undo', 'tool_redo'].map(id => (document.getElementById(id) as HTMLInputElement).disabled))
        })
        const [before, text, steps, told] = [await savedShapes(page), await written(page), await undoSize(page), await countChanged(page)]
        const shown = await look()
        expect([shown.isUnsaved, shown.redo], 'at first').toEqual([false, 1])
        await edit(page)
        expect(await written(page), name).toEqual(text)
        expect(await savedShapes(page), name).toEqual(before)
        expect(await undoSize(page), `${name}: undo steps`).toBe(steps)
        expect(await told.evaluate(({ changed }) => changed), `${name}: changed`).toBe(0)
        expect(await page.evaluate(() => window.svgEditor.svgCanvas.undoMgr.isChangeOpen()), 'nothing is open').toBe(false)
        expect(await look(), `${name}: what the editor shows`).toEqual(shown)
        await redo(page)
        expect(await savedShapes(page), `${name}: Redo of the step before`).toEqual(moved)
        await undo(page)
        await expectOwnStep(page, name)
        expect(errors).toEqual([])
      })
    }
  }

  // Browsers differ in how they write the points of a line, and other programs round them more.
  for (const points of ['100,78.4615 200,140 300,201.538', '100 78.4615 200 140 300 201.538', '100,78.46 200,140 300,201.54']) {
    test(`: a line that a file writes as ${points} is left as it is written`, async ({ page }) => {
      await openDrawing(page, `${RECTS}<polyline id="conn_1" points="${points}" fill="none" stroke="#000000" stroke-width="5" se:connector="a b"/>`)
      for (const edit of ['is dragged', 'gets an arrow key', 'is flipped']) {
        await selectLine(page)
        await EDITS_OF_A_LINE[edit]!(page)
        expect(await written(page), edit).toEqual([[points, null]])
        expect(await undoSize(page), `${edit}: undo steps`).toBe(0)
      }
      await expectOwnStep(page, 'that')
    })
  }

  test(': an arrow key for its line and a free shape together is one step and tells once', async ({ page }) => {
    await connect(page, A, B)
    await page.locator('#tool_select').click()
    const [before, steps] = [await savedShapes(page), await undoSize(page)]
    await page.evaluate(() => {
      window.svgEditor.svgCanvas.selectOnly([document.querySelector('#svgcontent [id^="conn_"]')!, document.getElementById('c')!])
    })
    const told = await countChanged(page)
    await page.keyboard.press('ArrowDown')
    expect(await told.evaluate(({ changed }) => changed), 'changed').toBe(1)
    await expectConnected(page, ['a-b'], 'moved')
    expect((await savedShapes(page)).filter(({ id }) => id !== 'c'), 'the others').toEqual(before.filter(({ id }) => id !== 'c'))
    await expectOneStep(page, before, steps, 'moved')
  })

  // Its shapes hold it, but nothing did when this file was written.
  const STALE = '<polyline id="conn_1" points="130,20 200,10 290,150" fill="none" stroke="#000000" stroke-width="8" se:connector="a b"/>'

  test(': a line in a file that lies beside its shapes is one step when it alone is dragged', async ({ page }) => {
    await openDrawing(page, `${RECTS}${STALE}`)
    const before = await savedShapes(page)
    await clickOn(page, [200, 11])
    expect(await undoSize(page), 'a click').toBe(0)
    const told = await countChanged(page)
    await pull(page, [[200, 11], [230, 60]])
    await expectConnected(page, ['a-b'], 'dragged')
    expect(await told.evaluate(({ changed }) => changed), 'changed').toBe(1)
    await expectOneStep(page, before, 0, 'dragged')
    await expectConnected(page, ['a-b'], 'after redo')
    await expectOwnStep(page, 'the drag')
  })

  // A path has no x of its own, so the line goes along with each letter.
  const PATH = '<path id="p" d="M40,40 L100,40 L100,100 L40,100 z" fill="#ccffcc"/>'
  const PATH_LINE = STALE.replace('"a b"', '"p b"')

  const WITHOUT_A_STEP: Record<string, (page: Page) => Promise<void>> = {
    'a number typed and typed back': async (page) => {
      await typeInto(page, 'selected_x', '75', null)
      await expectConnected(page, ['p-b'], 'typed')
      await typeInto(page, 'selected_x', '40')
    },
    'a drag back to the start': page => pull(page, [A, [120, 130], A]),
    'a turn back to the start': async (page) => {
      const { x, y, width, height } = (await page.locator('#selectorGrip_rotate').boundingBox())!
      const grip = [x + width / 2, y + height / 2] as const
      await page.mouse.move(...grip)
      await page.mouse.down()
      // With Shift it turns by 45 degrees at a time, and so goes back to exactly none.
      await page.keyboard.down('Shift')
      await page.mouse.move(grip[0] + 60, grip[1], { steps: 4 })
      expect(await page.locator('#p').getAttribute('transform'), 'turned').toContain('rotate(45')
      await expectConnected(page, ['p-b'], 'turned')
      await page.mouse.move(...grip, { steps: 4 })
      await page.mouse.up()
      await page.keyboard.up('Shift')
    },
    'Undo in the middle of the typing': async (page) => {
      await typeInto(page, 'selected_x', '75', null)
      await undo(page)
    }
  }
  for (const [name, act] of Object.entries(WITHOUT_A_STEP)) {
    test(`: a line in a file is as it was after ${name}, and the next step leaves it alone`, async ({ page }) => {
      await openDrawing(page, `${PATH}${RECTS.slice(RECTS.indexOf('<rect id="b"'))}${PATH_LINE}`)
      const [before, text] = [await savedShapes(page), await written(page)]
      await clickOn(page, A)
      await act(page)
      expect(await written(page), name).toEqual(text)
      expect(await savedShapes(page), name).toEqual(before)
      expect(await undoSize(page), `${name}: undo steps`).toBe(0)
      await expectOwnStep(page, name)
    })
  }

  test(': a shape that a script moves without a step takes its line along, and the next step leaves both alone', async ({ page }) => {
    await connect(page, A, B)
    await page.locator('#tool_select').click()
    const steps = await undoSize(page)
    await clickOn(page, A)
    await page.evaluate(() => { window.svgEditor.svgCanvas.moveSelectedElements(30, 60, false) })
    await expectConnected(page, ['a-b'], 'moved')
    expect(await undoSize(page), 'undo steps').toBe(steps)
    await expectOwnStep(page, 'the move')
    await expectConnected(page, ['a-b'], 'after the next step')
  })

  // The line of a file lies right, and its numbers are written as the browser writes them.
  const PLAIN_LINE = '<polyline id="conn_1" points="100,78.4615 200,140 300,201.538" fill="none" stroke="#000000" stroke-width="5" se:connector="a b"/>'

  for (const [name, body] of [
    ['in the layer of its shapes', `${RECTS}${PLAIN_LINE}`],
    ['in a layer of its own', `${RECTS}</g><g class="layer"><title>Layer 2</title>${PLAIN_LINE}`]
  ] as const) {
    test(`: its line, ${name}, goes along when the page is fitted to the drawing, in one step`, async ({ page }) => {
      await openDrawing(page, body)
      const before = await savedShapes(page)
      expect(await page.evaluate(() => window.svgEditor.svgCanvas.setResolution('fit', 0))).toBe(true)
      await expectConnected(page, ['a-b'], 'fitted')
      await expectOneStep(page, before, 0, 'fitted')
      await expectConnected(page, ['a-b'], 'after redo')
      await undo(page)
      await expectConnected(page, ['a-b'], 'after undo')
      // The mouse reaches the shapes of the current layer only.
      await page.evaluate(() => { window.svgEditor.svgCanvas.setCurrentLayer('Layer 1') })
      await expectOwnStep(page, 'that')
    })
  }

  /** The end of the line with the arrow keeps a distance to the box around its shape: half of 5 line widths. */
  async function expectArrow (page: Page, end: 'from' | 'to', label: string) {
    const { left, top, right, bottom } = reach(await outlines(page, 'a'))
    const off = 2.5 * Number(await page.locator('#svgcontent [id^="conn_"]').getAttribute('stroke-width'))
    const [line] = await lines(page)
    expect(fromEdge(line![end], [[left - off, top - off], [right + off, bottom + off]]), `${label}: the arrow is at its shape`).toBeLessThan(1)
    const other = end === 'from' ? 'to' : 'from'
    expect(fromEdge(line![other], line!.boxes[other === 'from' ? 0 : 1]!), `${label}: the other end touches its shape`).toBeLessThan(1)
  }

  for (const [name, shape, side] of [
    ['start, at a circle', '<circle id="a" cx="70" cy="60" r="25" fill="#ccffcc"/>', 'start'],
    ['start, at a moved circle', '<circle id="a" cx="60" cy="50" r="25" fill="#ccffcc" transform="matrix(1 0 0 1 10 10)"/>', 'start'],
    ['end, at a turned ellipse', '<ellipse id="a" cx="70" cy="60" rx="30" ry="20" fill="#ccffcc" transform="rotate(30 70 60)"/>', 'end'],
    ['end, at a turned path', '<path id="a" d="M40,40 L100,40 L100,80 L40,80 z" fill="#ccffcc" transform="rotate(30 70 60)"/>', 'end']
  ] as const) {
    test(`: its line with an arrow at the ${name}, goes along with every edit, one step each`, async ({ page }) => {
      await openDrawing(page, `${shape}${RECTS.slice(RECTS.indexOf('<rect id="b"'))}`)
      const end = side === 'start' ? 'from' : 'to'
      await connect(page, ...(side === 'start' ? [A, B] as const : [B, A] as const))
      const edit = async (label: string, act: () => Promise<void>) => {
        const [before, steps] = [await savedShapes(page), await undoSize(page)]
        await act()
        await expectOneStep(page, before, steps, label)
        await expectArrow(page, end, label)
      }
      await edit('the arrow is chosen', async () => {
        await page.locator(`#${side}_marker_list_opts`).click()
        await page.locator(`#mkr_${side}_leftarrow`).click()
      })
      await page.locator('#tool_select').click()
      const drag = async (from: Place, to: Place) => {
        await clickOn(page, NOWHERE)
        await pull(page, [from, to])
      }
      await edit('dragged', () => drag(A, [110, 90]))
      await edit('dragged again', () => drag([110, 90], [150, 60]))
      await edit('an arrow key', async () => {
        await clickOn(page, NOWHERE)
        await clickOn(page, [150, 60])
        await page.keyboard.press('ArrowDown')
      })
      await edit('the other shape', () => drag(B, [330, 300]))
    })
  }

  test(': its line at a rectangle turned by 90 degrees adds nothing to the drawing when the other shape is dragged', async ({ page }) => {
    /** The paths without a shape: in the drawing, and in the saved file. */
    const emptyPaths = () => page.evaluate(() => [
      document.querySelectorAll('#svgcontent path:not([d])').length,
      new DOMParser().parseFromString(window.svgEditor.svgCanvas.getSvgString(), 'image/svg+xml').querySelectorAll('path:not([d])').length
    ])
    await openDrawing(page, `${RECTS.replace('/>', ' transform="rotate(90 70 60)"/>')}${PLAIN_LINE}`)
    expect(await page.locator('#a').getAttribute('transform')).toContain('rotate(90')
    const before = await savedShapes(page)
    await pull(page, [B, [330, 300]], 40)
    expect(await emptyPaths(), 'empty paths').toEqual([0, 0])
    await expectConnected(page, ['a-b'], 'dragged')
    await expectOneStep(page, before, 0, 'dragged')
    expect(await emptyPaths(), 'empty paths, after redo').toEqual([0, 0])
  })

  /** Collects the errors that the page writes to the console. Browsers differ in how they tell a test of them. */
  const listen = (page: Page) => page.evaluateHandle(() => {
    const said: string[] = []
    const { error } = console
    console.error = (...args: unknown[]) => {
      said.push(...args.filter(arg => arg instanceof Error).map(({ message }) => message))
      error(...args)
    }
    return said
  })

  test(': a drag is one step when an extension throws as the step is made, and the console tells once', async ({ page }) => {
    await connect(page, A, B)
    await page.locator('#tool_select').click()
    const [before, steps, said] = [await savedShapes(page), await undoSize(page), await listen(page)]
    await page.evaluate(() => {
      window.svgEditor.svgCanvas.extensions.test = { name: 'test', beforeUndoStep () { throw new Error('an extension of the test') } }
    })
    await clickOn(page, NOWHERE)
    await pull(page, [A, [120, 130]])
    await expectConnected(page, ['a-b'], 'dragged')
    await expectOneStep(page, before, steps, 'dragged')
    expect(await said.jsonValue()).toEqual(['an extension of the test'])
  })

  test(': its line that could not be drawn to the end is left alone by the step of another shape', async ({ page }) => {
    await connect(page, A, B)
    await page.locator('#tool_select').click()
    const [steps, said] = [await undoSize(page), await listen(page)]
    const text = await written(page)
    await page.evaluate(() => {
      const { svgCanvas } = window.svgEditor
      svgCanvas.selectOnly([document.getElementById('a')!], true)
      const own = Object.getOwnPropertyDescriptor(SVGPointList.prototype, 'replaceItem')!
      const replace = own.value as (point: DOMPoint, index: number) => DOMPoint
      let calls = 0
      // The first end of the line is moved, and the second one is not.
      Object.defineProperty(SVGPointList.prototype, 'replaceItem', {
        ...own,
        value (this: SVGPointList, point: DOMPoint, index: number) {
          if (++calls === 2) throw new Error('a point of the test')
          return replace.call(this, point, index)
        }
      })
      try { svgCanvas.changeSelectedAttribute('width', 150) } finally { Object.defineProperty(SVGPointList.prototype, 'replaceItem', own) }
    })
    expect(await undoSize(page), 'undo steps').toBe(steps + 1)
    expect(await said.jsonValue()).toEqual(['a point of the test'])
    expect(await written(page), 'the line is as it was').toEqual(text)
    await expectOwnStep(page, 'the error')
    await clickOn(page, NOWHERE)
    await clickOn(page, A)
    await page.keyboard.press('ArrowDown')
    await expectConnected(page, ['a-b'], 'the next edit of its shape')
    expect(errors).toEqual([])
  })

  /** The line between these two shapes touches both, whatever the others do. */
  async function expectTouches (page: Page, pair: string, label: string) {
    const { from, to, boxes } = (await lines(page)).find(({ ends }) => ends.join('-') === pair)!
    expect(fromEdge(from, boxes[0]!), `${label}: ${pair}, the start`).toBeLessThan(1)
    expect(fromEdge(to, boxes[1]!), `${label}: ${pair}, the end`).toBeLessThan(1)
  }

  /**
   * An edit while one line cannot be drawn: one step, and Undo and Redo give the same drawings each time. The drawing
   * counts as changed, the other line follows, and only the console tells of the error.
   */
  async function expectStepInSpite (page: Page, label: string, edit: () => Promise<unknown>) {
    const [before, steps, said] = [await savedShapes(page), await undoSize(page), await listen(page)]
    await page.evaluate(() => { window.svgEditor.markSaved() })
    await edit()
    expect(errors, `${label}: errors of the page`).toEqual([])
    expect(await said.evaluate(({ length }) => length), `${label}: errors on the console`).toBeGreaterThan(0)
    expect(await page.evaluate(() => window.svgEditor.showSaveWarning), `${label}: counts as changed`).toBe(true)
    await expectTouches(page, 'a-c', label)
    const after = await savedShapes(page)
    await expectOneStep(page, before, steps, label)
    await undo(page)
    expect(await savedShapes(page), `${label}: undo again`).toEqual(before)
    await redo(page)
    expect(await savedShapes(page), `${label}: redo again`).toEqual(after)
  }

  const fit = (page: Page) => page.evaluate(() => { window.svgEditor.svgCanvas.setResolution('fit', 0) })

  // A group that is scaled to nothing has no way back from the drawing into it, so a line in it has no place.
  const inNothing = (ends: string) =>
    `<g id="nothing" transform="translate(200 100) scale(0)">${PLAIN_LINE.replace('conn_1', 'conn_9').replace('a b', ends)}</g>`
  const GROUP_A = `<g id="a">${SHAPE_A.replace(' id="a"', '')}<rect x="60" y="50" width="10" height="10"/></g>`
  const TO_C = PLAIN_LINE.replace('a b', 'a c').replace(/points="[^"]*"/, 'points="100,61.6216 270,70 440,78.3784"')

  const EDITS_OF_A: Record<string, (page: Page) => Promise<unknown>> = {
    'Fit to content': fit,
    'a drag': page => pull(page, [[50, 70], [100, 140]]),
    'an arrow key': async (page) => {
      await clickOn(page, [50, 70])
      await page.keyboard.press('ArrowDown')
    }
  }
  for (const [name, edit] of Object.entries(EDITS_OF_A)) {
    test(`: a line in a file that cannot be drawn costs no step, by ${name}`, async ({ page }) => {
      await openDrawing(page, `${GROUP_A}${SHAPE_B}${inNothing('a b')}${TO_C}`)
      await expectStepInSpite(page, name, () => edit(page))
    })
  }

  test(': a line in a file that cannot be drawn costs no step, by Paste', async ({ page }) => {
    const paste = () => page.evaluate(() => { window.svgEditor.svgCanvas.pasteElements('point', 200, 400) })
    const open = async (line: string) => {
      await openDrawing(page, `${GROUP_A}${SHAPE_B}${line}${TO_C}`)
      await page.evaluate(() => {
        const { svgCanvas } = window.svgEditor
        svgCanvas.selectOnly([document.getElementById('a')!])
        svgCanvas.copySelectedElements()
      })
    }
    // The line names a shape that is not there, until a copy gets its id.
    await open('')
    await paste()
    const id = await page.evaluate(() => window.svgEditor.svgCanvas.getSelectedElements()[0]!.id)
    await open(inNothing(`${id} b`))
    await expectStepInSpite(page, 'Paste', paste)
    await expect(page.locator(`#svgcontent #${id}`), 'the copy has that id').toHaveCount(1)
  })

  const selectA = (page: Page) => page.evaluate(() => { window.svgEditor.svgCanvas.selectOnly([document.getElementById('a')!], true) })
  const pasteAt = async (page: Page, place: Place) => {
    await selectA(page)
    await page.evaluate((place) => {
      const { svgCanvas } = window.svgEditor
      svgCanvas.copySelectedElements()
      svgCanvas.pasteElements('point', ...place)
    }, place)
  }
  /** What makes a copy of the first shape, and where the copy then lies. */
  const COPIES: Record<string, { copy: (page: Page) => Promise<void>, corner: Place }> = {
    Clone: {
      copy: async (page) => {
        await selectA(page)
        await page.locator('#tool_clone').click()
      },
      corner: [60, 60]
    },
    'Paste at the place of the shape': { copy: page => pasteAt(page, A), corner: [40, 40] },
    'Paste to the right of it': { copy: page => pasteAt(page, [A[0] + 100, A[1]]), corner: [140, 40] },
    'Paste below it': { copy: page => pasteAt(page, [A[0], A[1] + 100]), corner: [40, 140] }
  }
  for (const [name, { copy, corner }] of Object.entries(COPIES)) {
    for (const isNamed of [false, true]) {
      test(`: ${name} is one step that Undo and Redo repeat exactly${isNamed ? ', with a line in the file that names the copy' : ''}`, async ({ page }) => {
        const selectedId = () => page.evaluate(() => window.svgEditor.svgCanvas.getSelectedElements()[0]!.id)
        await copy(page)
        const id = await selectedId()
        // The line names a shape that is not there, until the copy gets its id.
        const line = PLAIN_LINE.replace('a b', `${id} b`).replace(/points="[^"]*"/, 'points="130,20 200,10 290,150"')
        await openDrawing(page, `${RECTS}${isNamed ? line : ''}`)
        const before = await savedShapes(page)
        await copy(page)
        expect(await selectedId(), 'the id of the copy').toBe(id)
        expect(await page.locator(`#svgcontent #${id}`).evaluate(rect => ['x', 'y'].map(name => Number(rect.getAttribute(name)))), 'the place of the copy').toEqual(corner)
        await expectConnected(page, isNamed ? [`${id}-b`] : [], name)
        await expectOneStep(page, before, 0, name)
        await expectOwnStep(page, name)
      })
    }
  }

  /** Presses with Alt on a shape, which puts a copy in its place, and pulls that copy as far as this. */
  const altPull = async (page: Page, [dx, dy]: Place) => {
    await clickOn(page, A)
    // The panel for the selection has moved the drawing.
    const [x, y] = await onScreen(page, A)
    await page.mouse.move(x, y)
    await page.keyboard.down('Alt')
    await page.mouse.down()
    if (dx || dy) await page.mouse.move(x + dx, y + dy, { steps: 4 })
    await page.mouse.up()
    await page.keyboard.up('Alt')
  }
  for (const [name, way] of [['A click with Alt', [0, 0]], ['A pull with Alt', [80, 100]]] as const) {
    test(`: ${name} makes a copy that Undo and Redo repeat exactly, with a line in the file that names the copy`, async ({ page }) => {
      await altPull(page, way)
      const id = await page.evaluate(() => window.svgEditor.svgCanvas.getSelectedElements()[0]!.id)
      await openDrawing(page, `${RECTS}${STALE.replace('a b', `${id} b`)}`)
      const files = [await savedShapes(page)]
      await altPull(page, way)
      await expect(page.locator(`#svgcontent #${id}`), 'the copy has that id').toHaveCount(1)
      await expectConnected(page, [`${id}-b`], name)
      const steps = await undoSize(page)
      const after = await savedShapes(page)
      for (let i = steps; i > 0; i--) {
        await undo(page)
        files.push(await savedShapes(page))
      }
      expect(files.pop(), 'all steps undone').toEqual(files[0])
      await redo(page, steps)
      expect(await savedShapes(page), 'all steps redone').toEqual(after)
      expect(errors).toEqual([])
    })
  }

  test(': a line in a file is as it was, without a step, when its shape is aligned to the page and stands there already', async ({ page }) => {
    await openDrawing(page, `<rect id="a" x="0" y="40" width="60" height="40" fill="#ccffcc"/>${RECTS.slice(RECTS.indexOf('<rect id="b"'))}${STALE}`)
    const before = await savedShapes(page)
    await clickOn(page, [30, 60])
    await page.evaluate(() => { window.svgEditor.markSaved() })
    await page.locator('#tool_position').click()
    await page.locator('#tool_posleft').click()
    expect(await savedShapes(page)).toEqual(before)
    expect(await undoSize(page), 'undo steps').toBe(0)
    expect(await page.evaluate(() => window.svgEditor.showSaveWarning), 'counts as changed').toBe(false)
    await expectOwnStep(page, 'that')
    expect(errors).toEqual([])
  })

  test(': a line in a file is as it was after Undo when another shape is aligned to its shape', async ({ page }) => {
    await openDrawing(page, `${RECTS}<rect id="d" x="120" y="300" width="60" height="40" fill="#ccccff"/>${STALE}`)
    const before = await savedShapes(page)
    await clickOn(page, A)
    await page.keyboard.down('Shift')
    await clickOn(page, [150, 320])
    await page.keyboard.up('Shift')
    expect(await page.evaluate(() => window.svgEditor.svgCanvas.getSelectedElements().map(element => element?.id).sort())).toEqual(['a', 'd'])
    const line = await written(page)
    await page.locator('#tool_align_left').click()
    expect(await page.locator('#d').getAttribute('x')).toBe('40')
    expect(await written(page), 'the shape of the line has not moved').toEqual(line)
    await expectOneStep(page, before, 0, 'Align')
    await expectOwnStep(page, 'Align')
  })

  /** Real moves of a shape, by everything that moves one. */
  const MOVES: Record<string, (page: Page) => Promise<unknown>> = {
    'an arrow key': page => page.keyboard.press('ArrowDown'),
    'a number typed for its place': page => typeInto(page, 'selected_x', '75'),
    'three digits typed for its place': page => typeInto(page, 'selected_y', '125'),
    'Align to the page': async (page) => {
      await page.locator('#tool_position').click()
      await page.locator('#tool_posleft').click()
    },
    'a pull': page => pull(page, [A, [120, 130]])
  }
  for (const [name, move] of Object.entries(MOVES)) {
    for (const kind of ['a rectangle', 'a path']) {
      test(`: a line in a file goes along with ${name}, for ${kind}, in one step`, async ({ page }) => {
        await openDrawing(page, `${kind === 'a path' ? PATH : SHAPE_A}${SHAPE_B}${kind === 'a path' ? PATH_LINE : STALE}`)
        const before = await savedShapes(page)
        await clickOn(page, A)
        expect(await savedShapes(page), 'a click').toEqual(before)
        await move(page)
        await expectConnected(page, [kind === 'a path' ? 'p-b' : 'a-b'], name)
        await expectOneStep(page, before, 0, name)
        await expectOwnStep(page, name)
      })
    }
  }

  const WAITS = 'points="130,20 200,10 290,150"'
  /** A text that the text tool begins at the first shape's place, whose id a line in the file waits for. */
  async function openWaiting (page: Page) {
    const id = await beginText(page)
    await waitForStep(page, 1)
    await openDrawing(page, `${SHAPE_B}${PLAIN_LINE.replace('a b', `${id} b`).replace(/points="[^"]*"/, WAITS)}`)
    return { id, before: await savedShapes(page) }
  }
  async function beginText (page: Page) {
    await page.locator('#tool_text').click()
    await clickOn(page, [60, 80])
    await expect(page.locator('#text')).toBeFocused()
    return page.evaluate(() => window.svgEditor.svgCanvas.getSelectedElements()[0]!.id)
  }
  const endText = (page: Page) => page.evaluate(() => { window.svgEditor.leftPanel.clickSelect() })

  for (const isWaiting of [true, false]) {
    test(`: a new text with the id that a line in the file waits for is one step${isWaiting ? '' : ', also when its letters come at once'}`, async ({ page }) => {
      const { id, before } = await openWaiting(page)
      expect(await beginText(page), 'the id of the text').toBe(id)
      if (isWaiting) await waitForStep(page, 1)
      await page.keyboard.type('Hello')
      await waitForStep(page, 1)
      await expect(page.locator(`#${id}`)).toHaveText('Hello')
      // The first letters can come before the text has its step, or after it.
      await expect.poll(() => page.evaluate(() => window.svgEditor.svgCanvas.undoMgr.getNextUndoCommandText()),
        { message: 'HUNG: the new text never got its own step', timeout: 120_000 }).toBe('Create text')
      await endText(page)
      await expectConnected(page, [`${id}-b`], 'typed')
      await expectOneStep(page, before, 0, 'the text')
      await expectConnected(page, [`${id}-b`], 'after redo')
    })
  }

  test(': a new text with the id that a line in the file waits for leaves nothing when it is left empty', async ({ page }) => {
    const { id, before } = await openWaiting(page)
    expect(await beginText(page), 'the id of the text').toBe(id)
    await waitForStep(page, 1)
    await endText(page)
    expect(await savedShapes(page)).toEqual(before)
    expect(await undoSize(page), 'undo steps').toBe(0)
    await expectOwnStep(page, 'that')
  })

  test(': a shape in a file whose id begins like that of a line can be grouped, and a line cannot', async ({ page }) => {
    await openDrawing(page, `${RECTS}<rect id="conn_x" x="440" y="300" width="60" height="40"/>${PLAIN_LINE}`)
    const before = await savedShapes(page)
    await page.evaluate(() => {
      window.svgEditor.svgCanvas.selectOnly(['c', 'conn_x', 'conn_1'].map(id => document.getElementById(id)!), true)
    })
    await page.locator('#tool_group_elements').click()
    expect(await page.evaluate(() => [...document.querySelectorAll('#svgcontent g.layer > g > *')].map(({ id }) => id)), 'in the group').toEqual(['c', 'conn_x'])
    await expectOneStep(page, before, 0, 'Group')
  })

  /** From now on the second end of the first line cannot be moved, and the first one can. */
  const breakLine = (page: Page) => page.evaluate(() => {
    const line = document.querySelector<SVGPolylineElement>('#conn_1')!
    const { points } = line
    Object.defineProperty(line, 'points', {
      value: {
        get numberOfItems () { return points.numberOfItems },
        getItem: (index: number) => points.getItem(index),
        replaceItem (point: SVGPoint, index: number) {
          if (index === 2) throw new Error('a point of the test')
          return points.replaceItem(point, index)
        }
      }
    })
  })
  for (const [kind, line] of [
    ['', PLAIN_LINE], [' with a transform', PLAIN_LINE.replace('/>', ' transform="translate(15 25)"/>')]
  ] as const) {
    for (const [name, edit] of Object.entries(EDITS_OF_A)) {
      test(`: a line${kind} that fails half way is as it was before, by ${name}`, async ({ page }) => {
        await openDrawing(page, `${RECTS}${line}${TO_C.replace('conn_1', 'conn_2')}`)
        await breakLine(page)
        const [text] = await written(page)
        await expectStepInSpite(page, name, () => edit(page))
        expect((await written(page))[0], 'the line').toEqual(text)
        await undo(page)
        await expectOwnStep(page, name)
      })
    }
  }

  test(': its line that could not be added to a step is left alone by the step of another shape', async ({ page }) => {
    await connect(page, A, B)
    await page.locator('#tool_select').click()
    const [steps, said, text] = [await undoSize(page), await listen(page), await written(page)]
    await page.evaluate(() => {
      const { svgCanvas } = window.svgEditor
      svgCanvas.selectOnly([document.getElementById('a')!], true)
      const batches = svgCanvas.history.BatchCommand.prototype
      const own = Object.getOwnPropertyDescriptor(batches, 'addSubCommand')!
      const add = own.value as (command: { elem: Element }) => void
      // The line is drawn, and then its change does not get into the step.
      Object.defineProperty(batches, 'addSubCommand', {
        ...own,
        value (command: { elem: Element }) {
          if (command.elem.id.startsWith('conn_')) throw new Error('a step of the test')
          add.call(this, command)
        }
      })
      try { svgCanvas.changeSelectedAttribute('width', 150) } finally { Object.defineProperty(batches, 'addSubCommand', own) }
    })
    expect(await undoSize(page), 'undo steps').toBe(steps + 1)
    expect(await said.jsonValue()).toEqual(['a step of the test'])
    expect(await written(page), 'the line is drawn').not.toEqual(text)
    await expectOwnStep(page, 'the error')
    expect(errors).toEqual([])
  })

  // The editor writes three points, so such a line comes from elsewhere.
  for (const points of ['100,78', '100,78 300,201']) {
    test(`: a line in a file with the points ${points} stays as it is, and its shape can be moved`, async ({ page }) => {
      await openDrawing(page, `${RECTS}${PLAIN_LINE.replace(/points="[^"]*"/, `points="${points}"`)}`)
      const text = await written(page)
      for (const [steps, act] of [
        () => page.keyboard.press('ArrowDown'),
        () => pull(page, [A, [120, 130]])
      ].entries()) {
        const before = await savedShapes(page)
        await clickOn(page, A)
        await act()
        await expectOneStep(page, before, steps, `edit ${steps + 1}`)
        expect(await written(page), 'the line').toEqual(text)
      }
    })
  }

  for (const [name, lineIds, act] of [
    ['Group', ['conn_1', 'conn_2'], page => page.locator('#tool_group_elements').click()],
    ['a link', ['conn_1'], page => page.evaluate(() => { window.svgEditor.svgCanvas.makeHyperlink('https://example.com') })]
  ] as const satisfies [string, string[], (page: Page) => Promise<void>][]) {
    test(`: ${name} for nothing but lines changes nothing, and they stay selected`, async ({ page }) => {
      await openDrawing(page, `${RECTS}${PLAIN_LINE}${PLAIN_LINE.replace('conn_1', 'conn_2').replace('a b', 'b c').replace(/points="[^"]*"/, 'points="360,177 395,137 440,106"')}`)
      const before = await savedShapes(page)
      const selected = () => page.evaluate(() => window.svgEditor.svgCanvas.getSelectedElements().map(element => element?.id).sort())
      await page.evaluate((ids) => {
        window.svgEditor.svgCanvas.selectOnly(ids.map(id => document.getElementById(id)!), true)
      }, [...lineIds])
      const told = await countChanged(page)
      await act(page)
      expect(await savedShapes(page), 'the drawing').toEqual(before)
      expect(await undoSize(page), 'undo steps').toBe(0)
      expect(await selected(), 'selected').toEqual(lineIds)
      expect(await told.evaluate(({ changed }) => changed), 'changed').toBe(0)
      await expectOwnStep(page, name)
    })
  }

  for (const [name, reopen] of [
    ['the drawing was saved and opened', saveAndOpen],
    ['Apply in the source editor', async (page: Page) => {
      await page.locator('#tool_source').click()
      await expect(page.locator('#svg_source_textarea')).toBeVisible()
      await page.locator('#tool_source_save').click()
      await expect(page.locator('#svg_source_textarea')).toBeHidden()
    }]
  ] as const) {
    test(`: a new line does not take the place of the first one after ${name}`, async ({ page }) => {
      await connect(page, A, B)
      await reopen(page)
      await page.locator('#tool_select').click()
      await clickOn(page, NOWHERE)
      const [before, steps] = [await savedShapes(page), await undoSize(page)]
      await expectConnected(page, ['a-b'], 'opened')
      await chooseTool(page)
      await clickOn(page, B)
      await page.keyboard.press('Escape')
      expect(await savedShapes(page), 'begun and dropped').toEqual(before)
      expect(await undoSize(page), 'begun and dropped: undo steps').toBe(steps)
      await connect(page, B, C)
      await expectConnected(page, ['a-b', 'b-c'], 'the second line')
      const ids = (await savedShapes(page)).map(({ id }) => id)
      expect(new Set(ids).size, `each has an id of its own: ${ids.join(', ')}`).toBe(ids.length)
      await expectOneStep(page, before, steps, 'the second line')
      await undo(page)
      await expectConnected(page, ['a-b'], 'undo')
      await redo(page)
      await expectConnected(page, ['a-b', 'b-c'], 'redo')
    })
  }

  const POINT_EDITS: Record<string, (page: Page, grip: Place) => Promise<void>> = {
    'moved by the mouse': async (page, [x, y]) => {
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + 60, y + 60, { steps: 5 })
      await page.mouse.up()
    },
    'moved by its field': async (page, grip) => {
      await page.mouse.click(...grip)
      await typeInto(page, 'path_node_x', '50')
    },
    deleted: async (page, grip) => {
      await page.mouse.click(...grip)
      await page.locator('#tool_node_delete').click()
    }
  }
  for (const [name, edit] of Object.entries(POINT_EDITS)) {
    test(`: its line goes along when a point of a path is ${name}, in one step`, async ({ page }) => {
      // Without the third point the path ends 60 px further to the left.
      await openDrawing(page, `<path id="p" d="M40,40 L100,40 L160,70 L100,100 L40,100 z" fill="#ccffcc"/>${RECTS.slice(RECTS.indexOf('<rect id="b"'))}${PATH_LINE}`)
      await clickOn(page, A)
      await page.keyboard.press('ArrowDown')
      await expectConnected(page, ['p-b'], 'at first')
      // Saving leaves the points, so this comes first.
      const before = await savedShapes(page)
      await page.evaluate(() => { window.svgEditor.svgCanvas.pathActions.toEditMode(document.getElementById('p')!) })
      const grip = (await page.locator('#pathpointgrip_2').boundingBox())!
      await edit(page, [grip.x + grip.width / 2, grip.y + grip.height / 2])
      await expectConnected(page, ['p-b'], name)
      await expectOneStep(page, before, 1, name)
      await expectConnected(page, ['p-b'], `${name}, after redo`)
      await undo(page)
      await expectConnected(page, ['p-b'], `${name}, after undo`)
    })
  }

  for (const isMovedFirst of [false, true]) {
    test(`: a turned path with a line ${isMovedFirst ? 'at its place' : 'that a file draws beside it'} is reoriented in one step, exact for both`, async ({ page }) => {
      await openDrawing(page, `${PATH.replace('/>', ' transform="rotate(30 70 70)"/>')}${RECTS.slice(RECTS.indexOf('<rect id="b"'))}${PATH_LINE}`)
      await clickOn(page, A)
      if (isMovedFirst) await page.keyboard.press('ArrowDown')
      const [before, steps] = [await savedShapes(page), await undoSize(page)]
      expect(before[0]!.text, 'the path').toContain('transform="rotate(30')
      await page.locator('#tool_reorient').click()
      expect((await savedShapes(page))[0]!.text, 'the path').not.toContain('transform')
      await expectConnected(page, ['p-b'], 'reoriented')
      await expectOneStep(page, before, steps, 'reoriented')
      await expectConnected(page, ['p-b'], 'after redo')
      await undo(page)
      await expectOwnStep(page, 'that')
    })
  }

  test(': its line stays when the last point but one of a path is deleted, and Undo brings the whole path back', async ({ page }) => {
    await openDrawing(page, `<path id="p" d="M40,40 L100,80" stroke="#000000" stroke-width="5" fill="none"/>${RECTS.slice(RECTS.indexOf('<rect id="b"'))}${PATH_LINE}`)
    await clickOn(page, A)
    await page.keyboard.press('ArrowDown')
    const before = await savedShapes(page)
    const text = await written(page)
    await page.evaluate(() => { window.svgEditor.svgCanvas.pathActions.toEditMode(document.getElementById('p')!) })
    const grip = (await page.locator('#pathpointgrip_1').boundingBox())!
    await POINT_EDITS.deleted!(page, [grip.x + grip.width / 2, grip.y + grip.height / 2])
    expect(errors).toEqual([])
    expect((await savedShapes(page)).map(({ id }) => id), 'the path is gone').toEqual(['b', 'c', 'conn_1'])
    expect(await written(page), 'the line').toEqual(text)
    await expectOneStep(page, before, 1, 'deleted')
    await undo(page)
    await clickOn(page, NOWHERE)
    // The arrow key has moved it by 10.
    await pull(page, [[70, 70], [90, 120]])
    await expectOneStep(page, before, 1, 'dragged after that')
    expect(await written(page), 'the line goes along').not.toEqual(text)
  })

  test(': a path in a file that names two shapes as a line does stays where it is, and the shapes can be moved', async ({ page }) => {
    await openDrawing(page, `${RECTS}<path id="conn_1" d="M100,78 L300,201" fill="none" stroke="#000000" se:connector="a b"/>`)
    const before = await savedShapes(page)
    await clickOn(page, A)
    await page.keyboard.press('ArrowDown')
    expect((await savedShapes(page)).at(-1), 'the path').toEqual(before.at(-1))
    await expectOneStep(page, before, 0, 'the shape')
  })

  test(': its line goes along with a single change that a script records, in one step', async ({ page }) => {
    await connect(page, A, B)
    const [before, steps] = [await savedShapes(page), await undoSize(page)]
    await page.evaluate(() => {
      const { svgCanvas } = window.svgEditor
      const shape = document.getElementById('a')!
      const width = shape.getAttribute('width')
      shape.setAttribute('width', '150')
      svgCanvas.addCommandToHistory(new svgCanvas.history.ChangeElementCommand(shape, { width }))
    })
    await expectConnected(page, ['a-b'], 'wider')
    await expectOneStep(page, before, steps, 'wider')
  })

  test(': its line stays as it is when its layer is hidden and shown, and when a shape goes to the front', async ({ page }) => {
    await connect(page, A, B)
    await saveAndOpen(page)
    await page.locator('#tool_select').click()
    const text = await written(page)
    for (const isShown of [false, true]) {
      await page.evaluate((isShown) => { window.svgEditor.svgCanvas.setLayerVisibility('Layer 1', isShown) }, isShown)
      expect(await written(page), `shown: ${isShown}`).toEqual(text)
    }
    await clickOn(page, A)
    await page.locator('#tool_move_top').click()
    expect(await written(page), 'to the front').toEqual(text)
    expect(await undoSize(page), 'undo steps').toBe(3)
    await undo(page, 3)
    expect(await written(page), 'undo').toEqual(text)
    expect(errors).toEqual([])
  })

  /** Types into the field for a text. */
  async function typeText (page: Page, ...keys: string[]) {
    await clickOn(page, [70, 72])
    await page.locator('#text').focus()
    await page.keyboard.press('End')
    for (const key of keys) await page.keyboard.press(key)
  }
  const TEXT = `<text id="t" x="60" y="80" font-size="24" text-anchor="start">Hi</text>${RECTS.slice(RECTS.indexOf('<rect id="b"'))}${STALE.replace('"a b"', '"t b"')}`

  test(': six letters typed into a text are one step with its line', async ({ page }) => {
    await openDrawing(page, TEXT)
    const opened = await savedShapes(page)
    await clickOn(page, B)
    await page.keyboard.press('ArrowDown')
    const before = await savedShapes(page)
    await typeText(page, 't', 'h', 'e', 'r', 'e', '!')
    await expect(page.locator('#t')).toHaveText('Hithere!')
    await expectConnected(page, ['t-b'], 'typed')
    await expectOneStep(page, before, 1, 'typed')
    await expectConnected(page, ['t-b'], 'after redo')
    await undo(page, 2)
    expect(await savedShapes(page), 'the step from before the typing').toEqual(opened)
  })

  test(': letters typed into a text and deleted again leave no step, and its line as it was', async ({ page }) => {
    await openDrawing(page, TEXT)
    const [before, text] = [await savedShapes(page), await written(page)]
    await typeText(page, 'o', 'p')
    await expectConnected(page, ['t-b'], 'typed')
    expect(await undoSize(page), 'typed: undo steps').toBe(1)
    await page.keyboard.press('Backspace')
    await page.keyboard.press('Backspace')
    expect(await written(page)).toEqual(text)
    expect(await savedShapes(page)).toEqual(before)
    expect(await undoSize(page), 'undo steps').toBe(0)
    await expectOwnStep(page, 'the typing')
  })

  test(': its line shows no grips when it is selected alone', async ({ page }) => {
    await selectLine(page)
    const grips = page.locator('#selectorParentGroup [id^="selectorGrip_"]')
    await expect(grips).not.toHaveCount(0)
    // Not checkVisibility: Chromium calls a grip in a hidden group visible.
    const shown = () => grips.evaluateAll(all => all.filter(grip => grip.getBoundingClientRect().width > 0).length)
    expect(await shown(), 'one click').toBe(0)
    await clickOn(page, MIDDLE)
    expect(await shown(), 'two clicks').toBe(0)
    await page.evaluate(() => {
      const { svgCanvas } = window.svgEditor
      svgCanvas.selectOnly([document.querySelector('#svgcontent [id^="conn_"]')!], true)
    })
    expect(await shown(), 'selected by a script').toBe(0)
    const [before, steps] = [await savedShapes(page), await undoSize(page)]
    // The corner where a grip would be, with no shape under it.
    const { x, y, width } = (await page.locator('#selectedBox0').boundingBox())!
    await page.mouse.move(x + width, y)
    await page.mouse.down()
    await page.mouse.move(x + width + 40, y - 30, { steps: 5 })
    await page.mouse.up()
    expect(errors).toEqual([])
    expect(await savedShapes(page)).toEqual(before)
    expect(await undoSize(page), 'undo steps').toBe(steps)
    await clickOn(page, NOWHERE)
    await clickOn(page, C)
    expect(await shown(), 'a shape has them').toBeGreaterThan(0)
  })

  for (const isReopened of [false, true]) {
    test(`: a copy of its line has grips, Clone and To path${isReopened ? ', in a file that was saved and opened too' : ''}, and the line itself has none`, async ({ page }) => {
      await openDrawing(page, `${RECTS}${PLAIN_LINE}`)
      await page.keyboard.press('ControlOrMeta+a')
      await page.locator('#tool_clone_multi').click()
      if (isReopened) await saveAndOpen(page)
      const ids = await page.evaluate(() => [...document.querySelectorAll('#svgcontent polyline')].map(({ id }) => id))
      expect(ids).toEqual(['conn_1', expect.stringMatching(/^(?!conn_)/)])
      /** What is there for the line that a click at this place selects. */
      const offered = async (place: Place) => {
        await clickOn(page, NOWHERE)
        await clickOn(page, place)
        return {
          selected: await page.evaluate(() => window.svgEditor.svgCanvas.getSelectedElements().map(element => element?.id)),
          hidden: await hiddenButtons(page),
          hasGrips: await page.locator('#selectorGrip_resize_se').evaluate(grip => grip.getBoundingClientRect().width > 0)
        }
      }
      expect(await offered(MIDDLE), 'the line').toEqual({ selected: ['conn_1'], hidden: ['tool_clone', 'tool_topath'], hasGrips: false })
      // A clone lies 20 px further to the right and further down.
      const place: Place = [220, 160]
      expect(await offered(place), 'the copy').toEqual({ selected: [ids[1]], hidden: [], hasGrips: true })
      for (const [button, tag] of [['tool_clone', 'polyline'], ['tool_topath', 'path']] as const) {
        await clickOn(page, NOWHERE)
        await clickOn(page, place)
        const [before, steps] = [await savedShapes(page), await undoSize(page)]
        await page.locator(`#${button}`).click()
        const isNew = (shape: typeof before[number]) => !before.some(({ text }) => text === shape.text)
        expect((await savedShapes(page)).filter(isNew).map(shape => shape.tag), button).toEqual([tag])
        await expectOneStep(page, before, steps, button)
      }
    })
  }

  test(': its line belongs to a shape that gets another id, and Undo takes both back', async ({ page }) => {
    await connect(page, A, B)
    await page.locator('#tool_select').click()
    await clickOn(page, NOWHERE)
    await clickOn(page, A)
    const [before, steps] = [await savedShapes(page), await undoSize(page)]
    const id = page.locator('#elem_id').locator('input')
    await id.fill('start')
    await id.press('Enter')
    await expect(page.locator('#start')).toHaveCount(1)
    expect((await savedShapes(page)).find(({ tag }) => tag === 'polyline')?.text, 'the line').toMatch(/:connector="start b"/)
    await expectConnected(page, ['start-b'], 'another id')
    await expectOneStep(page, before, steps, 'another id')
    const drag = async (to: Place) => {
      await clickOn(page, NOWHERE)
      await clickOn(page, A)
      const [before, steps] = [await savedShapes(page), await undoSize(page)]
      await pull(page, [A, to])
      await expectConnected(page, ['start-b'], 'dragged')
      await expectOneStep(page, before, steps, 'dragged')
      await undo(page)
    }
    await drag([120, 130])
    await saveAndOpen(page)
    await drag([90, 200])
  })

  const fillId = async (page: Page, id: string) => {
    const field = page.locator('#elem_id').locator('input')
    await field.fill(id)
    await field.press('Enter')
  }
  /** Selects what a click at this place finds, and gives it an id with the field. */
  const nameAt = async (page: Page, place: Place, id: string) => {
    await clickOn(page, NOWHERE)
    await clickOn(page, place)
    await fillId(page, id)
  }
  /** Drags both shapes of a line, one after the other: it goes along with each, one exact step each time. */
  const expectToGoAlong = async (page: Page, pair: string, label: string) => {
    for (const [name, place] of [['first', A], ['second', B]] as const) {
      await clickOn(page, NOWHERE)
      await clickOn(page, place)
      const [before, steps] = [await savedShapes(page), await undoSize(page)]
      await pull(page, [place, [place[0] + 30, place[1] + 70]])
      await expectConnected(page, [pair], `${label}: the ${name} shape is dragged`)
      await expectOneStep(page, before, steps, `${label}: the ${name} shape is dragged`)
      await undo(page)
    }
  }
  const marks = (page: Page) => page.evaluate(() => [...document.querySelectorAll('#svgcontent polyline')]
    .map(line => line.getAttribute('se:connector')))
  // Their ids are the words of an id that the rows give, so a cut at the wrong space would find one of them.
  const PARTS = '<rect id="my" x="500" y="300" width="20" height="20"/><rect id="shape" x="540" y="300" width="20" height="20"/>'

  for (const [name, names, pair] of [
    ['the first shape', [[A, 'my shape']], 'my shape-b'],
    ['the second shape', [[B, 'the last one']], 'a-the last one'],
    ['both shapes', [[A, 'my shape'], [B, 'b 2']], 'my shape-b 2']
  ] as const satisfies [string, [Place, string][], string][]) {
    test(`: its line belongs to ${name} when an id with a space is typed`, async ({ page }) => {
      await openDrawing(page, `${RECTS}${PLAIN_LINE}${PARTS}`)
      for (const [place, id] of names) {
        const [before, steps] = [await savedShapes(page), await undoSize(page)]
        await nameAt(page, place, id)
        await expect(page.locator('#elem_id').locator('input'), 'the field shows what was typed').toHaveValue(id)
        await expect(page.locator(`#svgcontent [id="${id}"]`)).toHaveCount(1)
        await expectOneStep(page, before, steps, id)
      }
      expect(await marks(page)).toEqual([pair.replace('-', ' ')])
      await expectToGoAlong(page, pair, 'named')
      await saveAndOpen(page)
      await expectToGoAlong(page, pair, 'opened again')
    })
  }

  test(': a line in a file goes along with a shape whose id has a space, and the file stays as it is written', async ({ page }) => {
    await openDrawing(page, `${RECTS.replace('"a"', '"my shape"')}${PLAIN_LINE.replace('a b', 'my shape b')}${PARTS}`)
    const before = await savedShapes(page)
    for (const place of [A, B, NOWHERE]) await clickOn(page, place)
    expect(await savedShapes(page), 'clicks').toEqual(before)
    expect(await undoSize(page), 'undo steps').toBe(0)
    await expectToGoAlong(page, 'my shape-b', 'opened')
    // Neither of the shapes that have a part of the names is one of its own.
    await clickOn(page, NOWHERE)
    await clickOn(page, [510, 310])
    const mark = await marks(page)
    const place = await page.locator('#conn_1').getAttribute('points')
    await page.keyboard.press('ArrowDown')
    await fillId(page, 'your')
    expect(await marks(page), 'another shape gets another id').toEqual(mark)
    expect(await page.locator('#conn_1').getAttribute('points'), 'another shape is moved').toBe(place)
    await nameAt(page, A, 'start')
    expect(await marks(page), 'an id without a space again').toEqual(['start b'])
    await expectToGoAlong(page, 'start-b', 'named')
  })

  for (const [name, ids] of [['first', ['my shape', 'b']], ['second', ['a', 'the last one']], ['first and the second', ['my shape', 'the last one']]] as const) {
    test(`draws a line to a shape in a file whose id has a space, as the ${name} one, and only one`, async ({ page }) => {
      await openDrawing(page, `${RECTS.replace('"a"', `"${ids[0]}"`).replace('"b"', `"${ids[1]}"`)}${PARTS}`)
      const before = await savedShapes(page)
      await chooseTool(page)
      await WAYS['two clicks']!(page, A, B)
      await waitForStep(page, 1)
      await expectConnected(page, [ids.join('-')], 'drawn')
      await expectOneStep(page, before, 0, 'drawn')
      const drawn = await savedShapes(page)
      for (const [from, to] of [[A, B], [B, A]] as const) {
        await chooseTool(page)
        await WAYS['two clicks']!(page, from, to)
        expect(await savedShapes(page), 'a second line').toEqual(drawn)
      }
      await page.locator('#tool_select').click()
      await expectToGoAlong(page, ids.join('-'), 'drawn')
    })
  }

  test(': a line in a file whose other shape is missing goes on naming a shape that gets another id', async ({ page }) => {
    await openDrawing(page, `${RECTS.replace('"a"', '"my shape"').replace('"b"', '"far"')}${PLAIN_LINE.replace('a b', 'my shape b')}`)
    const before = await savedShapes(page)
    await nameAt(page, A, 'first shape')
    expect(await marks(page)).toEqual(['first shape b'])
    await expectOneStep(page, before, 0, 'another id')
    // The shape that was missing comes back.
    await nameAt(page, B, 'b')
    expect(await marks(page)).toEqual(['first shape b'])
    await expectToGoAlong(page, 'first shape-b', 'complete')
  })

  test(': its line belongs to its shapes when they change their ids in one step', async ({ page }) => {
    await openDrawing(page, `${RECTS}${PLAIN_LINE}`)
    const before = await savedShapes(page)
    await page.evaluate(() => {
      const { svgCanvas } = window.svgEditor
      const { BatchCommand, ChangeElementCommand } = svgCanvas.history
      const step = new BatchCommand('Swap ids')
      const [a, b] = [document.getElementById('a')!, document.getElementById('b')!]
      a.id = 'b'
      b.id = 'a'
      step.addSubCommand(new ChangeElementCommand(a, { id: 'a' }))
      step.addSubCommand(new ChangeElementCommand(b, { id: 'b' }))
      svgCanvas.undoMgr.addCommandToHistory(step)
    })
    expect(await marks(page)).toEqual(['b a'])
    await expectOneStep(page, before, 0, 'swapped')
    await expectToGoAlong(page, 'b-a', 'swapped')
  })

  test(': a copy of its line names the copies of its shapes, also of one whose id has a space', async ({ page }) => {
    await openDrawing(page, `${RECTS.replace('"a"', '"my shape"')}${PLAIN_LINE.replace('a b', 'my shape b')}${PARTS}`)
    const before = await savedShapes(page)
    const ids = await page.evaluate(() => {
      const { svgCanvas } = window.svgEditor
      const old = ['my shape', 'b', 'conn_1', 'my'].map(id => document.getElementById(id)!)
      svgCanvas.selectOnly(old)
      svgCanvas.copySelectedElements()
      svgCanvas.pasteElements('in_place')
      const pasted = [...document.querySelectorAll('#svgcontent rect')].slice(-3)
      return ['40', '300'].map(x => pasted.find(rect => rect.getAttribute('x') === x)!.id)
    })
    expect(await marks(page)).toEqual(['my shape b', ids.join(' ')])
    await expectOneStep(page, before, 0, 'the copies')
  })

  for (const [typed, id] of [['flow', 'conn_flow'], ['my flow', 'conn_my flow'], ['conn_7', 'conn_7']] as const) {
    test(`: its line still goes along when it gets the id "${typed}" itself, and the field shows the one it has`, async ({ page }) => {
      await openDrawing(page, `${RECTS}${PLAIN_LINE.replace('fill="none"', 'fill="none" stroke-dasharray="9,3"')}`)
      const before = await savedShapes(page)
      const lineId = () => page.evaluate(() => [...document.querySelectorAll('#svgcontent polyline')].map(({ id }) => id))
      await nameAt(page, MIDDLE, typed)
      expect(await lineId()).toEqual([id])
      await expect(page.locator('#elem_id').locator('input')).toHaveValue(id)
      expect(await page.evaluate(() => window.svgEditor.svgCanvas.getSelectedElements().map(element => element?.id)), 'selected').toEqual([id])
      expect(await hiddenButtons(page), 'it is still a line of the tool').toEqual(['tool_clone', 'tool_topath'])
      const steps = await undoSize(page)
      // The same again is no change.
      await fillId(page, typed)
      await expect(page.locator('#elem_id').locator('input'), 'typed again').toHaveValue(id)
      expect(await undoSize(page), 'typed again: undo steps').toBe(steps)
      await expectOneStep(page, before, 0, 'named')
      await undo(page)
      expect(await lineId(), 'undo').toEqual(['conn_1'])
      await redo(page)
      expect(await lineId(), 'redo').toEqual([id])
      await expectToGoAlong(page, 'a-b', 'named')
      await saveAndOpen(page)
      await expectToGoAlong(page, 'a-b', 'opened again')
    })
  }

  test(': its line gets an id of its own when another line has the one that is typed', async ({ page }) => {
    const second = PLAIN_LINE.replace('conn_1', 'conn_flow').replace('a b', 'a c').replace(/points="[^"]*"/, 'points="100,61.6216 270,70 440,78.3784"')
    await openDrawing(page, `${RECTS}${PLAIN_LINE}${second}`)
    const before = await savedShapes(page)
    await nameAt(page, MIDDLE, 'flow')
    expect((await savedShapes(page)).filter(({ tag }) => tag === 'polyline').map(({ id }) => id)).toEqual(['conn_flow_', 'conn_flow'])
    await expect(page.locator('#elem_id').locator('input')).toHaveValue('conn_flow_')
    await expectOneStep(page, before, 0, 'named')
    await clickOn(page, NOWHERE)
    await clickOn(page, A)
    await pull(page, [A, [100, 130]])
    await expectConnected(page, ['a-b', 'a-c'], 'both go along')
    await undo(page, 2)
    expect(await savedShapes(page), 'all undone').toEqual(before)
    await redo(page, 2)
    await expectConnected(page, ['a-b', 'a-c'], 'all redone')
    expect(errors).toEqual([])
  })

  test(': its line keeps its arrow when it gets another id', async ({ page }) => {
    await openDrawing(page, `${RECTS}${PLAIN_LINE}`)
    await clickOn(page, MIDDLE)
    await page.locator('#end_marker_list_opts').click()
    await page.locator('#mkr_end_box').click()
    const arrow = () => page.evaluate(() => {
      const { svgCanvas } = window.svgEditor
      return svgCanvas.getRefElem(document.querySelector('#svgcontent polyline')!.getAttribute('marker-end'))?.getAttribute('se_type')
    })
    await expect.poll(arrow, { message: 'HUNG: the line has no arrow', timeout: 120_000 }).toBe('box')
    const [before, steps] = [await savedShapes(page), await undoSize(page)]
    await nameAt(page, MIDDLE, 'flow')
    expect(await arrow(), 'named').toBe('box')
    await expectOneStep(page, before, steps, 'named')
    expect(await arrow(), 'redone').toBe('box')
    const points = await page.locator('#svgcontent polyline').getAttribute('points')
    await clickOn(page, NOWHERE)
    await clickOn(page, A)
    await pull(page, [A, [100, 130]])
    expect(await page.locator('#svgcontent polyline').getAttribute('points'), 'it goes along').not.toBe(points)
    expect(await arrow(), 'dragged').toBe('box')
  })

  test(': a copy of its line is no such line, and gets the id that is typed', async ({ page }) => {
    await openDrawing(page, `${RECTS}${PLAIN_LINE}`)
    await page.keyboard.press('ControlOrMeta+a')
    await page.locator('#tool_clone_multi').click()
    await nameAt(page, [220, 160], 'flow')
    await expect(page.locator('#elem_id').locator('input')).toHaveValue('flow')
    expect(await page.evaluate(() => [...document.querySelectorAll('#svgcontent polyline')].map(({ id }) => id))).toEqual(['conn_1', 'flow'])
  })

  for (const [name, id, place] of [
    ['its line keeps the first shape', 'a', A], ['its line keeps the second shape', 'b', B],
    ['its line keeps a shape whose id has a space', 'my shape', A], ['its line keeps both shapes', 'conn_1', MIDDLE]
  ] as const) {
    test(`: ${name} when the id of ${id} is emptied, without a step, and the field shows it again`, async ({ page }) => {
      const pair = [id === 'my shape' ? id : 'a', 'b']
      await openDrawing(page, `${RECTS.replace('"a"', `"${pair[0]!}"`)}${PLAIN_LINE.replace('a b', pair.join(' '))}`)
      // A step that can be redone must stay so.
      await clickOn(page, C)
      await page.keyboard.press('ArrowDown')
      await undo(page)
      const before = await savedShapes(page)
      const redoSize = () => page.evaluate(() => window.svgEditor.svgCanvas.undoMgr.getRedoStackSize())
      for (const round of ['once', 'again']) {
        await nameAt(page, place, '')
        expect(await savedShapes(page), `${round}: the file`).toEqual(before)
        await expect(page.locator('#elem_id').locator('input'), `${round}: the field`).toHaveValue(id)
        expect([await undoSize(page), await redoSize()], `${round}: steps to undo and to redo`).toEqual([0, 1])
        expect(await page.evaluate(() => window.svgEditor.svgCanvas.getSelectedElements().map(element => element?.id)), `${round}: selected`).toEqual([id])
      }
      await expectToGoAlong(page, pair.join('-'), 'emptied')
      expect(errors).toEqual([])
    })
  }

  test('leaves the id of a shape without a line empty when it is emptied', async ({ page }) => {
    await openDrawing(page, `${RECTS}${PLAIN_LINE}`)
    const before = await savedShapes(page)
    await nameAt(page, C, '')
    await expect(page.locator('#elem_id').locator('input')).toHaveValue('')
    expect((await savedShapes(page)).map(({ id }) => id)).toEqual(['a', 'b', '', 'conn_1'])
    await expectOneStep(page, before, 0, 'emptied')
  })

  test(': a line in a file whose mark fits two pairs of shapes goes with the same pair every time', async ({ page }) => {
    await openDrawing(page, `${RECTS.replace('"a"', '"my shape"')}${PLAIN_LINE.replace('a b', 'my shape b')}${PARTS.replace('"shape"', '"shape b"')}`)
    const PLACES: Record<string, Place> = { 'my shape': A, b: B, my: [510, 310], 'shape b': [550, 310] }
    /** The shapes that take the line along when they are dragged. */
    const followed = async () => {
      const ids: string[] = []
      for (const [id, place] of Object.entries(PLACES)) {
        await clickOn(page, NOWHERE)
        await clickOn(page, place)
        const [before, points] = [await savedShapes(page), await page.locator('#conn_1').getAttribute('points')]
        await pull(page, [place, [place[0] + 20, place[1] + 40]])
        if (await page.locator('#conn_1').getAttribute('points') !== points) ids.push(id)
        await undo(page)
        expect(await savedShapes(page), `undo of a drag of ${id}`).toEqual(before)
      }
      return ids
    }
    expect(await followed(), 'opened').toEqual(['my', 'shape b'])
    expect(await followed(), 'again').toEqual(['my', 'shape b'])
    await saveAndOpen(page)
    expect(await marks(page)).toEqual(['my shape b'])
    expect(await followed(), 'saved and opened again').toEqual(['my', 'shape b'])
  })

  test('starts no line at a line, and ends none there', async ({ page }) => {
    await connect(page, A, B)
    const [before, steps] = [await savedShapes(page), await undoSize(page)]
    const isDrawing = () => page.evaluate(() => window.svgEditor.svgCanvas.getStarted())
    await chooseTool(page)
    await clickOn(page, MIDDLE)
    expect(await savedShapes(page), 'a click on a line').toEqual(before)
    expect(await isDrawing(), 'a click on a line').toBe(false)
    for (const way of Object.keys(WAYS)) {
      await chooseTool(page)
      await WAYS[way]!(page, C, MIDDLE)
      expect(await savedShapes(page), way).toEqual(before)
      expect(await isDrawing(), way).toBe(false)
      expect(await undoSize(page), `${way}: undo steps`).toBe(steps)
    }
    await connect(page, C, A)
    await expectConnected(page, ['a-b', 'c-a'], 'the next line')
    // A file that has such a line keeps it.
    await openDrawing(page, `${RECTS}${STALE}<polyline id="conn_2" points="440,80 320,60 200,10" fill="none" stroke="#000000" se:connector="c conn_1"/>`)
    const file = await savedShapes(page)
    for (const place of [A, [320, 60], [200, 11], NOWHERE] as const) await clickOn(page, place)
    expect(await savedShapes(page), 'the file').toEqual(file)
    expect(await undoSize(page), 'the file: undo steps').toBe(0)
    expect(errors).toEqual([])
  })

  test('draws a second line, and none for a pair that has one', async ({ page }) => {
    await connect(page, A, B)
    await connect(page, A, C)
    await expectConnected(page, ['a-b', 'a-c'], 'two lines')
    const before = await savedShapes(page)
    for (const [from, to] of [[A, B], [B, A]] as const) {
      for (const way of Object.keys(WAYS)) {
        await chooseTool(page)
        await WAYS[way]!(page, from, to)
        expect(await savedShapes(page), way).toEqual(before)
        expect(await undoSize(page), way).toBe(2)
      }
    }
    await connect(page, B, C)
    await expectConnected(page, ['a-b', 'a-c', 'b-c'], 'after that')
    await page.locator('#tool_select').click()
    await clickOn(page, A)
    await pull(page, [A, [120, 130]])
    await expectConnected(page, ['a-b', 'a-c', 'b-c'], 'both lines of the dragged shape')
    expect(errors).toEqual([])
  })

  const ENDS: Record<string, (page: Page) => Promise<void>> = {
    'a click on an empty place': page => clickOn(page, NOWHERE),
    'a click on the same shape': page => clickOn(page, A),
    'a tool that is picked with the mouse': page => page.locator('#tool_line').click(),
    'a tool that is picked with a key': page => page.keyboard.press('l'),
    'the select tool': page => page.locator('#tool_select').click(),
    Escape: page => page.keyboard.press('Escape'),
    'the right button': async page => { await page.mouse.click(...await onScreen(page, NOWHERE), { button: 'right' }) },
    'the right button on the selected shape': async page => { await page.mouse.click(...await onScreen(page, A), { button: 'right' }) },
    'a mouse that leaves the canvas': async (page) => {
      const { x, y } = (await page.locator('#workarea').boundingBox())!
      await page.mouse.move(x + 200, y - 20, { steps: 3 })
    }
  }
  for (const [name, end] of Object.entries(ENDS)) {
    test(`leaves nothing of a line that is ended by ${name}`, async ({ page }) => {
      const before = await savedShapes(page)
      if (name.includes('selected shape')) await clickOn(page, A)
      await chooseTool(page)
      await clickOn(page, A)
      await page.mouse.move(...await onScreen(page, [200, 200]), { steps: 3 })
      expect(await lines(page), 'the line is begun').toHaveLength(1)
      await end(page)
      expect(await savedShapes(page)).toEqual(before)
      expect(await lines(page), 'on the screen').toEqual([])
      expect(await undoSize(page), 'undo steps').toBe(0)
      // Nothing hangs on the mouse any more, and the tool works.
      await page.mouse.move(...await onScreen(page, [240, 240]), { steps: 3 })
      expect(await savedShapes(page), 'the mouse moves on').toEqual(before)
      if (name.startsWith('the right button')) await page.keyboard.press('Escape')
      await connect(page, A, B)
      await expectConnected(page, ['a-b'], 'the next line')
      expect(errors).toEqual([])
    })
  }

  for (const [name, ask] of Object.entries(ASKS)) {
    for (const way of [...Object.keys(WAYS), 'two clicks while a shape is selected']) {
      test(`: a line begun by ${way} is not in ${name}, and it goes on`, async ({ page }) => {
        // A line that is there already is in the file as ever.
        await connect(page, B, C)
        // The first click on a shape writes something else on it, which an export shows.
        await clickOn(page, C)
        const [text, saved] = [await ask(page), await savedShapes(page)]
        await page.evaluate(() => { window.svgEditor.svgCanvas.clearSelection() })
        if (way.includes('selected')) await clickOn(page, C)
        await chooseTool(page)
        await page.mouse.move(...await onScreen(page, A))
        await page.mouse.down()
        if (way !== 'one pull') await page.mouse.up()
        await page.mouse.move(...await onScreen(page, [200, 160]), { steps: 3 })
        const begun = await look(page)
        expect(begun.selected).toEqual(way.includes('selected') ? ['c'] : [])
        expect(await lines(page), 'the line is begun').toHaveLength(2)

        expect(await ask(page), 'the text').toBe(text)
        expect(await ask(page), 'the text once more').toBe(text)
        expect(await look(page), 'what is on the screen').toEqual(begun)

        await page.mouse.move(...await onScreen(page, B), { steps: 3 })
        if (way !== 'one pull') await page.mouse.down()
        await page.mouse.up()
        await waitForStep(page, 2)
        await expectConnected(page, ['a-b', 'b-c'], 'finished')
        expect(await ask(page), 'the text with the finished line').toMatch(/:connector="a b"/)
        await undo(page)
        expect(await savedShapes(page), 'Undo').toEqual(saved)
        await expectConnected(page, ['b-c'], 'Undo')
        await redo(page)
        await expectConnected(page, ['a-b', 'b-c'], 'Redo')
        expect(errors).toEqual([])
      })
    }
  }

  for (const name of ['getSvgString()', 'a save by a script']) {
    test(`: a line begun in an open group is not in ${name}, and it goes on there`, async ({ page }) => {
      await openDrawing(page, `<g id="g" transform="translate(30 20)">${RECTS}</g><rect id="d" x="40" y="300" width="60" height="40" opacity="0.8" fill="#ccccff"/>`)
      const before = await savedShapes(page)
      await enterGroup(page, 'a')
      const [a, b] = [await middleOf(page, 'a'), await middleOf(page, 'b')]
      await chooseTool(page)
      await clickOn(page, a)
      await page.mouse.move(...await onScreen(page, [200, 160]), { steps: 3 })
      const begun = await look(page)
      expect(begun.group).toBe('g')
      expect(await lines(page), 'the line is begun').toHaveLength(1)

      const text = await ASKS[name]!(page)
      expect(await look(page), 'what is on the screen').toEqual(begun)
      expect(text).not.toContain('<polyline')
      // Each shape is drawn where it is on the screen, and as strong as when no group is open.
      const boxes = await page.evaluate((text) => {
        const host = document.createElement('div')
        host.innerHTML = text
        document.body.append(host)
        const read = (root: Element) => ['a', 'b', 'c', 'd'].map((id) => {
          const shape = root.querySelector<SVGGraphicsElement>(`#${id}`)!
          const { x, y, width, height } = shape.getBBox()
          const matrix = root.querySelector<SVGGElement>('g.layer')!.getScreenCTM()!.inverse().multiply(shape.getScreenCTM()!)
          return [[x, y], [x + width, y + height]].flatMap(([x, y]) => {
            const point = new DOMPoint(x, y).matrixTransform(matrix)
            return [Math.round(point.x * 100) / 100, Math.round(point.y * 100) / 100]
          })
        })
        const result = { file: read(host.querySelector('svg')!), screen: read(document.getElementById('svgcontent')!), strong: ['a', 'd'].map(id => host.querySelector(`#${id}`)!.getAttribute('opacity')) }
        host.remove()
        return result
      }, text)
      expect(boxes.file, 'the places in the text').toEqual(boxes.screen)
      expect(boxes.strong, 'the opacity in the text').toEqual([null, '0.8'])

      await clickOn(page, b)
      await waitForStep(page, 1)
      await expectConnected(page, ['a-b'], 'finished')
      await undo(page)
      expect(await savedShapes(page), 'Undo').toEqual(before)
      await redo(page)
      await expectConnected(page, ['a-b'], 'Redo')
      expect(errors).toEqual([])
    })
  }

  test('leaves nothing of a pull that ends on an empty place or outside the canvas', async ({ page }) => {
    const before = await savedShapes(page)
    await chooseTool(page)
    await pull(page, [A, NOWHERE])
    expect(await savedShapes(page), 'an empty place').toEqual(before)
    expect(await lines(page), 'an empty place').toEqual([])
    const [x, y] = await onScreen(page, A)
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x, (await page.locator('#workarea').boundingBox())!.y - 20, { steps: 5 })
    await page.mouse.up()
    expect(await savedShapes(page), 'outside').toEqual(before)
    expect(await lines(page), 'outside').toEqual([])
    expect(await undoSize(page)).toBe(0)
    expect(errors).toEqual([])
  })

  test('takes no finished line away with a click on an empty place', async ({ page }) => {
    await connect(page, A, B)
    const before = await savedShapes(page)
    await chooseTool(page)
    await clickOn(page, NOWHERE)
    await clickOn(page, NOWHERE)
    expect(await savedShapes(page)).toEqual(before)
    expect(await undoSize(page)).toBe(1)
    expect(errors).toEqual([])
  })
})
