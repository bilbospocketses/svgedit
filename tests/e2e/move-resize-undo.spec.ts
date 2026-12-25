import { test, expect } from './fixtures.js'
import { visitAndApproveStorage } from './helpers.js'
import {
  distance, drag, expectDrawn, flip, load, mirror, outlines, redo, select, shift, undo, visualCenter
} from './outlines.js'
import type { Outline } from './outlines.js'
import type { Page } from '@playwright/test'

const PAINT = 'fill="#ff0000" stroke="#000000" stroke-width="6"'
const PIXEL = 'data:image/svg+xml;utf8,' + encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="6"><path d="M0,0H10L0,6z" fill="red"/></svg>'
)

/** Shapes whose own box has its center at 250,170, which the rotations below turn about. */
const SHAPES: Record<string, string> = {
  rect: `<rect id="t" x="200" y="150" width="100" height="40" ${PAINT}/>`,
  path: `<path id="t" d="M200,150 L300,150 L200,190 Z" ${PAINT}/>`,
  image: `<image id="t" x="200" y="150" width="100" height="40" preserveAspectRatio="none" href="${PIXEL}"/>`
}

/** A flipped group around a tilted shape. Its two shapes are `t` and `other`. */
const GROUP = `<rect id="t" x="200" y="150" width="100" height="40" ${PAINT} transform="rotate(20 250 170)"/>
  <circle id="other" cx="330" cy="170" r="15" ${PAINT}/>`

const transformOf = (page: Page, id = 't') => page.locator(`#${id}`).getAttribute('transform')

/** Where the element was moved to: the same drawing, shifted by as much as its first point. */
const movedAlong = (start: Outline[], now: Outline[]): Outline[] => {
  const [from, to] = [start[0]!.points[0]!, now[0]!.points[0]!]
  return shift(start, to[0] - from[0], to[1] - from[1])
}

/** Drags the south-east resize grip of the selected element. */
async function resize (page: Page) {
  const box = (await page.locator('#selectorGrip_resize_se').boundingBox())!
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 20, y + 12, { steps: 3 })
  await page.mouse.move(x + 40, y + 25, { steps: 3 })
  await page.mouse.up()
}

test.describe('Moving, resizing and undo', () => {
  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
    await page.evaluate(() => { window.svgEditor.setConfig({ gridSnapping: false }) })
  })

  for (const [name, transform] of Object.entries({
    'matrix rotate': 'matrix(-1 0 0 1 541 0) rotate(20 250 170)',
    'rotate matrix': 'rotate(-30 291 170) matrix(-1 0 0 1 541 0)',
    'translate rotate': 'translate(40 30) rotate(20 250 170)',
    'rotate translate': 'rotate(20 290 200) translate(40 30)',
    'scale rotate': 'scale(0.8 1.2) rotate(20 250 170)',
    'matrix rotate matrix': 'matrix(-1 0 0 1 541 0) rotate(20 250 170) matrix(1 0 0.2 1 -34 0)'
  })) {
    test(`a move keeps the look of a shape with ${name}, and undo its transform list`, async ({ page }) => {
      for (const [shapeName, markup] of Object.entries(SHAPES)) {
        const reload = async () => {
          await load(page, markup.replace('id="t"', `id="t" transform="${transform}"`))
          await select(page)
        }
        await reload()
        const start = await outlines(page)
        const zoom = await page.evaluate(() => window.svgEditor.svgCanvas.getZoom())
        const moves = {
          'arrow keys': {
            steps: 5,
            move: async () => { for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight') },
            expected: () => shift(start, 5 / zoom, 0)
          },
          align: {
            steps: 1,
            move: () => page.evaluate(() => { window.svgEditor.svgCanvas.alignSelectedElements('left', 'page') }),
            expected: (now: Outline[]) => movedAlong(start, now)
          },
          drag: {
            steps: 1,
            move: () => drag(page),
            expected: () => shift(start, 50 / zoom, 20 / zoom)
          }
        }
        for (const [how, { steps, move, expected }] of Object.entries(moves)) {
          const say = (label: string) => `${shapeName}, ${name}, ${how}: ${label}`
          await reload()
          await move()
          const now = await outlines(page)
          expect(distance(now, start), say('it moved')).toBeGreaterThan(4)
          await expectDrawn(page, expected(now), say('it only moved'))
          await undo(page, steps)
          expect(await transformOf(page), say('undo')).toBe(transform)
          await expectDrawn(page, start, say('undo'))
          await redo(page, steps)
          await expectDrawn(page, now, say('redo'))
        }
      }
    })
  }

  test('a rotation behind a matrix keeps turning about the center of the shape', async ({ page }) => {
    await load(page, SHAPES.rect!.replace('id="t"', 'id="t" transform="matrix(-1 0 0 1 541 0) rotate(20 250 170)"'))
    await select(page)
    for (let i = 0; i < 8; i++) await page.keyboard.press('ArrowDown')
    const { moved, turned } = await page.locator('#t').evaluate((element) => {
      const shape = element as unknown as SVGGraphicsElement
      const list = shape.transform.baseVal
      const rotation = [...Array(list.numberOfItems).keys()].map(i => list.getItem(i))
        .find(({ type }) => type === SVGTransform.SVG_TRANSFORM_ROTATE)!
      const { x, y, width, height } = shape.getBBox()
      const center = new DOMPoint(x + width / 2, y + height / 2)
      const image = center.matrixTransform(rotation.matrix)
      return { moved: center.y - 170, turned: Math.hypot(image.x - center.x, image.y - center.y) }
    })
    expect(moved).toBeGreaterThan(4)
    expect(turned).toBeLessThan(0.01)
  })

  for (const [name, prepare] of Object.entries({
    'after a flip': async (page: Page) => {
      await load(page, `<g id="g">${GROUP}</g>`)
      await select(page, ['g'])
      await flip(page, 'h')
    },
    'in a drawing opened with it mirrored': async (page: Page) => {
      await load(page, `<g id="g" transform="matrix(-1 0 0 1 540 0)">${GROUP}</g>`)
      await select(page, ['g'])
    }
  })) {
    test(`a tilted shape from an ungrouped mirrored group keeps its tilt, ${name}`, async ({ page }) => {
      const moves = {
        'arrow keys': async () => { for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight') },
        align: () => page.evaluate(() => { window.svgEditor.svgCanvas.alignSelectedElements('left', 'page') }),
        drag: () => drag(page),
        resize: () => resize(page)
      }
      for (const [how, change] of Object.entries(moves)) {
        await prepare(page)
        const grouped = await outlines(page)
        await page.locator('#tool_ungroup').click()
        await expectDrawn(page, grouped, `${how}: ungroup`)
        await select(page)
        const list = await transformOf(page)
        await change()
        const now = await outlines(page)
        expect(distance(now, grouped), `${how}: it changed`).toBeGreaterThan(4)
        if (how !== 'resize') await expectDrawn(page, movedAlong(grouped, now), `${how}: it only moved`)
        await undo(page, how === 'arrow keys' ? 6 : 1)
        expect(await transformOf(page), `${how}: undo`).toBe(list)
        await expectDrawn(page, grouped, `${how}: undo`)
        await redo(page, how === 'arrow keys' ? 6 : 1)
        await expectDrawn(page, now, `${how}: redo`)
      }
    })
  }

  for (const [name, markup] of Object.entries({
    text: '<text id="t" x="200" y="190" font-size="48" fill="#ff0000">Flip</text>',
    image: SHAPES.image!,
    group: `<g id="t">${GROUP.replaceAll(' id="', ' class="')}</g>`,
    'clipped shape': `<defs><clipPath id="c"><path d="M200,150 L300,160 L210,190z"/></clipPath></defs>
      ${SHAPES.path!.replace('id="t"', 'id="t" clip-path="url(#c)"')}`
  })) {
    test(`undoing the resize of a flipped ${name} keeps the flip`, async ({ page }) => {
      await load(page, markup)
      await select(page)
      const start = await outlines(page)
      const center = await visualCenter(page)
      await flip(page, 'h')
      const flipped = mirror(start, 'h', center)
      await expectDrawn(page, flipped, 'flip')
      await resize(page)
      const resized = await outlines(page)
      expect(distance(resized, flipped), 'it was resized').toBeGreaterThan(10)

      await undo(page)
      await expectDrawn(page, flipped, 'first undo')
      await undo(page)
      await expectDrawn(page, start, 'second undo')
      await redo(page)
      await expectDrawn(page, flipped, 'first redo')
      await redo(page)
      await expectDrawn(page, resized, 'second redo')
    })
  }

  test('undoing the resize of a dragged shape keeps the drag', async ({ page }) => {
    await load(page, SHAPES.rect!)
    await select(page)
    const start = await outlines(page)
    await drag(page)
    const dragged = await outlines(page)
    await select(page)
    await resize(page)
    expect(distance(await outlines(page), dragged), 'it was resized').toBeGreaterThan(10)
    await undo(page)
    await expectDrawn(page, dragged, 'first undo')
    await undo(page)
    await expectDrawn(page, start, 'second undo')
  })

  test('undoing a drag of several shapes gives each its own transform back', async ({ page }) => {
    const transforms: Record<string, string | null> = {
      t: 'matrix(-1 0 0 1 541 0) rotate(20 250 170)',
      plain: null,
      moved: 'translate(10 20)',
      tilted: 'rotate(30 450 270)',
      both: 'translate(10 20) rotate(30 450 370)'
    }
    const place: Record<string, [number, number]> = { plain: [100, 250], moved: [250, 250], tilted: [400, 250], both: [400, 350] }
    await load(page, SHAPES.rect!.replace('id="t"', `id="t" transform="${transforms.t}"`) +
      Object.entries(place).map(([id, [x, y]]) => `<rect id="${id}" x="${x}" y="${y}" width="100" height="40" ${PAINT}
        ${transforms[id] ? `transform="${transforms[id]}"` : ''}/>`).join(''))
    const ids = Object.keys(transforms)
    const start = await Promise.all(ids.map(id => outlines(page, id)))
    await select(page, ids)
    await drag(page)
    const zoom = await page.evaluate(() => window.svgEditor.svgCanvas.getZoom())
    for (const [i, id] of ids.entries()) {
      await expectDrawn(page, shift(start[i]!, 50 / zoom, 20 / zoom), `drag ${id}`, id)
    }
    await undo(page)
    for (const [i, id] of ids.entries()) {
      expect(await transformOf(page, id), `undo ${id}`).toBe(transforms[id])
      await expectDrawn(page, start[i]!, `undo ${id}`, id)
    }
    await redo(page)
    for (const [i, id] of ids.entries()) {
      await expectDrawn(page, shift(start[i]!, 50 / zoom, 20 / zoom), `redo ${id}`, id)
    }
  })

  for (const [name, before] of Object.entries({
    // Let go on the very pixel it was pressed on, so nothing counts as moved.
    'a click that wobbled': async (page: Page, x: number, y: number) => {
      await page.mouse.move(x + 2, y + 1)
      await page.mouse.move(x, y)
      await page.mouse.up()
    },
    // The canvas never hears of that release, so the shapes follow the mouse until the next press.
    'a drag released outside the canvas': async (page: Page, x: number, y: number) => {
      await page.mouse.move(x + 30, y + 10, { steps: 3 })
      const tools = (await page.locator('#tools_left').boundingBox())!
      await page.mouse.move(tools.x + tools.width / 2, tools.y + tools.height / 2)
      await page.mouse.up()
      await page.mouse.move(x + 40, y + 30, { steps: 3 })
    }
  })) {
    test(`undoing a drag of two shapes brings both back after ${name}`, async ({ page }) => {
      await load(page, `${SHAPES.rect}<rect id="other" x="200" y="250" width="100" height="40" ${PAINT}/>`)
      const ids = ['t', 'other']
      const drawn = () => Promise.all(ids.map(id => outlines(page, id)))
      const middle = async () => {
        const box = (await page.locator('#t').boundingBox())!
        return [Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2)] as const
      }
      await select(page, ids)
      const pressed = await middle()
      await page.mouse.move(...pressed)
      await page.mouse.down()
      await before(page, ...pressed)

      const start = await drawn()
      const [x, y] = await middle()
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + 25, y + 10, { steps: 3 })
      await page.mouse.move(x + 50, y + 20, { steps: 3 })
      await page.mouse.up()
      const zoom = await page.evaluate(() => window.svgEditor.svgCanvas.getZoom())
      for (const [i, id] of ids.entries()) {
        await expectDrawn(page, shift(start[i]!, 50 / zoom, 20 / zoom), `drag ${id}`, id)
      }
      await undo(page)
      for (const [i, id] of ids.entries()) await expectDrawn(page, start[i]!, `undo ${id}`, id)
    })
  }

  test('selecting shapes with a rubber band changes nothing that undo could take back', async ({ page }) => {
    const transforms = { t: 'rotate(20 250 170)', other: 'translate(10 20)' }
    await load(page, SHAPES.rect!.replace('id="t"', `id="t" transform="${transforms.t}"`) +
      `<rect id="other" x="200" y="250" width="100" height="40" ${PAINT} transform="${transforms.other}"/>`)
    const undoSize = () => page.evaluate(() => window.svgEditor.svgCanvas.undoMgr.getUndoStackSize())
    const before = await undoSize()
    const corners = await page.evaluate(() => {
      const matrix = (document.querySelector('#svgcontent g.layer') as SVGGElement).getScreenCTM()!
      return [[150, 80], [380, 350]].map(([x, y]) => {
        const corner = new DOMPoint(x, y).matrixTransform(matrix)
        return [corner.x, corner.y] as const
      })
    })
    await page.mouse.move(...corners[0]!)
    await page.mouse.down()
    await page.mouse.move(...corners[1]!, { steps: 5 })
    await page.mouse.up()
    expect(await page.evaluate(() => window.svgEditor.svgCanvas.getSelectedElements().map(elem => elem?.id).sort()))
      .toEqual(['other', 't'])
    expect(await undoSize()).toBe(before)
    for (const [id, transform] of Object.entries(transforms)) expect(await transformOf(page, id)).toBe(transform)
  })
})
