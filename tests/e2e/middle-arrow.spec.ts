import { test, expect } from './fixtures.js'
import { setSnapping, undoSize } from './box-helpers.js'
import { clickOn, onScreen, openDrawing, pull, savedShapes, type Place } from './draw-helpers.js'
import { drawnColor, visitAndApproveStorage, waitForExtensions } from './helpers.js'
import { keepPixels, pixelsOff, redo, undo } from './outlines.js'
import type { Page } from '@playwright/test'

// A plain line has no point in its middle, so browsers draw no arrow there. The marker panel makes a line with
// three points of it, as an undo step. Nothing else may put another line in its place: Undo would not find it.

const MARKER = '<defs><marker id="mkr_mid_l" se_type="rightarrow" markerUnits="strokeWidth" orient="auto" viewBox="0 0 100 100" markerWidth="5" markerHeight="5" refX="50" refY="50"><path id="head" d="M100,50 L0,90 L30,50 L0,10 Z" fill="#ff0000" stroke="#ff0000" stroke-width="10"/></marker></defs>'
const PLAIN = '<line id="l" x1="60" y1="100" x2="260" y2="200" stroke="#ff0000" stroke-width="6" stroke-dasharray="9,3" class="mine"/>'
const ARROWED = PLAIN.replace('/>', ' marker-mid="url(#mkr_mid_l)"/>')
const OTHER = '<rect id="other" x="300" y="300" width="60" height="40" fill="#ccffcc"/>'
const MIDDLE: Place = [160, 150]

const errors: string[] = []

const file = (page: Page) => page.evaluate(() => window.svgEditor.svgCanvas.getSvgString())

/** All lines of the drawing, plain or not. */
const lines = (page: Page) => page.evaluate(() =>
  [...document.querySelectorAll('#svgcontent g.layer > :is(line, polyline)')].map(({ id, localName }) => `${localName} ${id}`))

const type = async (page: Page, id: string, text: string) => {
  const field = page.locator(`#${id}`).locator('input')
  await field.fill(text)
  await field.press('Enter')
}

const EDITS: Record<string, (page: Page) => Promise<unknown>> = {
  'an arrow key': page => page.keyboard.press('ArrowDown'),
  'a color': page => page.evaluate(() => { window.svgEditor.svgCanvas.setColor('stroke', '#0000ff') }),
  'a width': page => page.evaluate(() => { window.svgEditor.svgCanvas.setStrokeWidth(12) }),
  'a number that is typed': page => type(page, 'line_x2', '300'),
  'another id': page => type(page, 'elem_id', 'mine'),
  'a flip': page => page.locator('#tool_flip_h').click(),
  'a drag': page => pull(page, [MIDDLE, [190, 190]])
}

test.describe('A line with an arrow in its middle', () => {
  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
    await waitForExtensions(page)
    await setSnapping(page, false)
    errors.length = 0
    page.on('pageerror', ({ message }) => { errors.push(message) })
  })

  for (const [name, edit] of Object.entries(EDITS)) {
    test(`stays the line that the file has after ${name}, Undo and Redo`, async ({ page }) => {
      await openDrawing(page, `${MARKER}${ARROWED}${OTHER}`)
      await clickOn(page, MIDDLE)
      const before = await file(page)
      await keepPixels(page, 'before')
      const line = (await page.locator('#l').elementHandle())!
      const own = () => line.evaluate(line => ({
        isThere: line.isConnected,
        tag: line.localName,
        dashes: line.getAttribute('stroke-dasharray'),
        class: line.getAttribute('class'),
        hasArrow: line.hasAttribute('marker-mid')
      }))
      const same = { isThere: true, tag: 'line', dashes: '9,3', class: 'mine', hasArrow: true }
      const id = name === 'another id' ? 'mine' : 'l'

      await edit(page)
      expect(await own(), 'edited').toEqual(same)
      expect(await lines(page), 'edited').toEqual([`line ${id}`])
      expect(await undoSize(page), 'undo steps').toBe(1)
      const after = await file(page)
      expect(after, 'it changes something').not.toBe(before)
      for (const round of ['once', 'again']) {
        await undo(page)
        expect(await file(page), `undone ${round}`).toBe(before)
        expect(await pixelsOff(page, 'before'), `undone ${round}: pixels that look different`).toBe(0)
        await redo(page)
        expect(await file(page), `redone ${round}`).toBe(after)
        expect(await own(), `redone ${round}`).toEqual(same)
      }
      expect(errors).toEqual([])
    })
  }

  test('stays the line that the file has when it is moved together with another shape', async ({ page }) => {
    await openDrawing(page, `${MARKER}${ARROWED}${OTHER}`)
    const before = await file(page)
    await page.evaluate(() => {
      window.svgEditor.svgCanvas.selectOnly(['l', 'other'].map(id => document.getElementById(id)!), true)
    })
    await page.keyboard.press('ArrowDown')
    expect(await lines(page)).toEqual(['line l'])
    const after = await file(page)
    await undo(page)
    expect(await file(page), 'undo').toBe(before)
    await redo(page)
    expect(await file(page), 'redo').toBe(after)
    expect(errors).toEqual([])
  })

  test('is cloned as it is, in one step', async ({ page }) => {
    await openDrawing(page, `${MARKER}${ARROWED}${OTHER}`)
    await clickOn(page, MIDDLE)
    const before = await file(page)
    await page.locator('#tool_clone').click()
    expect(await lines(page)).toEqual(['line l', expect.stringMatching(/^line svg_/)])
    expect(await undoSize(page), 'undo steps').toBe(1)
    const after = await file(page)
    await undo(page)
    expect(await file(page), 'undo').toBe(before)
    await redo(page)
    expect(await file(page), 'redo').toBe(after)
    expect(errors).toEqual([])
  })

  const [BEHIND, IN_FRONT] = [OTHER, OTHER.replace('"other"', '"front"').replace('x="300"', 'x="400"')]
  const LINES: Record<string, { line: string, isDragged?: boolean }> = {
    'a plain line': { line: PLAIN },
    'a line of a file that has one already': { line: `${MARKER}${ARROWED}` },
    'a dashed line that was dragged': { line: PLAIN, isDragged: true },
    'a line with a title': { line: PLAIN.replace('/>', '><title>My line</title><desc>Two <!-- and more --> words</desc></line>') },
    'a line with places in %': { line: PLAIN.replace('x1="60" y1="100" x2="260" y2="200"', 'x1="10%" y1="20%" x2="40%" y2="42.5%"') },
    'a line with places in mm': { line: PLAIN.replace('x1="60" y1="100" x2="260" y2="200"', 'x1="60" y1="100" x2="68.791667mm" y2="52.916667mm"') },
    'a turned line without a color of its own': { line: PLAIN.replace('stroke="#ff0000" ', 'style="stroke: #ff0000" transform="rotate(20 160 150)" ') }
  }
  for (const [name, { line, isDragged }] of Object.entries(LINES)) {
    test(`is one line with three points when the panel makes it from ${name}, in one step that Undo and Redo repeat exactly`, async ({ page }) => {
      await openDrawing(page, `${BEHIND}${line}${IN_FRONT}`)
      const shapes = () => page.evaluate(() =>
        [...document.querySelectorAll('#svgcontent g.layer > :not(title, defs)')].map(({ outerHTML }) => outerHTML))
      /** What it has, but for the places of its ends and the arrow, and where both ends are in the drawing. */
      const own = () => page.evaluate(() => {
        const line = document.querySelector<SVGGeometryElement>('#svgcontent #l')!
        const toDrawing = document.querySelector<SVGGElement>('#svgcontent g.layer')!.getScreenCTM()!.inverse().multiply(line.getScreenCTM()!)
        const ends = [0, line.getTotalLength()].map(length => line.getPointAtLength(length).matrixTransform(toDrawing))
        return {
          attributes: [...line.attributes].filter(({ name }) => !['x1', 'y1', 'x2', 'y2', 'points', 'marker-mid', 'fill'].includes(name))
            .map(({ name, value }) => `${name}=${value}`).sort(),
          inside: line.innerHTML,
          ends: ends.flatMap(({ x, y }) => [x, y])
        }
      })
      const order = () => page.evaluate(() => [...document.querySelectorAll('#svgcontent g.layer > :not(title, defs)')].map(({ id }) => id))
      const arrow = () => page.evaluate(() => {
        const { svgCanvas } = window.svgEditor
        return svgCanvas.getRefElem(document.getElementById('l')!.getAttribute('marker-mid'))?.getAttribute('se_type')
      })
      await clickOn(page, MIDDLE)
      if (isDragged) await pull(page, [MIDDLE, [180, 180]])
      const [before, was, steps] = [await shapes(), await own(), await undoSize(page)]
      expect(await lines(page)).toEqual(['line l'])
      await page.locator('#mid_marker_list_opts').click()
      await page.locator('#mkr_mid_rightarrow').click()
      await expect.poll(() => undoSize(page), { message: 'HUNG: the panel made no step', timeout: 120_000 }).toBeGreaterThan(steps)

      const expectMade = async (label: string) => {
        expect(await lines(page), label).toEqual(['polyline l'])
        const { ends, ...rest } = await own()
        expect(ends, `${label}: the places of its ends`).toEqual(was.ends.map(place => expect.closeTo(place, 1) as unknown))
        expect(rest, `${label}: all else that it has`).toEqual({ attributes: was.attributes, inside: was.inside })
        expect(await order(), `${label}: what lies behind it and in front`).toEqual(['other', 'l', 'front'])
        expect(await arrow(), `${label}: the arrow`).toBe('rightarrow')
      }
      await expectMade('made')
      expect(await page.locator('#l').evaluate(line => (line as unknown as SVGPolylineElement).points.numberOfItems), 'points').toBe(3)
      expect(await page.evaluate(() => window.svgEditor.svgCanvas.getSelectedElements().map(element => element?.localName)), 'selected').toEqual(['polyline'])
      expect(await undoSize(page), 'undo steps').toBe(steps + 1)
      const after = await shapes()
      for (const round of ['once', 'again']) {
        await undo(page)
        expect(await shapes(), `undone ${round}`).toEqual(before)
        await redo(page)
        expect(await shapes(), `redone ${round}`).toEqual(after)
        await expectMade(`redone ${round}`)
      }
      expect(errors).toEqual([])
    })
  }

  for (const [name, start, steps] of [
    ['a plain line', PLAIN, 0], ['a line of a file that has one', `${MARKER}${ARROWED}`, 1]
  ] as const) {
    test(`is not made when no arrow is chosen: ${name} stays that line`, async ({ page }) => {
      await openDrawing(page, `${BEHIND}${start}${IN_FRONT}`)
      const line = (await page.locator('#l').elementHandle())!
      await clickOn(page, MIDDLE)
      const before = await savedShapes(page)
      const chosen = await page.evaluateHandle(() => {
        const heard: string[] = []
        document.getElementById('mid_marker_list_opts')!.addEventListener('change', (event) => {
          heard.push((event as CustomEvent<{ value: string }>).detail.value)
        })
        return heard
      })
      await page.locator('#mid_marker_list_opts').click()
      await page.locator('#mkr_mid_nomarker').click()
      await expect.poll(() => chosen.jsonValue(), { message: 'HUNG: the panel told of no choice', timeout: 120_000 }).toEqual(['nomarker'])
      const expectPlain = async (label: string) => {
        expect(await lines(page), label).toEqual(['line l'])
        expect(await line.evaluate(line => line.isConnected), `${label}: the same line`).toBe(true)
        expect(await page.locator('#l').getAttribute('marker-mid'), `${label}: the arrow`).toBeNull()
      }
      await expectPlain('chosen')
      expect(await undoSize(page), 'undo steps').toBe(steps)
      const after = await savedShapes(page)
      if (steps) {
        await undo(page)
        expect(await savedShapes(page), 'undo').toEqual(before)
        await redo(page)
        await expectPlain('redone')
      }
      expect(await savedShapes(page), 'at the end').toEqual(after)
      expect(after.map(({ id }) => id).filter(Boolean), 'the order').toEqual(['other', 'l', 'front'])
      expect(errors).toEqual([])
    })
  }

  // A line paints no fill, whatever it has. With a point in its middle it would, as soon as that is moved.
  for (const [name, fill] of [['an attribute', 'fill="#0000ff"'], ['a part of its style', 'style="fill: #0000ff; stroke-linecap: round"']] as const) {
    test(`paints no area when its middle is moved, though the file gives the line a fill as ${name}`, async ({ page }) => {
      const inside = '<rect id="inside" x="150" y="90" width="20" height="20" fill="none"/>'
      await openDrawing(page, `${PLAIN.replace('/>', ` ${fill}/>`)}${inside}`)
      // Opening makes attributes of a style.
      expect(await page.locator('#l').evaluate(line => [line.getAttribute('fill'), line.getAttribute('style')?.includes('fill') ?? false])).toEqual(['#0000ff', false])
      await clickOn(page, MIDDLE)
      const before = await savedShapes(page)
      await page.locator('#mid_marker_list_opts').click()
      await page.locator('#mkr_mid_rightarrow').click()
      await expect.poll(() => undoSize(page), { message: 'HUNG: the panel made no step', timeout: 120_000 }).toBeGreaterThan(0)
      const made = await savedShapes(page)
      await undo(page)
      expect(await savedShapes(page), 'undo: the line with its own fill').toEqual(before)
      await redo(page)
      expect(await savedShapes(page), 'redo').toEqual(made)

      await clickOn(page, MIDDLE)
      await page.locator('#tool_topath').click()
      await page.evaluate(() => { window.svgEditor.svgCanvas.pathActions.toEditMode(document.getElementById('l')!) })
      const grip = (await page.locator('#pathpointgrip_1').boundingBox())!
      const [x, y] = [grip.x + grip.width / 2, grip.y + grip.height / 2]
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x, y - 100, { steps: 4 })
      await page.mouse.up()
      await page.locator('#tool_select').click()
      await clickOn(page, [560, 400])
      expect(await page.locator('#l').evaluate(path => (path as unknown as SVGPathElement).getBBox().y), 'the middle is moved').toBeCloseTo(50, 0)
      expect(await drawnColor(page, '#inside'), 'between the old place and the new one').toEqual([255, 255, 255])
      expect(errors).toEqual([])
    })
  }

  test('keeps the connector line that names it when the panel makes it, and that goes along', async ({ page }) => {
    await openDrawing(page, `<line id="l" x1="40" y1="40" x2="100" y2="80" stroke="#ff0000" stroke-width="6"/><rect id="b" x="300" y="200" width="60" height="40" fill="#ccffcc"/><polyline id="conn_1" points="100,78 200,140 300,201" fill="none" stroke="#000000" stroke-width="5" se:connector="l b"/>`)
    const connector = page.locator('#conn_1')
    const mark = () => connector.getAttribute('se:connector')
    const place = () => connector.getAttribute('points')
    await clickOn(page, [70, 60])
    const before = await savedShapes(page)
    await page.locator('#mid_marker_list_opts').click()
    await page.locator('#mkr_mid_rightarrow').click()
    await expect.poll(() => undoSize(page), { message: 'HUNG: the panel made no step', timeout: 120_000 }).toBeGreaterThan(0)
    expect(await lines(page)).toEqual(['polyline l', 'polyline conn_1'])
    expect(await undoSize(page), 'undo steps').toBe(1)
    const made = await savedShapes(page)
    const expectToGoAlong = async (label: string) => {
      await clickOn(page, [200, 380])
      await clickOn(page, [70, 60])
      const [still, was, steps] = [await savedShapes(page), await place(), await undoSize(page)]
      await pull(page, [[70, 60], [100, 130]])
      expect(await mark(), label).toBe('l b')
      expect(await place(), `${label}: it goes along`).not.toBe(was)
      expect(await undoSize(page), `${label}: undo steps`).toBe(steps + 1)
      await undo(page)
      expect(await savedShapes(page), `${label}: undo of the drag`).toEqual(still)
    }
    await expectToGoAlong('made')
    await undo(page)
    expect(await savedShapes(page), 'undo').toEqual(before)
    await redo(page)
    expect(await savedShapes(page), 'redo').toEqual(made)
    await expectToGoAlong('redone')
    await undo(page)
    await expectToGoAlong('the line of the file')
    expect(errors).toEqual([])
  })

  // It has three points already, so the arrow is drawn, and it belongs to its shapes.
  test('is the same line afterwards when it connects two shapes, and still goes along', async ({ page }) => {
    const SHAPES = '<rect id="a" x="40" y="40" width="60" height="40" fill="#ccffcc"/><rect id="b" x="300" y="200" width="60" height="40" fill="#ccffcc"/>'
    await openDrawing(page, `${MARKER}${SHAPES}<polyline id="conn_1" points="100,78.4615 200,140 300,201.538" fill="none" stroke="#ff0000" stroke-width="5" marker-mid="url(#mkr_mid_l)" se:connector="a b"/>`)
    const line = (await page.locator('#conn_1').elementHandle())!
    const place = () => page.locator('#conn_1').getAttribute('points')
    await clickOn(page, [200, 140])
    await page.evaluate(() => { window.svgEditor.svgCanvas.setColor('stroke', '#0000ff') })
    for (const press of [[70, 60], [330, 220]] as const) {
      await clickOn(page, [200, 380])
      await clickOn(page, press)
      const [before, was, steps] = [await file(page), await place(), await undoSize(page)]
      await page.mouse.move(...await onScreen(page, press))
      await pull(page, [press, [press[0] + 30, press[1] + 60]])
      expect(await place(), 'it goes along').not.toBe(was)
      expect(await undoSize(page), 'undo steps').toBe(steps + 1)
      const after = await file(page)
      await undo(page)
      expect(await file(page), 'undo').toBe(before)
      await redo(page)
      expect(await file(page), 'redo').toBe(after)
    }
    expect(await lines(page)).toEqual(['polyline conn_1'])
    expect(await line.evaluate(line => line.isConnected), 'the same line').toBe(true)
    expect(errors).toEqual([])
  })
})
