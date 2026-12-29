import { test, expect } from './fixtures.js'
import { ASKS, look } from './ask-helpers.js'
import { setSnapping, undoSize } from './box-helpers.js'
import { clickOn, onScreen, openDrawing, type Place } from './draw-helpers.js'
import { clickMenu, dialogBox, saveFile, startEditor } from './file-helpers.js'
import { enterGroup } from './group-helpers.js'
import type { Page } from '@playwright/test'

// A page or a script can ask for the drawing while a path is drawn. It gets the drawing without that path, and
// the person draws on. Saving with the key ends the path, as one step, and the file has it.

const BODY = '<path id="p" d="M60,60L140,60L140,110Z" fill="#ffcccc" stroke="#000000"/>' +
  '<g id="g" transform="translate(20 10)"><rect id="a" x="60" y="240" width="50" height="40" fill="#ccffff"/></g>' +
  '<rect id="d" x="220" y="160" width="60" height="40" opacity="0.8" fill="#ccccff"/>'
const [FIRST, SECOND, THIRD, FOURTH]: [Place, Place, Place, Place] = [[330, 330], [400, 330], [400, 390], [330, 390]]

const errors: string[] = []

/** What shows of the path that is being drawn, beside the path itself: the line to the mouse and the points. */
const aids = (page: Page) => page.evaluate(() =>
  [...document.querySelectorAll('#path_stretch_line, [id^="pathpointgrip_"], [id^="ctrlpointgrip_"], [id^="ctrlLine_"]')]
    .filter(aid => aid.checkVisibility() && aid.id !== 'pathpointgrip_container').map(aid => aid.outerHTML))
const drawnPath = (page: Page) => page.evaluate(() => window.svgEditor.svgCanvas.getDrawnPath()?.getAttribute('d')?.match(/[a-z]/gi)?.join(''))
const waitForStep = (page: Page, steps: number) =>
  expect.poll(async () => [errors.length, await undoSize(page)],
    { message: 'HUNG: not this many undo steps, or an error of the page: [errors, steps]', timeout: 120_000 }).toEqual([0, steps])

const BEGUN: Record<string, { begin: (page: Page) => Promise<void>, has: string, isHeld?: boolean }> = {
  'one point': { begin: page => clickOn(page, FIRST), has: 'M' },
  'two points': { begin: async (page) => { await clickOn(page, FIRST); await clickOn(page, SECOND) }, has: 'ML' },
  'a curve that is pulled': {
    begin: async (page) => {
      await clickOn(page, FIRST)
      await page.mouse.move(...await onScreen(page, SECOND))
      await page.mouse.down()
      await page.mouse.move(...await onScreen(page, [430, 350]), { steps: 3 })
    },
    has: 'MC',
    isHeld: true
  }
}

test.describe('A path that is being drawn', () => {
  test.beforeEach(async ({ page, baseURL }) => {
    await startEditor(page, 'without file handles', baseURL!)
    await setSnapping(page, false)
    await openDrawing(page, BODY)
    errors.length = 0
    page.on('pageerror', ({ message }) => { errors.push(message) })
  })

  for (const [name, ask] of Object.entries(ASKS)) {
    for (const [begun, { begin, has, isHeld }] of Object.entries(BEGUN)) {
      test(`: ${begun}, is not in ${name}, and it goes on`, async ({ page }) => {
        const beginPath = async () => {
          await page.locator('#tool_path').click()
          await begin(page)
          if (!isHeld) await page.mouse.move(...await onScreen(page, [360, 360]), { steps: 3 })
        }
        /** Draws on until the path is closed, and gives what the file has of it then. */
        const finishPath = async () => {
          if (isHeld) await page.mouse.up()
          for (const place of [...has === 'M' ? [SECOND] : [], THIRD, FOURTH, FIRST]) await clickOn(page, place)
          await waitForStep(page, 1)
          const file = await ASKS['getSvgString()']!(page)
          const drawn = [...file.matchAll(/<path [^>]*?d="([^"]*)"/g)].map(([, d]) => d!).filter(d => !d.startsWith('m60,60'))
          expect(drawn).toHaveLength(1)
          return { file, d: drawn[0]! }
        }
        // First without a word from anybody else.
        await beginPath()
        const { d: undisturbed } = await finishPath()
        expect(undisturbed).toMatch(/^m[^a-z]*[lc][^a-z]*[lc][^a-z]*[lc][^a-z]*[lc][^a-z]*z$/)
        await page.locator('#tool_undo').click()

        const text = await ask(page)
        await beginPath()
        const [seen, shown] = [await look(page), await aids(page)]
        expect(seen.mode).toBe('path')
        expect(await drawnPath(page), 'the path is begun').toBe(has)
        expect(shown).not.toEqual([])

        expect(await ask(page), 'the text').toBe(text)
        expect(await ask(page), 'the text once more').toBe(text)
        expect(await look(page), 'what is on the screen').toEqual(seen)
        expect(await aids(page), 'the line to the mouse and the points').toEqual(shown)

        const { file, d } = await finishPath()
        expect(d, 'the finished path').toBe(undisturbed)
        await page.locator('#tool_undo').click()
        expect(await ASKS['getSvgString()']!(page), 'Undo').not.toContain(d)
        expect(await page.locator('#svgcontent path').count(), 'Undo').toBe(1)
        await page.locator('#tool_redo').click()
        expect(await ASKS['getSvgString()']!(page), 'Redo').toBe(file)
        expect(errors).toEqual([])
      })
    }

    test(`: a sub-path, is not in ${name}, and it goes on`, async ({ page }) => {
      // Opening the points writes the path anew, with other numbers in it.
      const openPoints = async () => {
        await clickOn(page, [100, 60])
        await clickOn(page, [100, 60])
        await expect.poll(() => page.evaluate(() => window.svgEditor.svgCanvas.getMode()),
          { message: 'HUNG: the points of the path never opened', timeout: 120_000 }).toBe('pathedit')
      }
      await openPoints()
      await page.locator('#tool_select').click()
      const text = await ask(page)
      await openPoints()
      await page.locator('#tool_add_subpath').click()
      for (const place of [FIRST, SECOND]) await clickOn(page, place)
      const [seen, shown] = [await look(page), await aids(page)]
      expect(await drawnPath(page), 'the sub-path is begun').toBe('ML')

      expect(await ask(page), 'the text').toBe(text)
      expect(await look(page), 'what is on the screen').toEqual(seen)
      expect(await aids(page), 'the line to the mouse and the points').toEqual(shown)

      for (const place of [THIRD, FIRST]) await clickOn(page, place)
      expect(await page.locator('#svgcontent path').count(), 'it is part of the path').toBe(1)
      expect((await page.locator('#p').getAttribute('d'))!.match(/[a-z]/gi)!.join('').toUpperCase()).toBe('MLLLZMLLLZ')
      expect(await undoSize(page), 'undo steps').toBe(1)
      expect(errors).toEqual([])
    })
  }

  for (const name of ['getSvgString()', 'a save by a script']) {
    test(`: in an open group, is not in ${name}, and it goes on there`, async ({ page }) => {
      await enterGroup(page, 'a')
      await page.locator('#tool_path').click()
      for (const place of [FIRST, SECOND]) await clickOn(page, place)
      const [seen, shown] = [await look(page), await aids(page)]
      expect(seen.group).toBe('g')
      expect(await page.locator('#g > path').count(), 'it is begun in the group').toBe(1)

      const text = await ASKS[name]!(page)
      expect(text.match(/<path /g), 'only the path of the file').toHaveLength(1)
      expect(text, 'the shape beside the group is as strong as ever').toMatch(/<rect [^>]*id="d"[^>]*opacity="0.8"|<rect [^>]*opacity="0.8"[^>]*id="d"/)
      expect(await look(page), 'what is on the screen').toEqual(seen)
      expect(await aids(page), 'the line to the mouse and the points').toEqual(shown)

      for (const place of [THIRD, FIRST]) await clickOn(page, place)
      await waitForStep(page, 1)
      expect(await page.locator('#g > path').count(), 'it is finished in the group').toBe(1)
      expect(errors).toEqual([])
    })
  }

  /** Opens the source dialog by its key, which leaves the mouse on the canvas, and gives its text. */
  const openSource = async (page: Page) => {
    await page.keyboard.press('u')
    await expect(page.locator('#svg_source_textarea')).toBeVisible()
    return page.locator('#svg_source_textarea').inputValue()
  }

  for (const button of ['Cancel', 'OK']) {
    test(`: the source dialog does not show it, and after ${button} ${button === 'OK' ? 'nothing of it is left' : 'it goes on'}`, async ({ page }) => {
      await page.locator('#tool_path').click()
      for (const place of [FIRST, SECOND]) await clickOn(page, place)
      const [seen, shown] = [await look(page), await aids(page)]
      expect((await openSource(page)).match(/<path /g), 'only the path of the file').toHaveLength(1)
      if (button === 'Cancel') {
        await page.locator('#tool_source_cancel').click()
        await expect(page.locator('#svg_source_textarea')).toBeHidden()
        expect(await look(page), 'what is on the screen').toEqual(seen)
        expect(await aids(page), 'the line to the mouse and the points').toEqual(shown)
        for (const place of [THIRD, FIRST]) await clickOn(page, place)
        await waitForStep(page, 1)
        expect((await page.locator('#svgcontent path').last().getAttribute('d'))!.match(/[a-z]/gi)!.join('').toUpperCase()).toBe('MLLLZ')
      } else {
        await page.locator('#tool_source_save').click()
        await expect(page.locator('#svg_source_textarea')).toBeHidden()
        expect(await page.locator('#svgcontent path').count(), 'on the screen').toBe(1)
        expect(await aids(page)).toEqual([])
        // The next click with the pen begins another path.
        await page.locator('#tool_path').click()
        await clickOn(page, THIRD)
        expect(await drawnPath(page), 'a path with one point').toBe('M')
      }
      expect(errors).toEqual([])
    })
  }

  /** The path that is drawn, the tool, the undo steps and the lines of the source dialog: a key can change each of them. */
  const drawing = async (page: Page) => ({
    path: await drawnPath(page),
    mode: await page.evaluate(() => window.svgEditor.svgCanvas.getMode()),
    steps: await undoSize(page),
    lines: (await page.locator('#svg_source_textarea').inputValue()).split('\n').length
  })
  const beginThree = async (page: Page) => {
    await page.locator('#tool_path').click()
    for (const place of [FIRST, SECOND, THIRD]) await clickOn(page, place)
    expect(await drawing(page), 'the path is begun').toEqual({ path: 'MLL', mode: 'path', steps: 0, lines: 1 })
  }
  /** Draws the path to its end, and that is one undo step. */
  const closePath = async (page: Page) => {
    await clickOn(page, FIRST)
    await waitForStep(page, 1)
    expect((await page.locator('#svgcontent path').last().getAttribute('d'))!.match(/[a-z]/gi)!.join('').toUpperCase()).toBe('MLLLZ')
    expect(errors).toEqual([])
  }

  for (const [name, dialog, open] of [
    ['the source dialog', 'se-svg-source-editor-dialog', openSource],
    ['the question of New', 'se-plain-alert-dialog', (page: Page) => clickMenu(page, 'tool_clear')]
  ] as const) {
    test(`: Escape closes ${name}, and it goes on`, async ({ page }) => {
      await beginThree(page)
      await open(page)
      await expect(page.locator(dialog).locator('dialog'), 'the dialog is open').toHaveAttribute('open')
      const [begun, shown] = [await drawing(page), await aids(page)]
      expect(begun).toMatchObject({ path: 'MLL', steps: 0 })
      await page.keyboard.press('Escape')
      expect(await drawing(page), 'after Escape').toMatchObject({ path: 'MLL', mode: 'path', steps: 0 })
      await expect(page.locator(dialog).locator('dialog[open]'), 'the dialog').toHaveCount(0)
      expect(await aids(page), 'the line to the mouse and the points').toEqual(shown)
      await closePath(page)
    })
  }

  test(': Enter makes a new line in the source dialog, and it goes on', async ({ page }) => {
    await beginThree(page)
    const text = await openSource(page)
    await page.keyboard.press('Enter')
    expect(await drawing(page), 'after Enter').toEqual({ path: 'MLL', mode: 'path', steps: 0, lines: text.split('\n').length + 1 })
    await page.locator('#tool_source_cancel').click()
    await dialogBox(page).getByRole('button', { name: 'Throw away' }).click()
    await expect(page.locator('#svg_source_textarea')).toBeHidden()
    await closePath(page)
  })

  for (const [key, left] of [['Escape', { path: undefined, mode: 'path', steps: 0 }], ['Enter', { path: undefined, mode: 'pathedit', steps: 1 }]] as const) {
    test(`: ${key} ${key === 'Escape' ? 'drops' : 'finishes'} it when no dialog is open`, async ({ page }) => {
      await beginThree(page)
      await page.keyboard.press(key)
      expect(await drawing(page), `after ${key}`).toEqual({ ...left, lines: 1 })
      expect(await page.locator('#svgcontent path').count(), 'on the screen').toBe(key === 'Escape' ? 1 : 2)
      expect(errors).toEqual([])
    })
  }

  /** Types a number into the field, and leaves the keyboard there. */
  const typeInto = async (page: Page, id: 'zoom' | 'stroke_width', value: string) => {
    await page.locator(`#${id} input`).click({ clickCount: 3 })
    await page.keyboard.type(value)
  }

  for (const [id, value] of [['zoom', '150'], ['stroke_width', '7']] as const) {
    test(`: Enter and Escape in the field ${id} are for the field, and it goes on`, async ({ page }) => {
      await beginThree(page)
      await typeInto(page, id, value)
      await page.keyboard.press('Enter')
      expect(await drawing(page), 'after Enter').toMatchObject({ path: 'MLL', mode: 'path', steps: 0 })
      if (id === 'zoom') {
        await expect.poll(() => page.evaluate(() => window.svgEditor.svgCanvas.getZoom()),
          { message: 'HUNG: the zoom never changed', timeout: 120_000 }).toBe(1.5)
      }
      await page.keyboard.press('Escape')
      expect(await drawing(page), 'after Escape').toMatchObject({ path: 'MLL', mode: 'path', steps: 0 })
      // `clickOn` knows no zoom.
      await page.mouse.click(...await page.evaluate(([x, y]): [number, number] => {
        const at = new DOMPoint(x, y).matrixTransform(document.querySelector<SVGGElement>('#svgcontent .layer')!.getScreenCTM()!)
        return [at.x, at.y]
      }, FIRST))
      await waitForStep(page, 1)
      expect((await page.locator('#svgcontent path').last().getAttribute('d'))!.match(/[a-z]/gi)!.join('').toUpperCase()).toBe('MLLLZ')
      expect(errors).toEqual([])
    })
  }

  for (const [key, left] of [['Escape', { path: undefined, mode: 'path', steps: 0 }], ['Enter', { path: undefined, mode: 'pathedit', steps: 1 }]] as const) {
    test(`: ${key} ${key === 'Escape' ? 'drops' : 'finishes'} it when the line width was typed before`, async ({ page }) => {
      await page.locator('#tool_path').click()
      await typeInto(page, 'stroke_width', '7')
      for (const place of [FIRST, SECOND, THIRD]) await clickOn(page, place)
      expect(await page.locator('#svgcontent path').last().getAttribute('stroke-width'), 'it has the width').toBe('7')
      await page.keyboard.press(key)
      expect(await drawing(page), `after ${key}`).toMatchObject(left)
      expect(await page.locator('#svgcontent path').count(), 'on the screen').toBe(key === 'Escape' ? 1 : 2)
      expect(errors).toEqual([])
    })
  }

  const colorWindow = (page: Page) => page.locator('#fill_color se-gradient-editor')
  const cancelColor = (page: Page) => colorWindow(page).locator('se-color-picker .buttons button').nth(1)
  /** Where the keyboard is while the color window is open, and how it comes there. */
  const IN_COLOR_WINDOW: Record<string, (page: Page) => Promise<void>> = {
    'just opened': async () => {},
    'after a press on its colors': async (page) => { await colorWindow(page).locator('#map-slider').click() },
    'in its field for the color': async (page) => { await colorWindow(page).locator('#hex-input').click() },
    'on its Cancel button': async (page) => {
      await colorWindow(page).locator('#hex-input').click()
      for (const _ of [1, 2]) await page.keyboard.press('Tab')
      await expect(cancelColor(page)).toBeFocused()
    }
  }
  for (const [place, goThere] of Object.entries(IN_COLOR_WINDOW)) {
    for (const key of ['Escape', 'Enter']) {
      test(`: ${key} in the color window, ${place}, leaves it alone, and it goes on`, async ({ page }) => {
        await beginThree(page)
        await page.locator('#fill_color #picker').click()
        await expect(colorWindow(page)).toBeVisible()
        await goThere(page)
        await page.keyboard.press(key)
        expect(await drawing(page), `after ${key}`).toMatchObject({ path: 'MLL', mode: 'path', steps: 0 })
        if (key === 'Enter' && place === 'on its Cancel button') {
          await expect(colorWindow(page), 'the button does its work').toHaveCount(0)
        } else {
          await cancelColor(page).click()
        }
        // The window is closed: the next key is for the path again, and so is a click.
        await closePath(page)
      })
    }
  }

  for (const [key, left] of [['Escape', { path: undefined, mode: 'path', steps: 0 }], ['Enter', { path: undefined, mode: 'pathedit', steps: 1 }]] as const) {
    for (const [when, then] of [
      ['after a press on the drawing while the color window is open', async (page: Page) => { await clickOn(page, FOURTH) }],
      ['once the color window is closed', async (page: Page) => { await cancelColor(page).click() }],
      ['once a color is picked', async (page: Page) => { await colorWindow(page).locator('se-color-picker .buttons button').first().click() }]
    ] as const) {
      test(`: ${key} ${key === 'Escape' ? 'drops' : 'finishes'} it ${when}`, async ({ page }) => {
        await beginThree(page)
        await page.locator('#fill_color #picker').click()
        await expect(colorWindow(page)).toBeVisible()
        await then(page)
        await page.keyboard.press(key)
        expect(await drawing(page), `after ${key}`).toMatchObject(left)
        expect(errors).toEqual([])
      })
    }
  }

  for (const key of ['Escape', 'Enter']) {
    for (const [what, items] of [['as it is at first', 3], ['with something to paste', 2]] as const) {
      test(`: ${key} in the right-click menu, ${what}, leaves it alone, and it goes on`, async ({ page }) => {
        if (items === 2) {
          // The keys of the editor work once all extensions are there.
          await page.waitForFunction(() => window.svgEditor.extensionsAdded)
          await clickOn(page, [250, 180])
          await page.keyboard.press('Control+c')
        }
        await beginThree(page)
        await page.mouse.click(...await onScreen(page, [450, 300]), { button: 'right' })
        const menu = page.locator('#cmenu_canvas')
        await expect(menu).toBeVisible()
        await expect(menu.locator('a[aria-disabled="false"]')).toHaveCount(items)
        await page.keyboard.press(key)
        const isPasted = items === 2 && key === 'Enter'
        expect(await drawing(page), `after ${key}`).toMatchObject({ path: 'MLL', mode: 'path', steps: isPasted ? 1 : 0 })
        expect(await page.locator('#svgcontent rect').count(), 'the shapes').toBe(isPasted ? 3 : 2)
        if (key === 'Escape') await expect(menu, 'Escape closes it').toBeHidden()
        await clickOn(page, FIRST)
        await waitForStep(page, isPasted ? 2 : 1)
        await expect(menu, 'a press on the drawing closes it').toBeHidden()
        expect(errors).toEqual([])
      })
    }
  }

  test(': Escape closes the right-click menu, and Escape once more drops it', async ({ page }) => {
    await beginThree(page)
    await page.mouse.click(...await onScreen(page, [450, 300]), { button: 'right' })
    const menu = page.locator('#cmenu_canvas')
    await expect(menu).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(menu).toBeHidden()
    expect(await drawnPath(page), 'after the first').toBe('MLL')
    await page.keyboard.press('Escape')
    expect(await drawing(page), 'after the second').toMatchObject({ path: undefined, mode: 'path', steps: 0 })
    expect(errors).toEqual([])
  })

  for (const [name, id, open] of [
    ['of a layer', 'se-cmenu-layers-list', (page: Page) => page.locator('#layerlist td.layername').first().click({ button: 'right' })],
    ['of the button beside the layers', 'se-cmenu-layers-more', (page: Page) => page.locator('#layer_moreopts').click()]
  ] as const) {
    const showLayers = async (page: Page) => {
      await page.locator('div#sidepanel_handle').first().click()
      await expect(page.locator('#layer_new')).toBeVisible()
    }

    test(`: Escape closes the menu ${name} and leaves it alone, and it goes on`, async ({ page }) => {
      await showLayers(page)
      await beginThree(page)
      await open(page)
      const menu = page.locator(`#${id} #cmenu_layers`)
      await expect(menu).toBeVisible()
      await page.keyboard.press('Escape')
      expect(await drawing(page), 'after Escape').toMatchObject({ path: 'MLL', mode: 'path', steps: 0 })
      await expect(menu).toBeHidden()
      await clickOn(page, FIRST)
      await waitForStep(page, 1)
      expect(errors).toEqual([])
    })

    test(`: once the menu ${name} is closed, Escape drops it`, async ({ page }) => {
      await showLayers(page)
      await beginThree(page)
      await open(page)
      for (const _ of [1, 2]) await page.keyboard.press('Escape')
      expect(await drawing(page)).toMatchObject({ path: undefined, mode: 'path', steps: 0 })
      expect(errors).toEqual([])
    })

    test(`or another tool: Escape in the menu ${name} leaves the tool on`, async ({ page }) => {
      await showLayers(page)
      await page.locator('#tool_line').click()
      await open(page)
      await page.keyboard.press('Escape')
      await expect(page.locator(`#${id} #cmenu_layers`)).toBeHidden()
      expect(await page.evaluate(() => window.svgEditor.svgCanvas.getMode())).toBe('line')
    })
  }

  test(': Enter after a right click on a layer leaves it alone', async ({ page }) => {
    await page.locator('div#sidepanel_handle').first().click()
    await expect(page.locator('#layer_new')).toBeVisible()
    await beginThree(page)
    await page.locator('#layerlist td.layername').first().click({ button: 'right' })
    await expect(page.locator('#se-cmenu-layers-list #cmenu_layers')).toBeVisible()
    await page.keyboard.press('Enter')
    expect(await drawing(page)).toMatchObject({ path: 'MLL', mode: 'path', steps: 0 })
    expect(errors).toEqual([])
  })

  test('or a connector line that is begun is not in the source dialog, and after OK nothing of it is left', async ({ page }) => {
    await expect(page.locator('#tool_connect')).toBeAttached()
    await page.locator('#tool_connect').click()
    await clickOn(page, [250, 180])
    await page.mouse.move(...await onScreen(page, FIRST), { steps: 3 })
    await expect(page.locator('#svgcontent polyline'), 'the line is begun').toHaveCount(1)
    expect(await openSource(page)).not.toContain('<polyline')
    await page.locator('#tool_source_save').click()
    await expect(page.locator('#svg_source_textarea')).toBeHidden()
    expect(await page.locator('#svgcontent polyline').count(), 'on the screen').toBe(0)
    expect(await ASKS['getSvgString()']!(page), 'in the file').not.toContain('<polyline')
    expect(errors).toEqual([])
  })

  for (const place of ['the layer', 'an open group']) {
    test(`: in ${place}, is ended by Ctrl+S with a step, and the file has it`, async ({ page }) => {
      if (place === 'an open group') await enterGroup(page, 'a')
      await page.locator('#tool_path').click()
      for (const point of [FIRST, SECOND]) await clickOn(page, point)
      expect(await drawnPath(page), 'the path is begun').toBe('ML')
      const { text } = await saveFile(page, 'without file handles', '', () => page.keyboard.press('Control+s'))
      expect(text.match(/<path /g), 'the path of the file, and the drawn one').toHaveLength(2)
      expect(await page.locator('#svgcontent path').count(), 'on the screen').toBe(2)
      expect(await drawnPath(page)).toBeUndefined()
      expect(await aids(page)).toEqual([])
      expect((await look(page)).group).toBeUndefined()
      expect(await undoSize(page), 'undo steps').toBe(1)
      expect(errors).toEqual([])
    })
  }
})
