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

/** Selects a line and picks its end marker from the panel. */
const pickEndMarker = async (page: Page, id: string, choice: string): Promise<void> => {
  await page.evaluate((id) => { window.svgEditor.svgCanvas.selectOnly([document.getElementById(id)!], true) }, id)
  await page.locator('#end_marker_list_opts').click()
  await page.locator(`#mkr_end_${choice}`).click()
  await expect.poll(() => page.locator(`#${id}`).getAttribute('marker-end'), { message: 'HUNG: the marker never changed', timeout: 120_000 })
    .toBe(choice === 'nomarker' ? null : `url(#mkr_end_${id})`)
  // The selection's handles would cover the end of the line.
  await page.evaluate(() => { window.svgEditor.svgCanvas.clearSelection() })
}

const ends = async (page: Page): Promise<Record<string, number[]>> =>
  ({ changed: await drawnColor(page, '#changed_end'), other: await drawnColor(page, '#other_end') })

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
  /** The kinds of marker the two lines point at. */
  const kinds = () => page.evaluate(() => ['changed', 'other'].map((id) => {
    const { svgCanvas } = window.svgEditor
    return svgCanvas.getRefElem(document.getElementById(id)!.getAttribute('marker-end'))?.getAttribute('se_type')
  }))
  expect(await kinds()).toEqual(['mcircle', 'box'])
  await pickEndMarker(page, 'changed', 'leftarrow')
  expect(await kinds()).toEqual(['leftarrow', 'box'])
  await pickEndMarker(page, 'changed', 'nomarker')
  expect(await kinds()).toEqual([undefined, 'box'])
  await page.evaluate(() => window.svgEditor.svgCanvas.getSvgString())
  for (const kind of ['leftarrow', 'mcircle', undefined]) {
    await page.locator('#tool_undo').click()
    expect(await kinds()).toEqual([kind, 'box'])
  }
  for (const kind of ['mcircle', 'leftarrow', undefined]) {
    await page.locator('#tool_redo').click()
    expect(await kinds()).toEqual([kind, 'box'])
  }
})
