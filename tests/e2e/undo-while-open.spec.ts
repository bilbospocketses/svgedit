import { test, expect } from './fixtures.js'
import { setSnapping } from './box-helpers.js'
import { clickOn, onScreen, openDrawing, type Place } from './draw-helpers.js'
import { drawing, startEditor } from './file-helpers.js'
import { enterGroup } from './group-helpers.js'
import type { Page } from '@playwright/test'

// Undo or Redo while something is still open first ends it. What is whole becomes a step, and Undo takes back
// that step and nothing else. What is not whole goes, and nothing goes with it. Nothing is ever lost for good.

const body = (color: string) =>
  '<path id="p" d="M60,60L140,60L140,110Z" fill="#ffcccc" stroke="#000000"/>' +
  `<rect id="a" x="60" y="160" width="60" height="40" fill="${color}"/>` +
  '<rect id="b" x="220" y="160" width="60" height="40" fill="#ccccff"/>' +
  '<g id="g" transform="translate(20 10)"><rect id="g1" x="60" y="240" width="50" height="40" fill="#ccffff"/><rect id="g2" x="140" y="240" width="50" height="40" fill="#ffffcc"/></g>' +
  '<text id="t" x="300" y="80" font-size="30" font-family="serif" text-anchor="start">Old</text>'
const COLORS = ['#aa0000', '#00aa00', '#0000aa', '#aaaa00'] as const

/** The file, byte for byte. */
const saved = (page: Page) => page.evaluate(() => window.svgEditor.svgCanvas.getSvgString())

/**
 * The file after the text `t` was opened. That writes the look of the mouse pointer over the text into the
 * file, and no Undo takes it out again. Only this is left out here, and only of this text: any other style of
 * it stays, and so does the same style of another element.
 */
const savedAfterText = async (page: Page) => (await saved(page)).replace(/(<text [^>]*?id="t"[^>]*?) style="cursor: move;"/, '$1')
const history = (page: Page) => page.evaluate(() => {
  const { undoMgr } = window.svgEditor.svgCanvas
  return { undo: undoMgr.getUndoStackSize(), redo: undoMgr.getRedoStackSize() }
})
const mode = (page: Page) => page.evaluate(() => window.svgEditor.svgCanvas.getMode())
const waitForMode = (page: Page, wanted: string) =>
  expect.poll(() => mode(page), { message: `HUNG: never in the mode ${wanted}`, timeout: 120_000 }).toBe(wanted)
const pick = (page: Page, id: string) => page.evaluate((id) => { document.getElementById(id)!.click() }, id)

/** The steps before anything is opened: two that can be undone, and one that can be redone. */
const STEPS: Record<string, (page: Page) => Promise<void>> = {
  'ordinary steps': async (page) => {
    await openDrawing(page, body(COLORS[0]))
    await page.evaluate((colors) => {
      const { svgCanvas } = window.svgEditor
      for (const color of colors) svgCanvas.changeSelectedAttribute('fill', color, [document.getElementById('a')!])
    }, COLORS.slice(1))
  },
  'source edits': async (page) => {
    await openDrawing(page, body(COLORS[0]))
    await page.evaluate((sources) => { for (const source of sources) window.svgEditor.svgCanvas.setSvgString(source) }, COLORS.slice(1).map(color => drawing(body(color))))
  },
  'new layers': async (page) => {
    await openDrawing(page, body(COLORS[0]))
    await page.evaluate(() => { for (const name of ['One', 'Two', 'Three']) window.svgEditor.svgCanvas.createLayer(name) })
  }
}

interface Files { previous: string, now: string, next: string }

async function prepare (page: Page, steps: string): Promise<Files> {
  await STEPS[steps]!(page)
  const move = (what: 'undo' | 'redo') => page.evaluate((what) => { window.svgEditor.svgCanvas.undoMgr[what]() }, what)
  const next = await saved(page)
  await move('undo')
  await move('undo')
  const previous = await saved(page)
  await move('redo')
  const now = await saved(page)
  await page.evaluate(() => {
    window.svgEditor.leftPanel.clickSelect()
    window.svgEditor.svgCanvas.clearSelection()
  })
  expect(new Set([previous, now, next]).size).toBe(3)
  expect(await history(page)).toEqual({ undo: 2, redo: 1 })
  return { previous, now, next }
}

type Way = 'key' | 'button' | 'script'
const press = async (page: Page, what: 'undo' | 'redo', way: Way) => {
  if (way === 'key') await page.keyboard.press(what === 'undo' ? 'Control+z' : 'Control+y')
  else if (way === 'button') await page.locator(`#tool_${what}`).click()
  else await page.evaluate((what) => { window.svgEditor.svgCanvas.undoMgr[what]() }, what)
}

/** A new shape fades in for 0.2 s. From now on that takes until `letFade`. */
const holdFades = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { fades: Array<() => void>, setTimeout: unknown }
  const { setTimeout } = window
  w.fades = []
  w.setTimeout = (run: () => void, delay?: number, ...args: unknown[]) =>
    delay === 200 ? w.fades.push(run) : setTimeout.call(window, run, delay, ...args)
})
const letFade = (page: Page) => page.evaluate(() => {
  for (const run of (window as unknown as { fades: Array<() => void> }).fades.splice(0)) run()
})

async function pullTo (page: Page, from: Place, to: Place) {
  await page.mouse.move(...await onScreen(page, from))
  await page.mouse.down()
  await page.mouse.move(...await onScreen(page, to), { steps: 6 })
}

const openPoints = async (page: Page) => {
  await clickOn(page, [100, 60])
  await clickOn(page, [100, 60])
  await waitForMode(page, 'pathedit')
}
/** Pulls the second point of the path, and keeps the button down. */
const pullPoint = async (page: Page) => {
  await openPoints(page)
  const { x, y, width, height } = (await page.locator('#pathpointgrip_1').boundingBox())!
  await page.mouse.move(x + width / 2, y + height / 2)
  await page.mouse.down()
  await page.mouse.move(x + 30, y + 20, { steps: 5 })
}
const openSubPath = async (page: Page) => {
  await openPoints(page)
  await page.locator('#tool_add_subpath').click()
  await waitForMode(page, 'path')
}
const openText = async (page: Page) => {
  await page.locator('#t').click()
  await page.locator('#t').dblclick()
  await waitForMode(page, 'textedit')
  await expect(page.locator('#text')).toBeFocused()
}
const newText = async (page: Page) => {
  await pick(page, 'tool_text')
  await clickOn(page, [100, 420])
  await waitForMode(page, 'textedit')
}
const held = (tool: string) => async (page: Page) => {
  await pick(page, tool)
  await pullTo(page, [400, 300], [470, 360])
}
const clicks = async (page: Page, points: Place[]) => { for (const point of points) await clickOn(page, point) }
const pullGrip = async (page: Page, grip: string) => {
  await clickOn(page, [80, 180])
  const { x, y, width, height } = (await page.locator(`#selectorGrip_${grip}`).boundingBox())!
  await page.mouse.move(x + width / 2, y + height / 2)
  await page.mouse.down()
  await page.mouse.move(x + 40, y + 30, { steps: 5 })
}

interface Open {
  open: (page: Page) => Promise<void>
  /** Whether the button of the mouse is down, so that only the keyboard can ask for Undo. */
  held?: boolean
  /** The ways to ask for Undo that end it. */
  ways?: Way[]
  /**
   * What becomes of it. `step`: it is finished as a step of its own. `gone`: only it goes. `nothing`: there is
   * nothing to lose. `done`: it has its step already.
   */
  end: 'step' | 'gone' | 'nothing' | 'done'
  /** What the drawing has in it when it is finished. */
  has?: RegExp
  /** The tool that is on afterwards. */
  mode?: string
  /** The group that is still open after a Redo. The key ends the drag first, and then nothing is left to redo. */
  group?: string
  /** The kinds of steps before it, when not ordinary ones and source edits. */
  steps?: string[]
  /** How the file is read, when not byte for byte. */
  read?: (page: Page) => Promise<string>
}

const DRAWN = ['ordinary steps', 'source edits', 'new layers']
/** An open path of points at these places, in the letters of a saved file. */
const OPEN_PATH = /<path [^>]*d="m[^"z]*l[^"z]*"/

const CASES: Record<string, Open> = {
  'the pen without a point': { open: page => pick(page, 'tool_path'), end: 'nothing', mode: 'path' },
  'the pen with one point': {
    open: async (page) => { await pick(page, 'tool_path'); await clickOn(page, [100, 330]) }, end: 'gone', mode: 'path'
  },
  'the pen with three points': {
    open: async (page) => { await pick(page, 'tool_path'); await clicks(page, [[100, 330], [160, 330], [160, 380]]) },
    end: 'step', has: OPEN_PATH, mode: 'path', steps: DRAWN
  },
  'the pen while a curve is pulled': {
    open: async (page) => { await pick(page, 'tool_path'); await clickOn(page, [100, 330]); await pullTo(page, [160, 330], [190, 350]) },
    held: true, end: 'step', has: /<path [^>]*d="m[^"z]*c[^"z]*"/, mode: 'path'
  },
  'a sub-path without a point': { open: openSubPath, end: 'nothing', mode: 'select' },
  'a sub-path with one point': {
    open: async (page) => { await openSubPath(page); await clickOn(page, [330, 330]) }, end: 'gone', mode: 'select'
  },
  'a sub-path with two points': {
    open: async (page) => { await openSubPath(page); await clicks(page, [[330, 330], [380, 330]]) },
    end: 'step', has: /<path d="m60,60l80,0l0,50l-80,-50zm[^"z]*l[^"z]*"/, mode: 'select'
  },
  'the points of a path': { open: openPoints, end: 'nothing', mode: 'select' },
  'the points of a path, one of them moved': { open: async (page) => { await pullPoint(page); await page.mouse.up() }, end: 'done', mode: 'select' },
  'a point that is held': { open: pullPoint, held: true, end: 'step', mode: 'select' },
  'a new text': { open: newText, ways: ['button', 'script'], end: 'gone', mode: 'select' },
  'an old text with new letters': {
    open: async (page) => { await openText(page); await page.keyboard.press('End'); await page.keyboard.type('er') },
    ways: ['button', 'script'], end: 'done', has: />Older</, mode: 'select', read: savedAfterText
  },
  'an old text without its letters': {
    open: async (page) => { await openText(page); await page.keyboard.press('End'); for (let i = 0; i < 3; i++) await page.keyboard.press('Backspace') },
    ways: ['button', 'script'], end: 'done', mode: 'select', read: savedAfterText
  },
  'an old text': { open: openText, ways: ['button', 'script'], end: 'nothing', mode: 'select', read: savedAfterText },
  'a move that is held': { open: page => pullTo(page, [80, 180], [120, 210]), held: true, end: 'step' },
  'a resize that is held': { open: page => pullGrip(page, 'resize_se'), held: true, end: 'step' },
  'a turn that is held': { open: page => pullGrip(page, 'rotate'), held: true, end: 'step', has: /rotate\(/ },
  'the first drag in a moved group': {
    open: async (page) => { await enterGroup(page, 'g1'); await pullTo(page, [105, 270], [135, 300]) },
    held: true, ways: ['key', 'script'], end: 'step', group: 'g'
  },
  'a band around shapes': { open: page => pullTo(page, [30, 140], [130, 215]), held: true, end: 'nothing' },
  'a band of the zoom tool': { open: held('tool_zoom'), held: true, end: 'nothing', mode: 'zoom' },
  'a rectangle': { open: held('tool_rect'), held: true, end: 'step', has: /width="70"/, steps: DRAWN },
  'a circle': { open: held('tool_circle'), held: true, end: 'step', has: /<circle / },
  'a line': { open: held('tool_line'), held: true, end: 'step', has: /<line / },
  'a star': { open: held('tool_star'), held: true, end: 'step', has: /<polygon /, steps: DRAWN },
  'a pencil line': {
    open: async (page) => {
      await pick(page, 'tool_fhpath')
      await pullTo(page, [400, 300], [430, 330])
      for (const point of [[470, 310], [480, 370]] as const) await page.mouse.move(...await onScreen(page, point), { steps: 8 })
    },
    held: true, end: 'step', has: /<path [^>]*d="m[^"]*c/, steps: DRAWN
  },
  'a shape of a library': {
    open: async (page) => {
      await page.locator('#tool_shapelib').locator('.handle').click()
      await page.locator('#tool_shapelib').locator('.menu-item', { hasText: /^basic$/ }).click()
      await page.locator('#tool_shapelib').locator('se-button[data-shape]').first().click()
      await waitForMode(page, 'shapelib')
      await pullTo(page, [400, 300], [470, 360])
    },
    held: true, end: 'step', has: /<path [^>]*id="svg_1"/, steps: DRAWN
  },
  'an HTML box': { open: held('tool_foreign'), held: true, end: 'gone' },
  'a picture': { open: held('tool_image'), held: true, end: 'step', has: /<image / },
  'a press without a pull': {
    open: async (page) => { await pick(page, 'tool_rect'); await pullTo(page, [400, 300], [400, 300]) }, held: true, end: 'gone'
  },
  'a shape that fades in': {
    open: async (page) => { await held('tool_circle')(page); await page.mouse.up() }, end: 'step', has: /<circle /
  },
  'a path that was just closed': {
    open: async (page) => { await pick(page, 'tool_path'); await clicks(page, [[100, 330], [160, 330], [160, 380], [100, 330]]) },
    end: 'step', has: /<path d="m100,3[^"]*z"/, mode: 'select'
  },
  'a connector after its first click': {
    open: async (page) => { await pick(page, 'tool_connect'); await clickOn(page, [80, 180]); await page.mouse.move(...await onScreen(page, [180, 230]), { steps: 5 }) },
    ways: ['key', 'script'], end: 'gone', mode: 'connector'
  },
  'a connector that is pulled': {
    open: async (page) => { await pick(page, 'tool_connect'); await pullTo(page, [80, 180], [180, 230]) }, held: true, end: 'gone', mode: 'connector'
  }
}

const errors: string[] = []

const start = async ({ page, baseURL }: { page: Page, baseURL?: string | undefined }) => {
  await startEditor(page, 'without file handles', baseURL!)
  for (const id of ['tool_connect', 'tool_star', 'tool_shapelib']) await expect(page.locator(`#${id}`)).toBeAttached()
  await setSnapping(page, false)
  await holdFades(page)
  errors.length = 0
  page.on('pageerror', ({ message }) => { errors.push(message) })
}

/** Nothing of an open action is left on the screen, and no dialog has come up. */
async function expectClosed (page: Page, group?: string) {
  expect(await page.evaluate(() => ({
    path: Boolean(window.svgEditor.svgCanvas.getDrawnPath() ?? document.getElementById('path_stretch_line')),
    points: [...document.querySelectorAll('[id^="pathpointgrip_"], [id^="ctrlpointgrip_"], [id^="ctrlLine_"]')]
      .filter(grip => grip.checkVisibility() && grip.id !== 'pathpointgrip_container').map(({ id }) => id),
    isPressed: window.svgEditor.svgCanvas.getStarted(),
    // The file does not tell of a begun connector line.
    lines: [...document.querySelectorAll('#svgcontent polyline')].filter(line => !line.hasAttribute('se:connector')).map(({ id }) => id),
    group: window.svgEditor.svgCanvas.getCurrentGroup()?.id,
    dialogs: [...document.querySelectorAll('*')].filter(element => element.shadowRoot?.querySelector('dialog[open]')).map(({ tagName }) => tagName),
    subPath: (document.getElementById('tool_add_subpath') as unknown as { pressed: boolean }).pressed
  })), 'what is still open').toEqual({ path: false, points: [], isPressed: false, lines: [], group, dialogs: [], subPath: false })
}

test.describe('Undo and Redo while there is open', () => {
  test.beforeEach(start)

  for (const [name, { open, held, end, has, group, mode: tool, read = saved, ways = (held ? ['key'] : ['key', 'button']) satisfies Way[], steps = ['ordinary steps', 'source edits'] }] of Object.entries(CASES)) {
    for (const before of steps) {
      for (const way of ways) {
        test(`${name}: Undo by ${way}, after ${before}`, async ({ page }) => {
          const files = await prepare(page, before)
          const zoom = await page.evaluate(() => window.svgEditor.svgCanvas.getZoom())
          await open(page)
          await press(page, 'undo', way)
          const sizes = { step: [2, 1], done: [2, 1], gone: [2, 1], nothing: [1, 2] }[end]
          const [undo, redo] = sizes as [number, number]
          expect(await history(page), 'the steps').toEqual({ undo, redo })
          await expectClosed(page)
          if (tool) expect(await mode(page), 'the tool').toBe(tool)
          // The release comes late, and so does the end of the fade.
          await page.mouse.up()
          await letFade(page)
          expect(await read(page), 'Undo').toBe(end === 'nothing' ? files.previous : files.now)
          expect(await history(page), 'the steps later').toEqual({ undo, redo })
          await expectClosed(page)
          expect(await page.evaluate(() => window.svgEditor.svgCanvas.getZoom()), 'the zoom').toBe(zoom)

          await press(page, 'redo', 'button')
          const redone = await read(page)
          if (end === 'step' || end === 'done') {
            expect(redone, 'Redo').not.toBe(files.now)
            if (has) expect(redone, 'Redo').toMatch(has)
            expect(redone, 'half transparent').not.toContain('opacity="0.5"')
            await press(page, 'undo', 'button')
            expect(await read(page), 'the second Undo').toBe(files.now)
            await press(page, 'undo', 'button')
            expect(await read(page), 'one step further').toBe(files.previous)
            await press(page, 'redo', 'button')
            expect(await read(page), 'Redo of that step').toBe(files.now)
            await press(page, 'redo', 'button')
            expect(await read(page), 'Redo of both').toBe(redone)
            expect(await history(page), 'the steps at the end').toEqual({ undo: 3, redo: 0 })
          } else {
            expect(redone, 'Redo').toBe(end === 'gone' ? files.next : files.now)
          }
          expect(errors).toEqual([])
        })

        // With letters or a moved point there is nothing to redo any more.
        if (end === 'done') continue
        test(`${name}: Redo by ${way}, after ${before}`, async ({ page }) => {
          const files = await prepare(page, before)
          const zoom = await page.evaluate(() => window.svgEditor.svgCanvas.getZoom())
          await open(page)
          await press(page, 'redo', way)
          const sizes = { undo: 3, redo: 0 }
          expect(await history(page), 'the steps').toEqual(sizes)
          await expectClosed(page, way === 'key' ? group : undefined)
          if (tool) expect(await mode(page), 'the tool').toBe(tool)
          await page.mouse.up()
          await letFade(page)
          const redone = await read(page)
          expect(await history(page), 'the steps later').toEqual(sizes)
          await expectClosed(page)
          expect(errors).toEqual([])
          expect(await page.evaluate(() => window.svgEditor.svgCanvas.getZoom()), 'the zoom').toBe(zoom)
          if (end === 'step') {
            expect(redone, 'Redo').not.toBe(files.next)
            if (has) expect(redone, 'Redo').toMatch(has)
            expect(redone, 'half transparent').not.toContain('opacity="0.5"')
          } else {
            expect(redone, 'Redo').toBe(files.next)
          }
          await press(page, 'undo', 'button')
          expect(await read(page), 'Undo').toBe(files.now)
          await press(page, 'undo', 'button')
          expect(await read(page), 'the second Undo').toBe(files.previous)
          expect(errors).toEqual([])
        })
      }
    }
  }
})

test.describe('Undo and Redo while something is open', () => {
  test.beforeEach(start)

  for (const what of ['undo', 'redo'] as const) {
    for (const way of ['key', 'button'] as const) {
      test(`${what} by ${way} with a sub-path that has no point: the next shape is one of its own`, async ({ page }) => {
        const files = await prepare(page, 'source edits')
        await openSubPath(page)
        await press(page, what, way)
        expect(await mode(page)).toBe('select')
        await pick(page, 'tool_path')
        await clicks(page, [[330, 330], [380, 330], [380, 380], [330, 330]])
        await letFade(page)
        const file = await saved(page)
        expect(file.match(/<path /g), 'the paths in the file').toHaveLength(2)
        expect(file).toContain('d="m60,60l80,0l0,50l-80,-50z"')
        await page.evaluate(() => { window.svgEditor.leftPanel.clickSelect() })
        await press(page, 'undo', 'button')
        expect(await saved(page)).toBe(what === 'undo' ? files.previous : files.next)
        expect(errors).toEqual([])
      })
    }
  }

  test('undo of the path itself with a sub-path that has no point', async ({ page }) => {
    await openDrawing(page, '<rect id="a" x="60" y="160" width="60" height="40"/>')
    const before = await saved(page)
    await pick(page, 'tool_path')
    await clicks(page, [[60, 60], [140, 60], [140, 110], [60, 60]])
    await letFade(page)
    expect(await mode(page)).toBe('pathedit')
    await page.locator('#tool_add_subpath').click()
    await press(page, 'undo', 'key')
    expect(await saved(page)).toBe(before)
    await expectClosed(page)
    await pick(page, 'tool_path')
    await clicks(page, [[330, 330], [380, 330], [380, 380], [330, 330]])
    await letFade(page)
    expect((await saved(page)).match(/<path /g), 'the paths in the file').toHaveLength(1)
    expect(await history(page)).toEqual({ undo: 1, redo: 0 })
    expect(errors).toEqual([])
  })

  for (const transform of ['rotate(30 100 85)', 'translate(15 20) rotate(30 100 85)', 'scale(1.5 0.8)']) {
    test(`a sub-path of a path with ${transform} comes back whole`, async ({ page }) => {
      await openDrawing(page, `<path id="p" d="M60,60L140,60L140,110Z" fill="#ffcccc" stroke="#000000" transform="${transform}"/>`)
      const before = await saved(page)
      for (let i = 0; i < 2; i++) {
        const [x, y] = await page.locator('#p').evaluate((path) => {
          const { x, y } = new DOMPoint(120, 75).matrixTransform((path as unknown as SVGGraphicsElement).getScreenCTM()!)
          return [Math.round(x), Math.round(y)] as const
        })
        await page.mouse.click(x, y)
      }
      await waitForMode(page, 'pathedit')
      await page.locator('#tool_add_subpath').click()
      await clicks(page, [[330, 330], [380, 330]])
      await press(page, 'undo', 'key')
      expect(await saved(page), 'Undo').toBe(before)
      await press(page, 'redo', 'key')
      const redone = await saved(page)
      expect(redone.match(/ d="m[^"]*m[^"]*"/g), 'Redo: a path of two parts').toHaveLength(1)
      const ends = await page.locator('#p').evaluate((element) => {
        const path = element as unknown as SVGPathElement
        const root = document.getElementById('svgroot')!.getBoundingClientRect()
        const content = document.getElementById('svgcontent')!
        const { x, y } = path.getPointAtLength(path.getTotalLength()).matrixTransform(path.getScreenCTM()!)
        return [x - root.x - Number(content.getAttribute('x')), y - root.y - Number(content.getAttribute('y'))]
      })
      expect(Math.hypot(ends[0]! - 380, ends[1]! - 330), 'where its last point is').toBeLessThan(1.5)
      await press(page, 'undo', 'key')
      expect(await saved(page), 'the second Undo').toBe(before)
      expect(errors).toEqual([])
    })
  }

  // The button is gray then, but the key works.
  for (const [name, isStep] of [['the pen with three points', true], ['a rectangle', true], ['the pen with one point', false], ['a connector after its first click', false]] as const) {
    test(`Undo with no step yet: ${name}`, async ({ page }) => {
      await openDrawing(page, body(COLORS[0]))
      const before = await saved(page)
      await CASES[name]!.open(page)
      await press(page, 'undo', 'key')
      expect(await history(page)).toEqual({ undo: 0, redo: isStep ? 1 : 0 })
      await expectClosed(page)
      await page.mouse.up()
      await letFade(page)
      expect(await saved(page)).toBe(before)
      if (isStep) {
        await press(page, 'redo', 'button')
        expect(await saved(page)).toMatch(CASES[name]!.has!)
      }
      expect(errors).toEqual([])
    })
  }

  test('the connector tool goes on after Undo has taken a begun line away', async ({ page }) => {
    await prepare(page, 'ordinary steps')
    await CASES['a connector after its first click']!.open(page)
    await press(page, 'undo', 'key')
    await clickOn(page, [80, 180])
    await clickOn(page, [250, 180])
    await letFade(page)
    expect(await saved(page)).toMatch(/<polyline [^>]*:connector="a b"/)
    expect(errors).toEqual([])
  })

  test('a new text that is there for a while and has no letters: only it goes with Undo, and Redo leaves it open', async ({ page }) => {
    const files = await prepare(page, 'ordinary steps')
    await newText(page)
    await letFade(page)
    // Its step has taken away what could be redone.
    expect(await history(page)).toEqual({ undo: 3, redo: 0 })
    await press(page, 'redo', 'script')
    expect(await mode(page)).toBe('textedit')
    await press(page, 'undo', 'button')
    expect(await history(page)).toEqual({ undo: 2, redo: 0 })
    await expectClosed(page)
    expect(await mode(page)).toBe('select')
    expect(await saved(page)).toBe(files.now)
    await press(page, 'undo', 'button')
    expect(await saved(page)).toBe(files.previous)
    expect(errors).toEqual([])
  })

  for (const way of ['button', 'script'] as const) {
    test(`a new text with letters goes with Undo by ${way}, and comes back with Redo`, async ({ page }) => {
      const files = await prepare(page, 'source edits')
      await newText(page)
      // The first letters can come while it still fades in.
      await page.keyboard.type('Hi')
      await press(page, 'undo', way)
      await letFade(page)
      expect(await history(page)).toEqual({ undo: 2, redo: 1 })
      await expectClosed(page)
      expect(await saved(page)).toBe(files.now)
      await press(page, 'redo', way)
      expect(await saved(page)).toMatch(/>Hi<\/text>/)
      await press(page, 'undo', way)
      expect(await saved(page)).toBe(files.now)
      expect(errors).toEqual([])
    })
  }

  test('two shapes that both fade in are two steps', async ({ page }) => {
    const files = await prepare(page, 'ordinary steps')
    for (const tool of ['tool_rect', 'tool_circle']) {
      await held(tool)(page)
      await page.mouse.up()
    }
    await press(page, 'undo', 'key')
    expect(await history(page)).toEqual({ undo: 3, redo: 1 })
    await letFade(page)
    const one = await saved(page)
    expect(one).toMatch(/width="70"/)
    expect(one).not.toContain('<circle')
    await press(page, 'undo', 'key')
    expect(await saved(page)).toBe(files.now)
    expect(errors).toEqual([])
  })

  test('Redo with nothing to redo leaves an open text and an open group alone', async ({ page }) => {
    await openDrawing(page, body(COLORS[0]))
    await openText(page)
    await press(page, 'redo', 'script')
    expect(await mode(page)).toBe('textedit')
    await page.evaluate(() => { window.svgEditor.leftPanel.clickSelect() })
    await enterGroup(page, 'g1')
    await press(page, 'redo', 'key')
    expect(await page.evaluate(() => window.svgEditor.svgCanvas.getCurrentGroup()?.id)).toBe('g')
  })

  test('what the rows of an opened text leave out of the file is the pointer of that text, and nothing else', async ({ page }) => {
    const POINTER = 'cursor: move;'
    /** The file with these styles, as it is and as the rows read it. */
    const read = async (styles: Record<string, string>) => {
      await openDrawing(page, body(COLORS[0]) + '<text id="t2" x="300" y="200">Other</text>')
      await page.evaluate((styles) => {
        for (const [id, style] of Object.entries(styles)) document.getElementById(id)!.setAttribute('style', style)
      }, styles)
      return { file: await saved(page), asRead: await savedAfterText(page) }
    }
    const { file: plain } = await read({})
    const opened = await read({ t: POINTER })
    expect(opened.file, 'the pointer is in the file').not.toBe(plain)
    expect(opened.asRead, 'the pointer of the text').toBe(plain)
    for (const styles of [{ a: POINTER }, { t2: POINTER }, { t: 'cursor: text;' }, { t: `${POINTER} fill: red;` }, { t: 'fill: red;' }]) {
      const { file, asRead } = await read(styles)
      expect.soft(asRead, JSON.stringify(styles)).toBe(file)
      expect.soft(asRead, JSON.stringify(styles)).not.toBe(plain)
    }
  })

  test('ten times Undo and Redo with nothing open keep both drawings whole', async ({ page }) => {
    const files = await prepare(page, 'source edits')
    for (let i = 0; i < 10; i++) {
      await press(page, 'undo', 'key')
      expect(await saved(page)).toBe(files.previous)
      await press(page, 'redo', 'key')
      expect(await saved(page)).toBe(files.now)
    }
    expect(errors).toEqual([])
  })

  test('Undo by a script with no step yet takes back a number that is being typed', async ({ page }) => {
    await openDrawing(page, body(COLORS[0]))
    const before = await saved(page)
    await clickOn(page, [80, 180])
    await page.locator('#rect_width').locator('input').click({ clickCount: 3 })
    await page.keyboard.type('75')
    await expect(page.locator('#a')).toHaveAttribute('width', '75')
    await press(page, 'undo', 'script')
    expect(await saved(page)).toBe(before)
    expect(await history(page)).toEqual({ undo: 0, redo: 1 })
    await press(page, 'redo', 'script')
    expect(await saved(page)).toContain('width="75"')
  })
})

test.describe('A script opens another drawing during', () => {
  test.beforeEach(start)

  for (const [name, isStep] of [
    ['a new text', false], ['a shape that fades in', true], ['a path that was just closed', true], ['a rectangle', true], ['a star', true],
    ['a move that is held', true], ['the pen with one point', false], ['the pen with three points', true], ['a sub-path with two points', true],
    ['a connector that is pulled', false]
  ] as const) {
    test(name, async ({ page }) => {
      const files = await prepare(page, 'ordinary steps')
      const next = drawing('<rect id="n" x="60" y="60" width="50" height="50"/>')
      await CASES[name]!.open(page)
      const opened = await page.evaluate((next) => {
        const { svgCanvas } = window.svgEditor
        svgCanvas.setSvgString(next)
        window.svgEditor.updateCanvas()
        return svgCanvas.getSvgString()
      }, next)
      // The step of what was open is one of the drawing from before.
      const steps = { undo: isStep ? 4 : 3, redo: 0 }
      expect(await history(page), 'the steps').toEqual(steps)
      await page.mouse.up()
      await letFade(page)
      expect([errors, await history(page)], 'errors, and the steps later').toEqual([[], steps])
      expect(await saved(page), 'the new drawing').toBe(opened)
      await press(page, 'undo', 'button')
      const old = await saved(page)
      if (isStep) {
        expect(old, 'the old drawing has it').not.toBe(files.now)
        await press(page, 'undo', 'button')
      }
      expect(await saved(page), 'the old drawing without it').toBe(files.now)
      for (let i = 0; i < (isStep ? 2 : 1); i++) await press(page, 'redo', 'button')
      expect(await saved(page), 'Redo').toBe(opened)
      expect(errors).toEqual([])
    })
  }
})

test.describe('A script empties the drawing during', () => {
  test.beforeEach(start)

  for (const name of [
    'a resize that is held', 'a turn that is held', 'a move that is held', 'the first drag in a moved group', 'a rectangle', 'a star',
    'the pen with three points', 'a sub-path with two points', 'a new text', 'an old text with new letters', 'a shape that fades in', 'a connector that is pulled'
  ]) {
    test(name, async ({ page }) => {
      await prepare(page, 'ordinary steps')
      const empty = await page.evaluate(() => {
        const { svgCanvas } = window.svgEditor
        svgCanvas.clear()
        return svgCanvas.getSvgString()
      })
      await prepare(page, 'ordinary steps')
      await CASES[name]!.open(page)
      await page.evaluate(() => { window.svgEditor.svgCanvas.clear() })
      expect(await history(page), 'the steps').toEqual({ undo: 0, redo: 0 })
      await page.mouse.move(...await onScreen(page, [500, 400]), { steps: 3 })
      await page.mouse.up()
      await letFade(page)
      expect([errors, await history(page)], 'errors, and the steps later').toEqual([[], { undo: 0, redo: 0 }])
      await expectClosed(page)
      expect(await saved(page)).toBe(empty)
      // The next shape is drawn as ever.
      await held('tool_circle')(page)
      await page.mouse.up()
      await letFade(page)
      expect(await history(page), 'the next shape').toEqual({ undo: 1, redo: 0 })
      expect(await saved(page)).toContain('<circle')
      expect(errors).toEqual([])
    })
  }
})
