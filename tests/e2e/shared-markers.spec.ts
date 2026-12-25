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
  await pickEndMarker(page, 'changed', 'leftarrow')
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

        await pickEndMarker(page, 'changed', 'leftarrow', marker)
        await expectState('changed again', 'leftarrow')
        await pickEndMarker(page, 'changed', 'nomarker')
        await expectState('taken away', undefined)
        await expect(page.locator('#svgcontent marker')).toHaveCount(1)
      })
    }
  }
})
