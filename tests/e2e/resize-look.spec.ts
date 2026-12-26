import { test, expect } from './fixtures.js'
import { visitAndApproveStorage } from './helpers.js'
import {
  distance, expectDrawn, flip, keepPixels, load, outlines, pixelsOff, pullGrip, redo, select, undo, visualCenter
} from './outlines.js'
import type { Outline, Point } from './outlines.js'

// Letting go of a resize grip writes the new size into the shape. What it draws must stay as it was
// under the mouse.

test.describe('Letting go of a resize grip', () => {
  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
    await page.evaluate(() => { window.svgEditor.setConfig({ gridSnapping: false }) })
  })

  // The points are evenly spaced along the path, so stretching it draws the same curve through others.
  const asCurve = (shape: Outline[]): Outline[] => shape.map(({ points }) => ({ ordered: false, points }))

  // How far the right side is pulled, in widths of the shape
  for (const [name, pull] of Object.entries({ 'made wider': 0.8, 'made narrower': -0.5, 'turned over': -2.2 })) {
    test(`keeps the curve of a tilted arc that was ${name}`, async ({ page }) => {
      for (const [arc, d] of Object.entries({
        tilted: 'M250,150 A60,20 30 0 1 350,190 Z',
        'on its side': 'M250,150 A60,20 90 0 1 270,230 Z',
        relative: 'm250,150 a60,20 30 0 1 100,40 z'
      })) {
        await load(page, `<path id="t" d="${d}" fill="#ff0000" transform="rotate(20 300 170)"/>`)
        await select(page)
        const start = await outlines(page)
        const width = await page.locator('#t').evaluate(path => (path as unknown as SVGPathElement).getBBox().width)
        await pullGrip(page, 'e', [pull * width, 0])
        const pulled = asCurve(await outlines(page))
        expect(distance(pulled, asCurve(start)), `${arc}: it was resized`).toBeGreaterThan(8)
        await page.mouse.up()
        expect(await page.locator('#t').getAttribute('d'), `${arc}: the path itself was changed`).not.toBe(d)
        expect(distance(asCurve(await outlines(page)), pulled), arc).toBeLessThan(1)
        await undo(page)
        await expectDrawn(page, start, `${arc}: undo`)
        await redo(page)
        expect(distance(asCurve(await outlines(page)), pulled), `${arc}: redo`).toBeLessThan(1)
      }
    })
  }

  const STOPS = '<stop offset="0" stop-color="#ff0000"/><stop offset="1" stop-color="#0000ff"/>'
  const DEFS = `<defs>
    <linearGradient id="plain" x1="0" y1="0.2" x2="1" y2="0.7">${STOPS}</linearGradient>
    <linearGradient id="turned" x2="1" y2="0.3" gradientTransform="matrix(0,1,-1,0,1,0)">${STOPS}</linearGradient>
    <radialGradient id="round" cx="0.25" cy="0.35" r="0.5" fx="0.2" fy="0.3" gradientTransform="rotate(45 0.5 0.5)">${STOPS}</radialGradient>
    <linearGradient id="borrowed" href="#plain"/>
    <linearGradient id="borrowed-turned" href="#turned" x1="0.2"/>
    <pattern id="tiles" width="0.5" height="0.5"><path d="M0,0H40L0,36z" fill="#ff0000"/></pattern>
    <pattern id="tiles-in-place" width="40" height="40" patternUnits="userSpaceOnUse"><path d="M0,0H36L0,32z" fill="#00aa00"/></pattern>
    <filter id="shadow" x="-50%" y="-50%" width="200%" height="200%"><feOffset dx="12" dy="6" result="o"/>
      <feMerge><feMergeNode in="o"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
  </defs>`
  const RECT = 'x="250" y="150" width="100" height="80"'
  /** These get a new size and a mirrored copy of the gradient. */
  const GRADIENTS: Record<string, string> = {
    'a gradient': `<rect id="t" ${RECT} fill="url(#plain)"/>`,
    'a gradient with a transform': `<rect id="t" ${RECT} fill="url(#turned)"/>`,
    'a round gradient with a transform': `<rect id="t" ${RECT} fill="url(#round)"/>`,
    'a gradient that points to another': `<rect id="t" ${RECT} fill="url(#borrowed)"/>`,
    'a gradient that points to one with a transform': `<rect id="t" ${RECT} fill="url(#borrowed-turned)"/>`
  }
  /** These keep the mirroring in a matrix behind their rotation, as they do after a flip. */
  const OTHERS: Record<string, string> = {
    'a pattern': `<path id="t" d="M250,150 H350 V230 H250 Z" fill="url(#tiles)"/>`,
    'a pattern in drawing units': `<rect id="t" ${RECT} fill="url(#tiles-in-place)"/>`,
    'a shadow': `<rect id="t" ${RECT} fill="#ff0000" filter="url(#shadow)"/>`,
    'letters with a pattern': '<text id="t" x="250" y="220" textLength="110" font-family="serif" font-size="100" fill="url(#tiles-in-place)">Fly</text>'
  }
  const LOOKS = { ...GRADIENTS, ...OTHERS }

  for (const [name, markup] of Object.entries(LOOKS)) {
    test(`keeps the picture of a shape with ${name} that was turned over`, async ({ page }) => {
      // Another shape with the same paint shows whether the paint itself was changed.
      const neighbor = markup.replace('id="t"', 'id="other" transform="translate(0 -140)"')
      const list = () => page.locator('#t').getAttribute('transform')
      for (const transform of ['rotate(20 300 190)', 'rotate(-35 250 150)', 'scale(1.1 0.9)']) {
        for (const [grip, back, pull] of [
          ['e', 'w', [-2.2, 0]], ['se', 'ne', [0, -2.2]], ['nw', 'se', [2.2, 2.4]]
        ] as Array<['e' | 'se' | 'nw', 'w' | 'ne' | 'se', Point]>) {
          const say = (label: string) => `${name}, ${transform}, ${grip}: ${label}`
          await load(page, DEFS + markup.replace('id="t"', `id="t" transform="${transform}"`) + neighbor)
          await select(page)
          await keepPixels(page, 'start')
          const size = await page.locator('#t').evaluate((shape): Point => {
            const { width, height } = (shape as unknown as SVGGraphicsElement).getBBox()
            return [width, height]
          })
          const distances = pull.map((times, i) => times * size[i]!) as Point
          await pullGrip(page, grip, distances)
          await keepPixels(page, 'pulled')
          expect(await pixelsOff(page, 'start'), say('it was turned over')).toBeGreaterThan(400)
          await page.mouse.up()
          expect(await pixelsOff(page, 'pulled'), say('letting go')).toBeLessThan(60)

          await undo(page)
          expect(await list(), say('undo')).toBe(transform)
          expect(await pixelsOff(page, 'start'), say('undo')).toBeLessThan(60)
          // Reading the source drops unused paints from the drawing.
          await page.evaluate(() => { window.svgEditor.svgCanvas.getSvgString() })
          await redo(page)
          expect(await pixelsOff(page, 'pulled'), say('redo')).toBeLessThan(60)

          if (transform.startsWith('rotate')) {
            await select(page)
            for (const axis of ['h', 'h', 'v', 'v'] as const) await flip(page, axis)
            expect(await pixelsOff(page, 'pulled'), say('two flips each way')).toBeLessThan(60)
            if (name in GRADIENTS) {
              expect(await list(), say('only a rotation')).toMatch(/^rotate\([^)]*\)$/)
              // The grip at the side that stayed is now at the other end of the shape.
              await pullGrip(page, back, distances.map(distance => -distance) as Point)
              await page.mouse.up()
              expect(await pixelsOff(page, 'start'), say('turned over again')).toBeLessThan(60)
            }
          }
        }
      }
    })
  }

  for (const [name, paint] of Object.entries({
    'a pattern': 'fill="url(#tiles)"',
    'a pattern in drawing units': 'fill="url(#tiles-in-place)"',
    'a shadow': 'fill="#ff0000" filter="url(#shadow)"'
  })) {
    test(`a copy made by a press with Alt looks like the flipped path with ${name} that it covers`, async ({ page }) => {
      await load(page, `${DEFS}<path id="t" d="M250,150 H350 L300,230 H250 Z" ${paint}/>`)
      await select(page)
      await keepPixels(page, 'start')
      await flip(page, 'h')
      await keepPixels(page, 'flipped')
      expect(await pixelsOff(page, 'start'), 'it was flipped').toBeGreaterThan(400)
      const box = (await page.locator('#t').boundingBox())!
      await page.keyboard.down('Alt')
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
      await page.keyboard.up('Alt')
      await expect(page.locator('#svgcontent g.layer > path')).toHaveCount(2)
      // The copy alone, since it may let the other one show through.
      await page.locator('#t').evaluate((path) => { path.setAttribute('display', 'none') })
      expect(await pixelsOff(page, 'flipped')).toBeLessThan(60)
    })
  }

  test('turns a shape over as the flip buttons do', async ({ page }) => {
    for (const [name, markup] of Object.entries(LOOKS)) {
      // Half a turn: a flip then keeps the angle, as a resize does at any angle.
      await load(page, DEFS + markup.replace('id="t"', 'id="t" transform="rotate(180 300 190)"'))
      await select(page)
      const [x, y] = await visualCenter(page)
      const width = await page.locator('#t').evaluate(shape => (shape as unknown as SVGGraphicsElement).getBBox().width)
      // The mouse moves by whole pixels, so only a whole width can be pulled to the exact mirror image.
      expect(width, `${name}: a whole width`).toBeCloseTo(Math.round(width), 3)
      await keepPixels(page, 'flipped', { axis: 'h', center: [x, y] })
      // Pulled as far to the other side, it is mirrored about the side that stays.
      await keepPixels(page, 'resized', { axis: 'h', center: [x + width / 2, y] })
      await pullGrip(page, 'e', [-2 * width, 0])
      await page.mouse.up()
      expect(await pixelsOff(page, 'resized'), `${name}, resized`).toBeLessThan(60)
      await undo(page)
      await select(page)
      await flip(page, 'h')
      expect(await pixelsOff(page, 'flipped'), `${name}, flipped`).toBeLessThan(60)
    }
  })
})
