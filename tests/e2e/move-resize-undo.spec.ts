import { test, expect } from './fixtures.js'
import { openEmbedHost } from './embed-helpers.js'
import { setSvgSource, visitAndApproveStorage } from './helpers.js'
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

/** The corners of the element's own box, in drawing coordinates. */
const corners = (page: Page) => page.locator('#t').evaluate((element) => {
  const shape = element as unknown as SVGGraphicsElement
  const matrix = (shape.closest('g.layer') as SVGGElement).getScreenCTM()!.inverse().multiply(shape.getScreenCTM()!)
  const { x, y, width, height } = shape.getBBox()
  return [[x, y], [x + width, y], [x + width, y + height], [x, y + height]].map(([x, y]) => {
    const corner = new DOMPoint(x, y).matrixTransform(matrix)
    return [corner.x, corner.y] as [number, number]
  })
})

/** Resizes by a corner and checks that the opposite one stays where it is. */
async function expectFixedCorner (page: Page, grip: Grip, label: string) {
  const start = await corners(page)
  await resize(page, grip)
  const moves = (await corners(page)).map(([x, y], i) => Math.hypot(x - start[i]![0], y - start[i]![1]))
  expect(Math.max(...moves), `${label}: it was resized`).toBeGreaterThan(20)
  expect(Math.min(...moves), `${label}: one corner stays`).toBeLessThan(1)
  // Corners 0 and 2, and 1 and 3, are opposite each other.
  expect(moves.indexOf(Math.min(...moves)) % 2, `${label}: the opposite one`).toBe(moves.indexOf(Math.max(...moves)) % 2)
}

type Grip = 'nw' | 'ne' | 'se' | 'sw'

/** Drags a resize grip of the selected element. */
async function resize (page: Page, grip: Grip = 'se') {
  const box = (await page.locator(`#selectorGrip_resize_${grip}`).boundingBox())!
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 20, y + 12, { steps: 3 })
  await page.mouse.move(x + 40, y + 25, { steps: 3 })
  await page.mouse.up()
}

const middleOf = async (page: Page, selector: string) => {
  const box = (await page.locator(selector).boundingBox())!
  return [Math.round(box.x + box.width / 2), Math.round(box.y + box.height / 2)] as const
}

/** Presses on `t`, moves it by 60, 40 px and lets go in the middle of something outside the canvas. */
async function dragOut (page: Page, target = '#tools_left', beforeRelease?: () => Promise<void>) {
  const [x, y] = await middleOf(page, '#t')
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 60, y + 40, { steps: 4 })
  await beforeRelease?.()
  await page.mouse.move(...await middleOf(page, target))
  await page.mouse.up()
}

/** Moves the mouse, no button down, over the canvas. */
async function crossCanvas (page: Page) {
  const [x, y] = await middleOf(page, '#workarea')
  await page.mouse.move(x - 80, y - 60)
  await page.mouse.move(x + 80, y + 60, { steps: 5 })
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
    'matrix rotate matrix': 'matrix(-1 0 0 1 541 0) rotate(20 250 170) matrix(1 0 0.2 1 -34 0)',
    'a rotation about a corner': 'rotate(20 200 150)',
    'a rotation about the origin': 'rotate(20)',
    'a rotation about a corner and a scale': 'rotate(20 200 150) scale(1.2 0.8)'
  })) {
    test(`a move keeps the look of a shape with ${name}, and undo its transform list`, async ({ page }) => {
      const text = '<text id="t" x="200" y="190" font-size="48" fill="#ff0000">Flip</text>'
      for (const [shapeName, markup] of Object.entries({ ...SHAPES, text })) {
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

  test('resizing a shape that turns about its corner leaves the opposite corner in place', async ({ page }) => {
    for (const [name, markup] of Object.entries(SHAPES)) {
      for (const grip of ['se', 'nw'] as const) {
        await load(page, markup.replace('id="t"', 'id="t" transform="rotate(20 200 150)"'))
        await select(page)
        const start = await outlines(page)
        await expectFixedCorner(page, grip, `${name}, ${grip}`)
        await undo(page)
        expect(await transformOf(page), `${name}, ${grip}: undo`).toBe('rotate(20 200 150)')
        await expectDrawn(page, start, `${name}, ${grip}: undo`)
      }
    }
  })

  for (const [name, { outer, angle }] of Object.entries({
    moved: { outer: 'translate(40 30)', angle: 20 },
    enlarged: { outer: 'scale(1.3)', angle: 20 },
    'turned and moved': { outer: 'translate(60 -40) rotate(15)', angle: 35 },
    'mirrored left to right': { outer: 'matrix(-1 0 0 1 541 0)', angle: -20 },
    'mirrored top to bottom': { outer: 'matrix(1 0 0 -1 0 400)', angle: -20 }
  })) {
    test(`a tilted group taken out of a group that was ${name} can be resized by its corners`, async ({ page }) => {
      const inner = '<rect x="200" y="150" width="100" height="40" fill="#ff0000"/>'
      for (const grip of ['se', 'nw'] as const) {
        await load(page, `<g id="g" transform="${outer}"><g id="t" transform="rotate(20 250 170)">${inner}</g>
          <circle id="other" cx="330" cy="170" r="15"/></g>`)
        await select(page, ['g'])
        const grouped = await outlines(page)
        await page.locator('#tool_ungroup').click()
        await expectDrawn(page, grouped, `${grip}: ungroup`)
        await select(page)
        await expectFixedCorner(page, grip, grip)
        expect(Number(await page.locator('#angle').evaluate(input => (input as HTMLInputElement).value)), 'the angle shown').toBe(angle)
        await undo(page)
        await expectDrawn(page, grouped, `${grip}: undo the resize`)
        await undo(page)
        expect(await transformOf(page), `${grip}: undo the ungroup`).toBe('rotate(20 250 170)')
        await expectDrawn(page, grouped, `${grip}: undo the ungroup`)
      }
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
    // That release ends the drag. The mouse then comes back, no button down, for the next one.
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

  test('Ctrl+A in mid-drag ends the drag, and the shapes it selects stay where they are', async ({ page }) => {
    const transforms: Record<string, string | null> = { t: null, plain: null, moved: 'translate(10 20)', tilted: 'rotate(30 250 370)' }
    await load(page, `${SHAPES.rect}
      <rect id="plain" x="400" y="150" width="60" height="40" ${PAINT}/>
      <rect id="moved" x="200" y="250" width="100" height="40" ${PAINT} transform="${transforms.moved}"/>
      <rect id="tilted" x="200" y="350" width="100" height="40" ${PAINT} transform="${transforms.tilted}"/>`)
    const ids = Object.keys(transforms)
    const drawn = () => Promise.all(ids.map(id => outlines(page, id)))
    const undoSize = () => page.evaluate(() => window.svgEditor.svgCanvas.undoMgr.getUndoStackSize())
    await select(page)
    const start = await drawn()
    const steps = await undoSize()

    const [x, y] = await middleOf(page, '#t')
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 25, y + 10, { steps: 3 })
    await page.keyboard.press('ControlOrMeta+a')
    await page.mouse.move(x + 50, y + 20, { steps: 3 })
    await page.mouse.up()
    const moved = await drawn()
    expect(await undoSize()).toBe(steps + 1)
    expect(await page.evaluate(() => window.svgEditor.svgCanvas.getSelectedElements().map(elem => elem?.id).sort()))
      .toEqual([...ids].sort())

    await undo(page)
    for (const [i, id] of ids.entries()) {
      await expectDrawn(page, start[i]!, `undo ${id}`, id)
      expect(await transformOf(page, id), `undo ${id}`).toBe(transforms[id])
    }
    await redo(page)
    const zoom = await page.evaluate(() => window.svgEditor.svgCanvas.getZoom())
    for (const [i, id] of ids.entries()) {
      const dropped = id === 't' ? shift(start[i]!, 25 / zoom, 10 / zoom) : start[i]!
      expect(distance(moved[i]!, dropped), `drag ${id}`).toBeLessThan(1)
      await expectDrawn(page, moved[i]!, `redo ${id}`, id)
    }
  })

  // By code only, as an embedding page can: a key ends the drag first.
  test('undo brings back shapes that code added to the selection in mid-drag', async ({ page }) => {
    const transforms: Record<string, string | null> = { t: null, plain: null, moved: 'translate(10 20)', tilted: 'rotate(30 250 370)' }
    await load(page, `${SHAPES.rect}
      <rect id="plain" x="400" y="150" width="60" height="40" ${PAINT}/>
      <rect id="moved" x="200" y="250" width="100" height="40" ${PAINT} transform="${transforms.moved}"/>
      <rect id="tilted" x="200" y="350" width="100" height="40" ${PAINT} transform="${transforms.tilted}"/>`)
    const ids = Object.keys(transforms)
    const drawn = () => Promise.all(ids.map(id => outlines(page, id)))
    const undoSize = () => page.evaluate(() => window.svgEditor.svgCanvas.undoMgr.getUndoStackSize())
    await select(page)
    const start = await drawn()
    const steps = await undoSize()

    const [x, y] = await middleOf(page, '#t')
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 25, y + 10, { steps: 3 })
    await page.evaluate((ids) => {
      window.svgEditor.svgCanvas.addToSelection(ids.map(id => document.getElementById(id)!))
    }, ids)
    await page.mouse.move(x + 50, y + 20, { steps: 3 })
    await page.mouse.up()
    const moved = await drawn()
    expect(await undoSize()).toBe(steps + 1)

    await undo(page)
    for (const [i, id] of ids.entries()) {
      await expectDrawn(page, start[i]!, `undo ${id}`, id)
      expect(await transformOf(page, id), `undo ${id}`).toBe(transforms[id])
    }
    await redo(page)
    const zoom = await page.evaluate(() => window.svgEditor.svgCanvas.getZoom())
    for (const [i, id] of ids.entries()) {
      expect(distance(moved[i]!, shift(start[i]!, 50 / zoom, 20 / zoom)), `drag ${id}`).toBeLessThan(1)
      await expectDrawn(page, moved[i]!, `redo ${id}`, id)
    }
  })

  test('a drag released outside the canvas ends there, with an undo step of its own', async ({ page }) => {
    await load(page, SHAPES.rect!)
    await select(page)
    const start = await outlines(page)
    await dragOut(page)
    const dropped = await outlines(page)
    expect(distance(dropped, start), 'it moved').toBeGreaterThan(20)
    await crossCanvas(page)
    await expectDrawn(page, dropped, 'the mouse back over the canvas')

    await drag(page)
    const zoom = await page.evaluate(() => window.svgEditor.svgCanvas.getZoom())
    const moved = shift(dropped, 50 / zoom, 20 / zoom)
    await expectDrawn(page, moved, 'second drag')
    await undo(page)
    await expectDrawn(page, dropped, 'first undo')
    await undo(page)
    await expectDrawn(page, start, 'second undo')
    await redo(page)
    await expectDrawn(page, dropped, 'first redo')
    await redo(page)
    await expectDrawn(page, moved, 'second redo')
  })

  test('a shape selected after a drag was released outside the canvas stays put', async ({ page }) => {
    await load(page, `${SHAPES.rect}<rect id="other" x="200" y="250" width="100" height="40" ${PAINT}/>`)
    await select(page)
    await dragOut(page)
    await page.keyboard.press('ControlOrMeta+a')
    expect(await page.evaluate(() => window.svgEditor.svgCanvas.getSelectedElements().map(elem => elem?.id).sort()))
      .toEqual(['other', 't'])
    const [t, other] = [await outlines(page), await outlines(page, 'other')]
    await crossCanvas(page)
    await expectDrawn(page, t, 't')
    await expectDrawn(page, other, 'other', 'other')
  })

  for (const [name, interrupt] of Object.entries({
    Escape: (page: Page) => page.keyboard.press('Escape'),
    'a touch that is taken away': (page: Page) => page.locator('#t').evaluate((target) => {
      const { x, y } = target.getBoundingClientRect()
      const touch = { target, clientX: x, clientY: y, screenX: x, screenY: y }
      target.dispatchEvent(Object.assign(
        new Event('touchcancel', { bubbles: true, cancelable: true }), { changedTouches: [touch] }
      ))
    })
  })) {
    test(`a drag is over after ${name} and a release outside the canvas`, async ({ page }) => {
      await load(page, SHAPES.rect!)
      await select(page)
      const start = await outlines(page)
      await dragOut(page, '#tools_left', () => interrupt(page))
      const dropped = await outlines(page)
      expect(distance(dropped, start), 'it moved').toBeGreaterThan(20)
      await crossCanvas(page)
      await expectDrawn(page, dropped, 'the mouse back over the canvas')
      await undo(page)
      await expectDrawn(page, start, 'undo')
    })
  }

  test('a drag released on a layer name does not pick that layer', async ({ page }) => {
    await page.locator('div#sidepanel_handle').first().click()
    await setSvgSource(page, `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg">
      <g class="layer"><title>Back</title></g><g class="layer"><title>Front</title>${SHAPES.rect}</g></svg>`)
    const back = page.locator('#layerlist td.layername', { hasText: 'Back' })
    await expect(back).toBeVisible()
    await back.evaluate((name) => { name.id = 'back' })
    await select(page)
    const start = await outlines(page)
    await dragOut(page, '#back')
    expect(distance(await outlines(page), start), 'it moved').toBeGreaterThan(20)
    expect(await page.evaluate(() => {
      const { svgCanvas } = window.svgEditor
      return [svgCanvas.getCurrentDrawing().getCurrentLayerName(), ...svgCanvas.getSelectedElements().map(elem => elem?.id)]
    })).toEqual(['Front', 't'])
    await undo(page)
    await expectDrawn(page, start, 'undo')

    await back.click()
    expect(await page.evaluate(() => window.svgEditor.svgCanvas.getCurrentDrawing().getCurrentLayerName())).toBe('Back')
  })

  test('a drag in an embedded editor ends when it is released on the page around it', async ({ page }) => {
    await openEmbedHost(page, { editorSrc: '/index.html?embed=1&chrome=full' })
    const editor = page.frameLocator('#svge')
    await editor.locator('body').evaluate((_body, rect) => {
      const { svgCanvas } = window.svgEditor
      window.svgEditor.setConfig({ gridSnapping: false })
      svgCanvas.setSvgString(`<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg"><g class="layer">
        <title>Layer 1</title>${rect}</g></svg>`)
      window.svgEditor.updateCanvas(true) // scrolls the drawing into view, for the mouse to reach it
      svgCanvas.selectOnly([document.getElementById('t')!], true)
    }, SHAPES.rect!)
    const undoSize = () => editor.locator('body').evaluate(() => window.svgEditor.svgCanvas.undoMgr.getUndoStackSize())
    const steps = await undoSize()
    const shape = editor.locator('#t')
    const place = async () => {
      const { x, y } = (await shape.boundingBox())!
      return [Math.round(x), Math.round(y)]
    }
    const [box, around] = [(await shape.boundingBox())!, (await page.locator('#log').boundingBox())!]
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
    const start = await place()
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 40, y + 30, { steps: 4 })
    await page.mouse.move(around.x + around.width / 2, around.y + around.height / 2)
    await page.mouse.up()
    expect(await undoSize()).toBe(steps + 1)
    const dropped = await place()
    expect(dropped).not.toEqual(start)
    await page.mouse.move(x - 60, y - 40)
    await page.mouse.move(x + 60, y + 90, { steps: 4 })
    expect(await place()).toEqual(dropped)
    await editor.locator('body').evaluate(() => { window.svgEditor.svgCanvas.undoMgr.undo() })
    expect(await place()).toEqual(start)
  })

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
