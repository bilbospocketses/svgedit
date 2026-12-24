import { test, expect } from './fixtures.js'
import { setSvgSource, visitAndApproveStorage } from './helpers.js'
import type { Locator } from '@playwright/test'

const SOURCE = `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="g" x1="0.25" y1="0.25" x2="0.75" y2="0.75" spreadMethod="pad">
      <stop offset="0" stop-color="#ff0000" stop-opacity="1"/>
      <stop offset="1" stop-color="#0000ff" stop-opacity="1"/>
    </linearGradient>
  </defs>
  <g class="layer">
    <title>Layer 1</title>
    <rect id="r" x="100" y="100" width="100" height="100" fill="url(#g)"/>
  </g>
</svg>`

const center = async (target: Locator): Promise<{ x: number, y: number }> => {
  const box = (await target.boundingBox())!
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

test.describe('Dragging in the gradient editor', () => {
  test.beforeEach(async ({ page }) => {
    await visitAndApproveStorage(page)
    await setSvgSource(page, SOURCE)
    await page.evaluate(() => {
      window.svgEditor.svgCanvas.selectOnly([document.getElementById('r')!], true)
    })
    await page.locator('#fill_color #picker').click()
    await expect(page.locator('se-gradient-editor .coord-marker')).toHaveCount(2)
  })

  test('OK applies the position where the marker was released', async ({ page }) => {
    const { x, y } = await center(page.locator('se-gradient-editor .coord-marker').first())
    const area = (await page.locator('se-gradient-editor .grad-container').boundingBox())!
    await page.mouse.move(x, y)
    await page.mouse.down()
    await page.mouse.move(x + 64, y + 32, { steps: 20 })
    await page.mouse.up()
    await page.locator('se-gradient-editor .buttons input').first().click()

    const applied = await page.evaluate(() => {
      const id = document.getElementById('r')!.getAttribute('fill')!.slice(5, -1)
      const grad = document.getElementById(id)!
      return { x1: Number(grad.getAttribute('x1')), y1: Number(grad.getAttribute('y1')) }
    })
    // The editor area is 256 px wide and stands for 0 to 1.
    expect(applied.x1).toBeCloseTo((x + 64 - area.x) / 256, 2)
    expect(applied.y1).toBeCloseTo((y + 32 - area.y) / 256, 2)
  })

  test('several moves inside one frame draw once', async ({ page }) => {
    const counts = await page.evaluate(async () => {
      const editor = document.querySelector('#fill_color')!.shadowRoot!.querySelector('se-gradient-editor')!
      const target = editor as unknown as { render: () => unknown, updateComplete: Promise<unknown> }
      let renders = 0
      const { render } = target
      target.render = function () { renders++; return render.call(target) }
      const marker = editor.shadowRoot!.querySelector<HTMLElement>('.coord-marker')!
      // A made-up pointer id cannot be captured.
      marker.setPointerCapture = marker.releasePointerCapture = () => {}
      const { left, top } = marker.getBoundingClientRect()
      const fire = (type: string, dx: number): void => {
        marker.dispatchEvent(new PointerEvent(type, { pointerId: 99, bubbles: true, clientX: left + dx, clientY: top }))
      }
      const frame = () => new Promise(requestAnimationFrame)
      await frame()
      fire('pointerdown', 0)
      for (let i = 1; i <= 10; i++) {
        fire('pointermove', i)
        await new Promise<void>((resolve) => { queueMicrotask(resolve) })
        await Promise.resolve()
      }
      const beforeFrame = renders
      fire('pointerup', 10)
      await target.updateComplete
      return { beforeFrame, afterFrame: renders }
    })
    expect(counts).toEqual({ beforeFrame: 0, afterFrame: 1 })
  })
})
