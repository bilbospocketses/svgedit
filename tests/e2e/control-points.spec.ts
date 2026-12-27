import { test, expect } from './fixtures.js'
import { setSvgSource, visitAndApproveStorage } from './helpers.js'
import { redo, undo } from './outlines.js'
import type { Point } from './outlines.js'
import type { Page } from '@playwright/test'

const TWO_PATHS = `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg">
  <g class="layer"><title>Layer 1</title>
    <path id="a" d="M100,100 L200,100 L150,180 Z" fill="#ff0000"/>
    <path id="b" d="M300,100 L400,100 L350,180 Z" fill="#00ff00"/>
  </g>
</svg>`

/** Opens a path for point editing, as a click on a selected path does. */
const editPoints = (page: Page, id: string) => page.evaluate((id) => {
  window.svgEditor.svgCanvas.pathActions.toEditMode(document.getElementById(id)!)
}, id)

const stopEditing = (page: Page) => page.locator('#tool_select').click()

/** The middles of the point grips on show, in drawing coordinates, sorted. */
const gripPoints = (page: Page) => page.evaluate(() => {
  const toDrawing = (document.querySelector('#svgcontent g.layer') as SVGGElement).getScreenCTM()!.inverse()
  return [...document.querySelectorAll('#pathpointgrip_container [id^="pathpointgrip_"]')]
    .filter(grip => grip.getAttribute('display') !== 'none')
    .map((grip) => {
      const { x, y, width, height } = grip.getBoundingClientRect()
      const middle = new DOMPoint(x + width / 2, y + height / 2).matrixTransform(toDrawing)
      return `${Math.round(middle.x)},${Math.round(middle.y)}`
    }).sort()
})

/** Presses the mouse on a point of the drawing and lets go `dx`, `dy` further on in it. */
async function dragPoint (page: Page, [x, y]: Point, dx = 0, dy = 0) {
  const [from, to] = await page.evaluate((points) => {
    const matrix = (document.querySelector('#svgcontent g.layer') as SVGGElement).getScreenCTM()!
    return points.map(([x, y]) => {
      const point = new DOMPoint(x, y).matrixTransform(matrix)
      return { x: point.x, y: point.y }
    })
  }, [[x, y], [x + dx, y + dy]])
  await page.mouse.move(from!.x, from!.y)
  await page.mouse.down()
  if (dx || dy) await page.mouse.move(to!.x, to!.y, { steps: 4 })
  await page.mouse.up()
}

/** The corners of a path made of straight lines, and whether it is closed, from its `d`. */
async function shapeOf (page: Page, id: string) {
  const d = (await page.locator(`#${id}`).getAttribute('d'))!
  const numbers = d.match(/-?[\d.]+/g)!.map(Number)
  const corners = Array.from({ length: numbers.length / 2 }, (_, i) =>
    `${Math.round(numbers[2 * i]!)},${Math.round(numbers[2 * i + 1]!)}`)
  return { corners: [...new Set(corners)].sort(), closed: /z\s*$/i.test(d) }
}

/** Adds a point in the middle of the first side of path `a`. */
async function addPoint (page: Page) {
  await editPoints(page, 'a')
  await dragPoint(page, [200, 100])
  await page.locator('#tool_node_clone').click()
  await stopEditing(page)
}

test.describe('Control points', () => {
  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
  })

  test('dragging arc path control points keeps path valid', async ({ page }) => {
    await setSvgSource(page, `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg">
      <g class="layer">
        <title>Layer 1</title>
        <path d="m187,194a114,62 0 1 0 219,2" id="svg_1" fill="#FF0000" stroke="#000000" stroke-width="5"/>
      </g>
    </svg>`)

    const d = await page.locator('#svg_1').getAttribute('d')
    expect(d).toBeTruthy()
    expect(d).not.toContain('NaN')
  })

  // The editor saves every path with relative commands, so this is any reopened drawing.
  test('a path written with relative commands gets a grip on each corner', async ({ page }) => {
    await setSvgSource(page, `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg">
      <g class="layer">
        <title>Layer 1</title>
        <path d="m100,100l100,0l0,60l-100,0z" id="svg_1" fill="#FF0000"/>
      </g>
    </svg>`)

    const { corners, grips } = await page.evaluate(() => {
      const path = document.getElementById('svg_1') as unknown as SVGPathElement
      window.svgEditor.svgCanvas.pathActions.toEditMode(path)
      const matrix = path.getScreenCTM()!
      const place = (x: number, y: number) => `${Math.round(x)},${Math.round(y)}`
      return {
        corners: [[100, 100], [200, 100], [200, 160], [100, 160]].map(([x, y]) => {
          const corner = new DOMPoint(x, y).matrixTransform(matrix)
          return place(corner.x, corner.y)
        }),
        grips: [...document.querySelectorAll('#pathpointgrip_container [id^="pathpointgrip_"]')]
          .filter(grip => grip.getAttribute('display') !== 'none')
          .map(grip => {
            const { x, y, width, height } = grip.getBoundingClientRect()
            return place(x + width / 2, y + height / 2)
          })
      }
    })
    expect([...new Set(grips)].sort()).toEqual([...corners].sort())
  })

  for (const [name, transform] of [['', ''], [', turned', ' transform="rotate(30 150 130)"']] as const) {
    for (const index of [0, 1]) {
      test(`deleting point ${index} of a path with two points${name} takes the path away, and one Undo brings all of it back`, async ({ page }) => {
        const errors: string[] = []
        page.on('pageerror', ({ message }) => { errors.push(message) })
        await setSvgSource(page, `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg"><g class="layer"><title>Layer 1</title>
          <path id="a" d="M100,100 L200,160" stroke="#000000" stroke-width="5" fill="none"${transform}/><rect id="b" x="300" y="100" width="60" height="40"/></g></svg>`)
        await page.waitForFunction(() => document.getElementById('b'))
        await page.evaluate(() => { window.svgEditor.svgCanvas.undoMgr.resetUndoStack() })
        const drawing = () => page.evaluate(() =>
          [...document.querySelectorAll('#svgcontent g.layer > :not(title)')].map(({ id, attributes }) =>
            [id, ...['d', 'transform'].map(name => attributes.getNamedItem(name)?.value)]))
        const whole = await drawing()
        const grips = await editPoints(page, 'a').then(() => gripPoints(page))
        expect(grips).toHaveLength(2)
        for (const round of ['the first time', 'after Undo']) {
          const { x, y, width, height } = (await page.locator(`#pathpointgrip_${index}`).boundingBox())!
          await page.mouse.click(x + width / 2, y + height / 2)
          await page.locator('#tool_node_delete').click()
          expect(errors, round).toEqual([])
          expect((await drawing()).map(([id]) => id), `${round}: what is left`).toEqual(['b'])
          expect(await gripPoints(page), `${round}: point grips`).toEqual([])
          expect(await page.evaluate(() => {
            const { svgCanvas } = window.svgEditor
            return [svgCanvas.getMode(), svgCanvas.getSelectedElements().length, svgCanvas.undoMgr.isChangeOpen(), svgCanvas.undoMgr.getUndoStackSize()]
          }), `${round}: mode, selected, open change, undo steps`).toEqual(['select', 0, false, 1])
          await undo(page)
          expect(await drawing(), `${round}: undo`).toEqual(whole)
          await redo(page)
          expect((await drawing()).map(([id]) => id), `${round}: redo`).toEqual(['b'])
          await undo(page)
          expect(await gripPoints(page), `${round}: point grips after undo`).toEqual([])
          await editPoints(page, 'a')
          expect(await gripPoints(page), `${round}: opened again`).toEqual(grips)
        }
        expect(errors).toEqual([])
      })
    }
  }

  test.describe('a path opened again after a change', () => {
    test.beforeEach(async ({ page }) => {
      await page.evaluate(() => { window.svgEditor.setConfig({ gridSnapping: false }) })
      await setSvgSource(page, TWO_PATHS)
      await page.waitForFunction(() => document.getElementById('b'))
    })

    const triangle = ['100,100', '150,180', '200,100']
    const withPoint = ['100,100', '150,100', '150,180', '200,100']

    test('undo between two edits of a path keeps it closed', async ({ page }) => {
      await addPoint(page)
      expect(await shapeOf(page, 'a')).toEqual({ corners: withPoint, closed: true })
      await editPoints(page, 'b')
      await stopEditing(page)
      await undo(page)
      expect(await shapeOf(page, 'a')).toEqual({ corners: triangle, closed: true })

      await editPoints(page, 'a')
      expect(await gripPoints(page)).toEqual(triangle)
      await dragPoint(page, [100, 100], -20, -30)
      await stopEditing(page)
      expect(await shapeOf(page, 'a')).toEqual({ corners: ['150,180', '200,100', '80,70'], closed: true })
      const saved = await page.evaluate(() => window.svgEditor.svgCanvas.getSvgString())
      expect(/<path[^>]*\bid="a"[^>]*>/.exec(saved)![0]).toMatch(/\bd="[^"]*z"/i)
    })

    test('redo between two edits of a path keeps every point', async ({ page }) => {
      await addPoint(page)
      await undo(page)
      await editPoints(page, 'b')
      await stopEditing(page)
      await redo(page)
      expect(await shapeOf(page, 'a')).toEqual({ corners: withPoint, closed: true })

      await editPoints(page, 'a')
      expect(await gripPoints(page)).toEqual(withPoint)
      await dragPoint(page, [100, 100], -20, -30)
      await stopEditing(page)
      expect(await shapeOf(page, 'a')).toEqual({ corners: ['150,100', '150,180', '200,100', '80,70'], closed: true })
    })

    for (const how of ['moved', 'resized']) {
      test(`a path ${how} after an undo gets its grips where it is now`, async ({ page }) => {
        await addPoint(page)
        await editPoints(page, 'b')
        await stopEditing(page)
        await undo(page)
        await page.evaluate(() => {
          window.svgEditor.svgCanvas.selectOnly([document.getElementById('a')!], true)
        })
        if (how === 'moved') {
          for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowDown')
        } else {
          const grip = (await page.locator('#selectorGrip_resize_se').boundingBox())!
          await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
          await page.mouse.down()
          await page.mouse.move(grip.x + 45, grip.y + 25, { steps: 4 })
          await page.mouse.up()
        }
        const corners = await page.locator('#a').evaluate((element) => {
          const path = element as unknown as SVGPathElement
          const matrix = (path.closest('g.layer') as SVGGElement).getScreenCTM()!.inverse().multiply(path.getScreenCTM()!)
          const numbers = path.getAttribute('d')!.match(/-?[\d.]+/g)!.map(Number)
          return [0, 1, 2].map((i) => {
            const corner = new DOMPoint(numbers[2 * i], numbers[2 * i + 1]).matrixTransform(matrix)
            return [corner.x, corner.y]
          })
        })
        expect(corners.map(corner => corner.map(Math.round).join()).sort()).not.toEqual(triangle)

        await editPoints(page, 'a')
        const grips = (await gripPoints(page)).map(grip => grip.split(',').map(Number))
        expect(grips).toHaveLength(3)
        for (const [x, y] of corners) {
          expect(Math.min(...grips.map(grip => Math.hypot(grip[0]! - x!, grip[1]! - y!)))).toBeLessThan(1)
        }
      })
    }

    test('a path that takes over the id of an edited one gets its own points', async ({ page }) => {
      await editPoints(page, 'a')
      await stopEditing(page)
      await page.evaluate(() => {
        const [a, b] = ['a', 'b'].map(id => document.getElementById(id)!)
        a!.id = 'c'
        b!.id = 'a'
      })
      await editPoints(page, 'a')
      expect(await gripPoints(page)).toEqual(['300,100', '350,180', '400,100'])
    })
  })
})
