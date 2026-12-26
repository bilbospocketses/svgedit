import { test, expect } from './fixtures.js'
import { drawnColor, setSvgSource, visitAndApproveStorage, waitForExtensions } from './helpers.js'
import type { Page } from '@playwright/test'

// Inkscape writes one arrowhead that many lines share.

const GREEN = [0, 170, 0]
const line = (id: string, y: number, ref: string): string =>
  `<line id="${id}" x1="100" y1="${y}" x2="200" y2="${y}" stroke="#000000" stroke-width="4" marker-end="${ref}"/>`
const drawing = (ref: string): string => `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <marker id="arrow" markerWidth="5" markerHeight="5" refX="5" refY="5" viewBox="0 0 10 10">
      <rect width="10" height="10" fill="#00aa00"/>
    </marker>
  </defs>
  <g class="layer">
    <title>Layer 1</title>
    ${line('changed', 100, ref)}${line('other', 200, ref)}
    <rect id="changed_end" x="190" y="90" width="20" height="20" fill="none"/>
    <rect id="other_end" x="190" y="190" width="20" height="20" fill="none"/>
  </g>
</svg>`

const open = async (page: Page, ref: string): Promise<void> => {
  await visitAndApproveStorage(page)
  await waitForExtensions(page)
  await setSvgSource(page, drawing(ref))
  await expect(page.locator('#svgcontent #changed')).toHaveCount(1)
}

/** Selects a line and picks its end marker from the panel. The line then names the marker with the given id. */
const pickEndMarker = async (page: Page, id: string, choice: string, marker = `mkr_end_${id}`): Promise<void> => {
  await page.evaluate((id) => { window.svgEditor.svgCanvas.selectOnly([document.getElementById(id)!], true) }, id)
  await page.locator('#end_marker_list_opts').click()
  await page.locator(`#mkr_end_${choice}`).click()
  await expect.poll(() => page.locator(`#${id}`).getAttribute('marker-end'), { message: 'HUNG: the marker never changed', timeout: 120_000 })
    .toBe(choice === 'nomarker' ? null : `url(#${marker})`)
  // The selection's handles would cover the end of the line.
  await page.evaluate(() => { window.svgEditor.svgCanvas.clearSelection() })
}

const ends = async (page: Page): Promise<Record<string, number[]>> =>
  ({ changed: await drawnColor(page, '#changed_end'), other: await drawnColor(page, '#other_end') })

/** The kinds of marker the two lines point at. */
const kinds = (page: Page) => page.evaluate(() => ['changed', 'other'].map((id) => {
  const { svgCanvas } = window.svgEditor
  return svgCanvas.getRefElem(document.getElementById(id)!.getAttribute('marker-end'))?.getAttribute('se_type')
}))

test.describe('Changing the marker of a line that shares it', () => {
  for (const ref of ['url(#arrow)', "url('#arrow')"]) {
    for (const choice of ['box', 'nomarker']) {
      test(`${choice} for one line, named by ${ref}, leaves the arrowhead of the other`, async ({ page }) => {
        await open(page, ref)
        expect(await ends(page)).toEqual({ changed: GREEN, other: GREEN })
        await pickEndMarker(page, 'changed', choice)
        expect((await ends(page)).other).toEqual(GREEN)
      })
    }
  }

  for (const choice of ['box', 'nomarker']) {
    test(`undoing ${choice} brings back the arrowhead, also after a save, and redo takes it away`, async ({ page }) => {
      await open(page, 'url(#arrow)')
      await pickEndMarker(page, 'changed', choice)
      const changed = await ends(page)
      expect(changed.changed).not.toEqual(GREEN)
      await page.evaluate(() => window.svgEditor.svgCanvas.getSvgString())
      await page.locator('#tool_undo').click()
      // Without an undo step of its own, the click takes back the opening of the drawing instead.
      expect(await page.locator('#changed').count(), 'the drawing is still open').toBe(1)
      expect(await ends(page)).toEqual({ changed: GREEN, other: GREEN })
      await page.locator('#tool_redo').click()
      expect(await ends(page)).toEqual(changed)
    })
  }
})

test('changing the marker of one line leaves the marker another line got the same way, and undo restores the old one', async ({ page }) => {
  await open(page, '')
  await pickEndMarker(page, 'other', 'box')
  await pickEndMarker(page, 'changed', 'mcircle')
  expect(await kinds(page)).toEqual(['mcircle', 'box'])
  await pickEndMarker(page, 'changed', 'leftarrow', 'mkr_end_2_changed')
  expect(await kinds(page)).toEqual(['leftarrow', 'box'])
  await pickEndMarker(page, 'changed', 'nomarker')
  expect(await kinds(page)).toEqual([undefined, 'box'])
  await page.evaluate(() => window.svgEditor.svgCanvas.getSvgString())
  for (const kind of ['leftarrow', 'mcircle', undefined]) {
    await page.locator('#tool_undo').click()
    expect(await kinds(page)).toEqual([kind, 'box'])
  }
  for (const kind of ['mcircle', 'leftarrow', undefined]) {
    await page.locator('#tool_redo').click()
    expect(await kinds(page)).toEqual([kind, 'box'])
  }
})

test('undo after a save brings back the marker the line had before, and redo the new one', async ({ page }) => {
  await open(page, '')
  await pickEndMarker(page, 'changed', 'box')
  await pickEndMarker(page, 'changed', 'mcircle', 'mkr_end_2_changed')
  const save = () => page.evaluate(() => window.svgEditor.svgCanvas.getSvgString())
  const now = () => page.evaluate(() => ({
    named: document.getElementById('changed')!.getAttribute('marker-end'),
    markers: [...document.querySelectorAll('#svgcontent marker[se_type]')].map((marker) => [marker.id, marker.getAttribute('se_type')])
  }))
  const only = (id: string, kind: string) => ({ named: `url(#${id})`, markers: [[id, kind]] })

  expect(await save()).not.toContain('mkr_end_changed')
  expect(await now()).toEqual(only('mkr_end_2_changed', 'mcircle'))
  for (let round = 0; round < 2; round++) {
    await page.locator('#tool_undo').click()
    expect(await now()).toEqual(only('mkr_end_changed', 'box'))
    // The marker is drawn, not only named.
    expect((await ends(page)).changed).toEqual([0, 0, 0])
    expect(await save()).toContain('mkr_end_changed')
    await page.locator('#tool_redo').click()
    await save()
    expect(await now()).toEqual(only('mkr_end_2_changed', 'mcircle'))
  }
})

test.describe('The arrowhead of a line that has no color for a while', () => {
  const BETWEEN: Record<string, (page: Page) => Promise<unknown>> = {
    'a save': page => page.evaluate(() => window.svgEditor.svgCanvas.getSvgString()),
    'a look at the source': async (page) => {
      await page.locator('#tool_source').click()
      await expect(page.locator('#svg_source_textarea')).toBeVisible()
      await page.locator('#tool_source_cancel').click()
      await expect(page.locator('#svg_source_textarea')).toBeHidden()
    }
  }
  const setStroke = (page: Page, color: string) => page.evaluate((color) => {
    const { svgCanvas } = window.svgEditor
    svgCanvas.selectOnly([document.getElementById('changed')!], true)
    svgCanvas.setColor('stroke', color)
    svgCanvas.clearSelection()
  }, color)
  /** The end of the line with all of its arrowhead, as it is drawn. */
  const picture = async (page: Page) => {
    // Undo draws a box around the line, which would cover the arrowhead.
    await page.evaluate(() => { document.getElementById('selectorParentGroup')!.style.display = 'none' })
    const box = (await page.locator('#changed_end').boundingBox())!
    const clip = { x: Math.round(box.x) - 10, y: Math.round(box.y) - 10, width: 40, height: 40 }
    return (await page.screenshot({ clip })).toString('base64')
  }

  for (const [way, between] of Object.entries(BETWEEN)) {
    for (const kind of ['rightarrow', 'rightarrow_o']) {
      test(`comes back whole after ${way}: ${kind}`, async ({ page }) => {
        await open(page, '')
        await pickEndMarker(page, 'changed', kind)
        const start = await picture(page)
        await setStroke(page, '#0000ff')
        const blue = await picture(page)
        expect(blue).not.toBe(start)
        await page.locator('#tool_undo').click()
        expect(await picture(page), 'as at the start').toBe(start)

        await setStroke(page, 'none')
        await between(page)
        expect(await picture(page), 'without a color').not.toBe(start)
        await page.locator('#tool_undo').click()
        expect(await picture(page), 'undo').toBe(start)
        await setStroke(page, 'none')
        await between(page)
        await setStroke(page, '#0000ff')
        expect(await picture(page), 'another color').toBe(blue)

        await setSvgSource(page, await page.evaluate(() => window.svgEditor.svgCanvas.getSvgString()))
        await expect(page.locator('#svgcontent #changed')).toHaveCount(1)
        expect(await picture(page), 'the file').toBe(blue)
      })
    }
  }

  const move = (page: Page) => page.evaluate(() => {
    const { svgCanvas } = window.svgEditor
    svgCanvas.selectOnly([document.getElementById('changed')!], true)
    svgCanvas.moveSelectedElements(5, 0)
    svgCanvas.clearSelection()
  })

  for (const kind of ['rightarrow', 'rightarrow_o']) {
    test(`is not drawn after a save and a move: ${kind}`, async ({ page }) => {
      await open(page, '')
      await setStroke(page, 'none')
      const nothing = await picture(page)
      await page.locator('#tool_undo').click()
      await pickEndMarker(page, 'changed', kind)
      await setStroke(page, 'none')
      expect(await picture(page), 'without a color').toBe(nothing)
      const file = await page.evaluate(() => window.svgEditor.svgCanvas.getSvgString())
      await move(page)
      expect(await picture(page), 'moved').toBe(nothing)
      await setStroke(page, '#0000ff')
      expect(await picture(page), 'a color').not.toBe(nothing)
      await page.locator('#tool_undo').click()
      expect(await picture(page), 'the color undone').toBe(nothing)

      await setSvgSource(page, file)
      await expect(page.locator('#svgcontent #changed')).toHaveCount(1)
      await move(page)
      expect(await picture(page), 'the file, moved').toBe(nothing)
    })
  }

  test('looks as before when a line that never had a color gets one and undo takes it', async ({ page }) => {
    await open(page, '')
    await setSvgSource(page, drawing('').replaceAll(' stroke="#000000"', ''))
    await expect(page.locator('#svgcontent #changed:not([stroke])')).toHaveCount(1)
    await pickEndMarker(page, 'changed', 'rightarrow')
    const start = await picture(page)
    for (const color of ['#0000ff', 'none']) {
      await setStroke(page, color)
      expect(await picture(page), color).not.toBe(start)
    }
    await page.locator('#tool_undo').click()
    await page.locator('#tool_undo').click()
    expect(await picture(page), 'undo').toBe(start)
  })
})

// Copying a line in the editor and saving can leave two lines with a marker that is named for one of them.
test.describe('Changing the marker of a line when the shared one is named for a line', () => {
  // The marker is a square that reaches further from the line than the editor's box does, where the color is read.
  const shared = (owner: string): string => `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <marker id="mkr_end_${owner}" se_type="mcircle" markerWidth="5" markerHeight="5" refX="5" refY="5" viewBox="0 0 10 10">
      <rect width="10" height="10" fill="#00aa00"/>
    </marker>
  </defs>
  <g class="layer">
    <title>Layer 1</title>
    ${['changed', 'other'].map((id, i) => {
      const y = 100 * (i + 1)
      return `<line id="${id}" x1="100" y1="${y}" x2="200" y2="${y}" stroke="#00aa00" stroke-width="4" marker-end="url(#mkr_end_${owner})"/>` +
        `<rect id="${id}_end" x="190" y="${y - 19}" width="20" height="20" fill="none"/>`
    }).join('')}
  </g>
</svg>`

  for (const owner of ['changed', 'other']) {
    for (const [choice, kind] of [['box', 'box'], ['nomarker', undefined]] as const) {
      test(`${choice} for one line, marker named for the ${owner} one, leaves the other line as it was`, async ({ page }) => {
        const marker = owner === 'changed' ? 'mkr_end_2_changed' : 'mkr_end_changed'
        const markup = () => page.evaluate((owner) =>
          [`mkr_end_${owner}`, 'other'].map((id) => document.getElementById(id)?.outerHTML), owner)
        const save = () => page.evaluate(() => window.svgEditor.svgCanvas.getSvgString())
        await visitAndApproveStorage(page)
        await waitForExtensions(page)
        await setSvgSource(page, shared(owner))
        await expect(page.locator('#svgcontent #changed')).toHaveCount(1)
        expect(await ends(page)).toEqual({ changed: GREEN, other: GREEN })
        await save()
        const start = await markup()
        const expectState = async (label: string, kindNow: string | undefined): Promise<void> => {
          expect(await kinds(page), label).toEqual([kindNow, 'mcircle'])
          expect(await markup(), label).toEqual(start)
          expect((await ends(page)).other, label).toEqual(GREEN)
        }

        await pickEndMarker(page, 'changed', choice, marker)
        await expectState('changed', kind)
        expect((await ends(page)).changed).not.toEqual(GREEN)
        await save()
        await page.locator('#tool_undo').click()
        await expectState('undone', 'mcircle')
        expect((await ends(page)).changed).toEqual(GREEN)
        await save()
        await page.locator('#tool_redo').click()
        await expectState('redone', kind)

        await page.evaluate(() => { window.svgEditor.svgCanvas.selectOnly([document.getElementById('changed')!], true) })
        const x = () => page.locator('#changed').evaluate((line) => line.getBoundingClientRect().x)
        const before = await x()
        await page.keyboard.press('ArrowRight')
        await expect.poll(x, { message: 'HUNG: the line never moved', timeout: 120_000 }).toBeGreaterThan(before)
        await page.evaluate(() => { window.svgEditor.svgCanvas.clearSelection() })
        await expectState('moved', kind)

        // Each choice makes a new marker, and the ones before it stay until a save.
        const made = (owner === 'changed' ? 1 : 0) + (choice === 'box' ? 1 : 0) + 1
        await pickEndMarker(page, 'changed', 'leftarrow', made === 1 ? 'mkr_end_changed' : `mkr_end_${made}_changed`)
        await expectState('changed again', 'leftarrow')
        await pickEndMarker(page, 'changed', 'nomarker')
        await expectState('taken away', undefined)
        await save()
        await expect(page.locator('#svgcontent marker')).toHaveCount(1)
      })
    }

    test(`a new color for one line, marker named for the ${owner} one, leaves the other line as it was, in one undo step`, async ({ page }) => {
      const markup = () => page.evaluate((owner) =>
        [`mkr_end_${owner}`, 'other'].map((id) => document.getElementById(id)?.outerHTML), owner)
      const marker = () => page.locator('#changed').getAttribute('marker-end')
      const steps = () => page.evaluate(() => window.svgEditor.svgCanvas.undoMgr.getUndoStackSize())
      await visitAndApproveStorage(page)
      await waitForExtensions(page)
      await setSvgSource(page, shared(owner))
      await expect(page.locator('#svgcontent #changed')).toHaveCount(1)
      const [start, stepsBefore] = [await markup(), await steps()]
      await page.evaluate(() => {
        const { svgCanvas } = window.svgEditor
        svgCanvas.selectOnly([document.getElementById('changed')!], true)
        svgCanvas.setColor('stroke', '#0000ff')
        svgCanvas.clearSelection()
      })
      const own = `url(#mkr_end_${owner === 'changed' ? '2_' : ''}changed)`
      expect([await marker(), await markup(), await ends(page)]).toEqual([own, start, { changed: [0, 0, 255], other: GREEN }])
      expect(await steps()).toBe(stepsBefore + 1)
      await page.locator('#tool_undo').click()
      expect([await marker(), await markup(), await ends(page)]).toEqual([`url(#mkr_end_${owner})`, start, { changed: GREEN, other: GREEN }])
      await expect(page.locator('#svgcontent marker')).toHaveCount(1)
      await page.locator('#tool_redo').click()
      expect([await marker(), await markup(), await ends(page)]).toEqual([own, start, { changed: [0, 0, 255], other: GREEN }])
    })
  }
})

test.describe('Copies of lines with markers', () => {
  interface Line { id: string, marker: string | undefined, kind: string | null | undefined, color: string | null | undefined, stroke: string | null }
  /** Every line of the drawing, with the marker at its end. */
  const lines = (page: Page): Promise<Line[]> => page.evaluate(() =>
    [...document.querySelectorAll('#svgcontent .layer line')].map((line) => {
      const marker = window.svgEditor.svgCanvas.getRefElem(line.getAttribute('marker-end'))
      return {
        id: line.id, marker: marker?.id, kind: marker?.getAttribute('se_type'),
        color: marker?.lastElementChild?.getAttribute('stroke'), stroke: line.getAttribute('stroke')
      }
    }))
  const state = async (page: Page) => page.evaluate(() => {
    const { svgCanvas } = window.svgEditor
    return {
      steps: svgCanvas.undoMgr.getUndoStackSize(),
      markers: [...document.querySelectorAll('#svgcontent marker')].map(({ id }) => id).sort()
    }
  })
  const select = (page: Page, ids: string[]): Promise<void> => page.evaluate((ids) => {
    window.svgEditor.svgCanvas.selectOnly(ids.map((id) => document.getElementById(id)!), true)
  }, ids)
  const setStroke = async (page: Page, ids: string[], color: string): Promise<void> => {
    await select(page, ids)
    await page.evaluate((color) => { window.svgEditor.svgCanvas.setColor('stroke', color) }, color)
  }
  const WAYS: Record<string, (page: Page) => Promise<void>> = {
    pasted: (page) => page.evaluate(() => {
      const { svgCanvas } = window.svgEditor
      svgCanvas.copySelectedElements()
      svgCanvas.pasteElements('point', 300, 300)
    }),
    duplicated: async (page) => { await page.locator('#tool_clone:visible, #tool_clone_multi:visible').click() },
    'copied with their layer': (page) => page.evaluate(() => { window.svgEditor.svgCanvas.cloneLayer('Copy') })
  }

  const openTwo = async (page: Page): Promise<void> => {
    await open(page, '')
    await pickEndMarker(page, 'changed', 'box')
    await pickEndMarker(page, 'other', 'mcircle')
  }

  for (const [way, copy] of Object.entries(WAYS)) {
    for (const grouped of [false, true]) {
      test(`two lines${grouped ? ' in a group' : ''}, ${way}, each get a marker of their own, in one undo step`, async ({ page }) => {
        await openTwo(page)
        await select(page, ['changed', 'other'])
        if (grouped) await page.evaluate(() => { window.svgEditor.svgCanvas.groupSelectedElements() })
        const [before, linesBefore] = [await state(page), await lines(page)]
        await copy(page)
        const [after, all] = [await state(page), await lines(page)]
        expect(all).toHaveLength(4)
        for (const { id, marker } of all) expect(marker).toBe(`mkr_end_${id}`)
        const copies = all.filter(({ id }) => id !== 'changed' && id !== 'other')
        expect(copies.map(({ kind }) => kind).sort()).toEqual(['box', 'mcircle'])
        expect(after.steps).toBe(before.steps + 1)

        await page.locator('#tool_undo').click()
        expect([await state(page), await lines(page)]).toEqual([{ ...before, steps: before.steps }, linesBefore])
        await page.locator('#tool_redo').click()
        expect([await state(page), await lines(page)]).toEqual([after, all])

        await setStroke(page, ['changed'], '#0000ff')
        await pickEndMarker(page, 'other', 'leftarrow', 'mkr_end_2_other')
        const changed = await lines(page)
        expect(changed.filter(({ id }) => copies.some((line) => line.id === id))).toEqual(copies)
        expect(changed.find(({ id }) => id === 'changed')).toMatchObject({ color: '#0000ff', kind: 'box' })

        await page.evaluate(() => window.svgEditor.svgCanvas.getSvgString())
        expect(await lines(page)).toEqual(changed)
      })
    }
  }

  test('a copy keeps its color when the original changed after the copying, and undoing the paste leaves the original', async ({ page }) => {
    await openTwo(page)
    await select(page, ['changed', 'other'])
    await page.evaluate(() => { window.svgEditor.svgCanvas.copySelectedElements() })
    await setStroke(page, ['changed'], '#0000ff')
    const before = await lines(page)
    await page.evaluate(() => { window.svgEditor.svgCanvas.pasteElements('in_place') })
    const all = await lines(page)
    for (const { color, stroke } of all) expect(color).toBe(stroke)
    expect(all.map(({ color }) => color).sort()).toEqual(['#000000', '#000000', '#000000', '#0000ff'])
    await page.locator('#tool_undo').click()
    expect(await lines(page)).toEqual(before)
  })

  for (const [choice, kind] of [['leftarrow', 'leftarrow'], ['nomarker', undefined]] as const) {
    test(`a copy keeps the marker it had when the original got ${choice} after the copying`, async ({ page }) => {
      await openTwo(page)
      await select(page, ['changed'])
      await page.evaluate(() => { window.svgEditor.svgCanvas.copySelectedElements() })
      await page.locator('#end_marker_list_opts').click()
      await page.locator(`#mkr_end_${choice}`).click()
      const kindOf = async (id: string) => (await lines(page)).find((line) => line.id === id)?.kind
      await expect.poll(() => kindOf('changed'), { message: 'HUNG: the marker never changed', timeout: 120_000 }).toBe(kind)
      await page.evaluate(() => { window.svgEditor.svgCanvas.pasteElements('in_place') })
      const all = await lines(page)
      const pasted = all.find(({ id }) => id !== 'changed' && id !== 'other')!
      expect(pasted).toMatchObject({ kind: 'box', marker: `mkr_end_${pasted.id}` })
      expect([await kindOf('changed'), await kindOf('other')]).toEqual([kind, 'mcircle'])
      await page.evaluate(() => window.svgEditor.svgCanvas.getSvgString())
      expect(await lines(page)).toEqual(all)
      expect((await state(page)).markers).toHaveLength(kind ? 3 : 2)
    })
  }

  for (const choice of [undefined, 'mcircle']) {
    test(`a copy keeps the marker it had when undo took it from the original, which then got ${choice ?? 'no other'}`, async ({ page }) => {
      await open(page, '')
      await pickEndMarker(page, 'changed', 'box')
      await select(page, ['changed'])
      await page.evaluate(() => { window.svgEditor.svgCanvas.copySelectedElements() })
      await page.locator('#tool_undo').click()
      const kindOf = async (id: string) => (await lines(page)).find((line) => line.id === id)?.kind
      expect(await kindOf('changed')).toBeUndefined()
      if (choice) {
        await select(page, ['changed'])
        await page.locator('#end_marker_list_opts').click()
        await page.locator(`#mkr_end_${choice}`).click()
        await expect.poll(() => kindOf('changed'), { message: 'HUNG: the marker never changed', timeout: 120_000 }).toBe(choice)
      }
      await page.evaluate(() => { window.svgEditor.svgCanvas.pasteElements('in_place') })
      const all = await lines(page)
      const pasted = all.find(({ id }) => id !== 'changed' && id !== 'other')!
      expect(pasted).toMatchObject({ kind: 'box', marker: `mkr_end_${pasted.id}` })
      expect(await kindOf('changed')).toBe(choice)
      await page.evaluate(() => window.svgEditor.svgCanvas.getSvgString())
      expect(await lines(page)).toEqual(all)
    })
  }

  test('a new color for several lines reaches the marker of each', async ({ page }) => {
    await openTwo(page)
    await setStroke(page, ['changed', 'other'], '#0000ff')
    expect((await lines(page)).map(({ color }) => color)).toEqual(['#0000ff', '#0000ff'])
    await page.locator('#tool_undo').click()
    expect((await lines(page)).map(({ color }) => color)).toEqual(['#000000', '#000000'])
  })

  const clickLine = async (page: Page, id: string): Promise<void> => {
    const { x, y } = await page.locator(`#${id}`).evaluate((line) => {
      const box = line.getBoundingClientRect()
      return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
    })
    await page.mouse.click(x, y)
  }
  /** Takes the style of one element with the eyedropper, and clicks a line with it. */
  const pickStyle = async (page: Page, from: string, to: string): Promise<void> => {
    await select(page, [from])
    await page.locator('#tool_eyedropper').click()
    await clickLine(page, to)
  }

  test('the eyedropper colors the marker of a line with the line, in one undo step', async ({ page }) => {
    await openTwo(page)
    await setStroke(page, ['other'], '#0000ff')
    const [before, { steps }] = [await lines(page), await state(page)]
    await pickStyle(page, 'other', 'changed')
    const after = [{ ...before[0], color: '#0000ff', stroke: '#0000ff' }, before[1]]
    expect(await lines(page)).toEqual(after)
    expect((await state(page)).steps).toBe(steps + 1)
    await page.locator('#tool_undo').click()
    expect(await lines(page)).toEqual(before)
    await page.locator('#tool_redo').click()
    expect(await lines(page)).toEqual(after)
  })

  test('the eyedropper leaves nothing selected when nothing was, and its change counts as unsaved', async ({ page }) => {
    await openTwo(page)
    await setStroke(page, ['other'], '#0000ff')
    await page.evaluate(() => {
      window.svgEditor.svgCanvas.clearSelection()
      window.svgEditor.showSaveWarning = false
    })
    await page.locator('#tool_eyedropper').click()
    // The first click takes the style, the next one gives it.
    await clickLine(page, 'other')
    await clickLine(page, 'changed')
    expect((await lines(page)).map(({ color }) => color)).toEqual(['#0000ff', '#0000ff'])
    expect(await page.evaluate(() => window.svgEditor.showSaveWarning)).toBe(true)
    expect(await page.evaluate(() => window.svgEditor.selectedElement?.id)).toBeUndefined()
    await expect(page.locator('#marker_panel')).toBeHidden()
    await expect(page.locator('.selected_panel').first()).toBeHidden()
  })

  test('the panel for several shapes stays when the eyedropper changes another one, and when they move', async ({ page }) => {
    await visitAndApproveStorage(page)
    await waitForExtensions(page)
    await page.evaluate(() => { window.svgEditor.setConfig({ gridSnapping: false }) })
    await setSvgSource(page, '<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg"><g class="layer"><title>Layer 1</title>' +
      ['a', 'b', 'c', 'd'].map((id, i) => `<rect id="${id}" x="${100 * i + 50}" y="200" width="50" height="50" fill="#ff0000" stroke="#0000ff"/>`).join('') +
      '</g></svg>')
    await expect(page.locator('#svgcontent #d')).toHaveCount(1)
    const held = () => page.evaluate(() => {
      const { selectedElement, multiselected, svgCanvas } = window.svgEditor
      return { held: selectedElement?.id, multiselected, selected: svgCanvas.getSelectedElements().map((elem) => elem?.id).sort() }
    })
    const expectSeveral = async (label: string) => {
      expect(await held(), label).toEqual({ held: undefined, multiselected: true, selected: ['a', 'b', 'c'] })
      await expect(page.locator('.multiselected_panel').first(), label).toBeVisible()
      await expect(page.locator('#rect_panel, .rect_panel').first(), label).toBeHidden()
    }
    // The eyedropper takes the style of one shape, and gives it to the next one that is clicked.
    await select(page, ['a'])
    await page.evaluate(() => { window.svgEditor.svgCanvas.setMode('eyedropper') })
    await select(page, ['a', 'b', 'c'])
    await expectSeveral('selected')
    await clickLine(page, 'd')
    await expectSeveral('the eyedropper on another one')
    await page.locator('#tool_select').click()
    await select(page, ['a', 'b', 'c'])
    await page.keyboard.press('ArrowRight')
    await expect(page.locator('#svgcontent #a')).toHaveAttribute('x', '51')
    await expectSeveral('moved')

    await select(page, ['b'])
    await page.keyboard.press('ArrowRight')
    await expect(page.locator('#svgcontent #b')).toHaveAttribute('x', '152')
    expect(await held(), 'one').toEqual({ held: 'b', multiselected: false, selected: ['b'] })
    await page.evaluate(() => { window.svgEditor.svgCanvas.clearSelection() })
    await page.locator('#tool_undo').click()
    expect((await held()).selected, 'none').toEqual([])
  })

  for (const [kind, isOpen] of [['box', false], ['box_o', true]] as const) {
    test(`an arrowhead has its color again when its line does: ${kind}`, async ({ page }) => {
      await open(page, '')
      await pickEndMarker(page, 'changed', kind)
      const colors = () => page.evaluate(() => {
        const marker = window.svgEditor.svgCanvas.getRefElem(document.getElementById('changed')!.getAttribute('marker-end'))!
        return ['fill', 'stroke'].map((name) => marker.lastElementChild!.getAttribute(name))
      })
      const wanted = (color: string) => [isOpen ? 'none' : color, color]
      expect(await colors()).toEqual(wanted('#000000'))
      await setStroke(page, ['changed'], 'none')
      expect(await colors()).toEqual(['none', 'none'])
      await page.locator('#tool_undo').click()
      expect(await colors(), 'undone').toEqual(wanted('#000000'))
      await page.locator('#tool_redo').click()
      await setStroke(page, ['changed'], '#0000ff')
      expect(await colors(), 'another color').toEqual(wanted('#0000ff'))
    })
  }

  test('the eyedropper leaves the marker another line uses too', async ({ page }) => {
    await visitAndApproveStorage(page)
    await waitForExtensions(page)
    await setSvgSource(page, drawing('url(#mkr_end_changed)')
      .replace('<marker id="arrow"', '<marker id="mkr_end_changed" se_type="box"').replaceAll('fill="#00aa00"', 'fill="#000000" stroke="#000000"')
      .replace('<rect id="changed_end"', '<rect id="source" x="300" y="100" width="50" height="50" fill="#ffffff" stroke="#0000ff"/><rect id="changed_end"'))
    await expect(page.locator('#svgcontent #changed')).toHaveCount(1)
    const [before, { steps }] = [await lines(page), await state(page)]
    expect(before.map(({ marker }) => marker)).toEqual(['mkr_end_changed', 'mkr_end_changed'])
    await pickStyle(page, 'source', 'changed')
    const after = [{ ...before[0], marker: 'mkr_end_2_changed', color: '#0000ff', stroke: '#0000ff' }, before[1]]
    expect(await lines(page)).toEqual(after)
    expect((await state(page)).steps).toBe(steps + 1)
    await page.locator('#tool_undo').click()
    expect(await lines(page)).toEqual(before)
    await page.locator('#tool_redo').click()
    expect(await lines(page)).toEqual(after)
  })

  test('a line that shares the marker of one with a longer id gets its own when it changes', async ({ page }) => {
    await visitAndApproveStorage(page)
    await waitForExtensions(page)
    await setSvgSource(page, drawing('url(#mkr_end_xb)')
      .replace('<marker id="arrow"', '<marker id="mkr_end_xb" se_type="box"').replaceAll('fill="#00aa00"', 'fill="#000000" stroke="#000000"')
      .replace('id="changed"', 'id="b"').replace('id="other"', 'id="xb"'))
    await expect(page.locator('#svgcontent #xb')).toHaveCount(1)
    const before = await lines(page)
    expect(before.map(({ marker }) => marker)).toEqual(['mkr_end_xb', 'mkr_end_xb'])
    const { steps } = await state(page)
    await setStroke(page, ['b'], '#0000ff')
    expect(await lines(page)).toEqual([
      { id: 'b', marker: 'mkr_end_b', kind: 'box', color: '#0000ff', stroke: '#0000ff' }, before[1]
    ])
    expect((await state(page)).steps).toBe(steps + 1)
    await page.locator('#tool_undo').click()
    expect(await lines(page)).toEqual(before)
  })
})
