// tests/e2e/embed-events.spec.js
import { expect, type Page, test } from '@playwright/test'
import { openEmbedHost, getLog } from './embed-helpers.js'

// Number of CHANGE lines in the host fixture's log. The fixture's own 'change'
// listener appends one per delivered event, in the same dispatch that runs every
// other 'change' handler, so a new CHANGE line means all handlers for it have run.
const changeCount = (page: Page): Promise<number> =>
  page.evaluate(() => (window.__getLog().match(/^CHANGE$/gm) ?? []).length)

test.describe('embed: events', () => {
  test('ready event fires', async ({ page }) => {
    await openEmbedHost(page)
    expect(await getLog(page)).toMatch(/READY/)
  })

  test('change event fires after content modification', async ({ page }) => {
    await openEmbedHost(page)
    await page.evaluate(() =>
      window.__svgeditEmbed.editor.loadFromString!('<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>')
    )
    await page.waitForFunction(() => window.__getLog().includes('CHANGE'))
  })

  test('selection-changed fires when something is selected', async ({ page }) => {
    await openEmbedHost(page)
    // loadFromString resolves only after the editor has loaded the document (the
    // server replies after the synchronous load), so nothing is left pending here.
    await page.evaluate(() =>
      window.__svgeditEmbed.editor.loadFromString!('<svg xmlns="http://www.w3.org/2000/svg"><rect id="r" x="0" y="0" width="10" height="10"/></svg>')
    )
    await page.evaluate(() => window.__svgeditEmbed.editor.selectAllInCurrentLayer!())
    // The load itself clears the selection and logs SELECTION {"count":0,...}, so wait
    // for the line that names the selected rect.
    await page.waitForFunction(() => window.__getLog().includes('SELECTION {"count":1,"ids":["r"]}'))
  })

  test('once subscription fires exactly once', async ({ page }) => {
    await openEmbedHost(page)
    await page.evaluate(() => {
      window.__onceCount = 0
      window.__svgeditEmbed.once('change', () => { window.__onceCount += 1 })
    })
    // The editor debounces 'change' (200 ms), so each load waits for its own CHANGE
    // to reach the host before the next load: two separate events, never one
    // coalesced emit.
    const before = await changeCount(page)
    await page.evaluate(() =>
      window.__svgeditEmbed.editor.loadFromString!('<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>')
    )
    // timing: allow -- expect timeout is 120 s in playwright.config.mjs
    await expect.poll(() => changeCount(page)).toBeGreaterThanOrEqual(before + 1)
    const afterFirst = await changeCount(page)
    await page.evaluate(() =>
      window.__svgeditEmbed.editor.loadFromString!('<svg xmlns="http://www.w3.org/2000/svg"><circle r="5"/></svg>')
    )
    // Once the second CHANGE is logged, every handler for it has run: a once
    // handler that was not removed would have counted it.
    // timing: allow -- expect timeout is 120 s in playwright.config.mjs
    await expect.poll(() => changeCount(page)).toBeGreaterThanOrEqual(afterFirst + 1)
    expect(await page.evaluate(() => window.__onceCount)).toBe(1)
  })

  test('off removes subscription', async ({ page }) => {
    await openEmbedHost(page)
    await page.evaluate(() => {
      window.__offCount = 0
      const handler = () => { window.__offCount += 1 }
      window.__svgeditEmbed.on('change', handler)
      window.__svgeditEmbed.off('change', handler)
    })
    const before = await changeCount(page)
    await page.evaluate(() =>
      window.__svgeditEmbed.editor.loadFromString!('<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>')
    )
    // The CHANGE is delivered: a handler still subscribed would have run with it.
    // timing: allow -- expect timeout is 120 s in playwright.config.mjs
    await expect.poll(() => changeCount(page)).toBeGreaterThanOrEqual(before + 1)
    expect(await page.evaluate(() => window.__offCount)).toBe(0)
  })

  // v1.1 (PR-B audit #1): group/move lifecycle events. Verifies the embed channel mirrors
  // the new svgCanvas event-bus events that replaced ext-connector's monkey-patching.
  //
  // svgCanvas emits these events synchronously inside the call, before the server posts
  // the call's reply, and postMessage keeps their order, so once the awaited call settles
  // the events are already in the host log.

  test('change fires once for each drag of a shape', async ({ page }) => {
    await openEmbedHost(page)
    await page.evaluate(() => window.__svgeditEmbed.editor.loadFromString!(
      '<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg"><rect id="r" x="200" y="150" width="80" height="60"/></svg>'
    ))
    // timing: allow -- expect timeout is 120 s in playwright.config.mjs
    await expect.poll(() => changeCount(page)).toBeGreaterThan(0)
    const start = await changeCount(page)
    // The question about storing things lies over the drawing.
    const editor = page.frameLocator('#svge')
    await editor.locator('se-storage-dialog').locator('button#storage_ok').click()
    const shape = editor.locator('#r')
    for (const drags of [1, 2, 3]) {
      const { x: left, y: top, width, height } = (await shape.boundingBox())!
      const [x, y] = [left + width / 2, top + height / 2]
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + 20, y + 10, { steps: 3 })
      await page.mouse.move(x + 40, y + 20, { steps: 3 })
      await page.mouse.up()
      // The editor holds 'change' back for 200 ms, so a second one for this drag would be here before the
      // one of the next drag.
      // timing: allow -- expect timeout is 120 s in playwright.config.mjs
      await expect.poll(() => changeCount(page), { message: 'HUNG: the host hears of no change', timeout: 120_000 }).toBe(start + drags)
    }
  })

  test('change fires once when a connector line is drawn anew between its shapes, and not when it lies there already', async ({ page }) => {
    await openEmbedHost(page)
    await page.evaluate(() => window.__svgeditEmbed.editor.loadFromString!(
      `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg" xmlns:se="http://svg-edit.googlecode.com">
        <rect id="a" x="40" y="140" width="60" height="40"/><rect id="b" x="300" y="300" width="60" height="40"/><rect id="c" x="440" y="160" width="60" height="40"/>
        <polyline id="conn_1" points="130,120 200,110 290,250" fill="none" stroke="#000000" stroke-width="8" se:connector="a b"/></svg>`
    ))
    // timing: allow -- expect timeout is 120 s in playwright.config.mjs
    await expect.poll(() => changeCount(page)).toBeGreaterThan(0)
    const start = await changeCount(page)
    const editor = page.frameLocator('#svge')
    await editor.locator('se-storage-dialog').locator('button#storage_ok').click()
    /** Pulls at a place of the drawing and lets go 30 px further on. */
    const pullFrom = async ([x, y]: readonly [number, number]) => {
      const onPage = async () => {
        const box = (await editor.locator('#c').boundingBox())!
        return [box.x - 440 + x, box.y - 160 + y] as const
      }
      await page.mouse.click(...await onPage())
      // The panel for what is selected can move the canvas.
      const [left, top] = await onPage()
      await page.mouse.move(left, top)
      await page.mouse.down()
      await page.mouse.move(left + 30, top + 30, { steps: 4 })
      await page.mouse.up()
    }
    const message = 'HUNG: the host hears of no change'
    await pullFrom([200, 111])
    await expect.poll(() => changeCount(page), { message, timeout: 120_000 }).toBe(start + 1)
    // Its middle is halfway between the shapes now. The editor holds 'change' back for 200 ms, so one for this
    // drag would be here before that of the next one.
    await pullFrom([200, 240])
    expect(await editor.locator('body').evaluate(() => window.svgEditor.svgCanvas.getSelectedElements()[0]?.id)).toBe('conn_1')
    await pullFrom([470, 180])
    await expect.poll(() => changeCount(page), { message, timeout: 120_000 }).toBe(start + 2)
  })

  // Each length is well above the text's own. In a short one the letters lie on top of each other, and how wide
  // that looks depends on the font more than on the number.
  const TYPED = {
    tool_letter_spacing: ['12', '14', '16'],
    tool_word_spacing: ['12', '14', '16'],
    tool_text_length: ['320', '360', '400']
  }
  for (const [field, numbers] of Object.entries(TYPED)) {
    test(`change fires once for a number typed into ${field}, and not for each letter`, async ({ page }) => {
      await openEmbedHost(page)
      await page.evaluate(() => window.__svgeditEmbed.editor.loadFromString!(
        '<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg"><text id="t" x="100" y="150" font-size="24" text-anchor="start">Some more words</text></svg>'
      ))
      // timing: allow -- expect timeout is 120 s in playwright.config.mjs
      await expect.poll(() => changeCount(page)).toBeGreaterThan(0)
      const editor = page.frameLocator('#svge')
      await editor.locator('se-storage-dialog').locator('button#storage_ok').click()
      await editor.locator('#t').click()
      const input = editor.locator(`#${field}`).locator('input')
      // Each 'change' comes from a `changed` of the canvas, which is counted here at once, without a wait.
      const told = await editor.locator('body').evaluateHandle(() => {
        const count = { changed: 0 }
        const { svgCanvas } = window.svgEditor
        const previous = svgCanvas.bind('changed', (...args: unknown[]) => {
          count.changed++
          return previous?.(...args)
        })
        return count
      })
      const changed = () => told.evaluate(({ changed }) => changed)
      const widths = async () => {
        const [text, frame] = await Promise.all(['#t', '#selectedBox0'].map(async id => (await editor.locator(id).boundingBox())!.width))
        return { text: text!, margin: frame! - text! }
      }
      const start = await changeCount(page)
      for (const [entries, number] of numbers.entries()) {
        const key = entries === 1 ? 'Tab' : 'Enter'
        await input.click({ clickCount: 3 })
        const before = await widths()
        for (const letter of number) {
          await page.keyboard.type(letter)
          expect(await changed(), `after the ${letter} of ${number}`).toBe(entries)
        }
        expect((await widths()).text, 'the text shows the number').not.toBeCloseTo(before.text, 0)
        await expect.poll(async () => Math.abs((await widths()).margin - before.margin),
          { message: 'HUNG: the frame does not follow the text', timeout: 120_000 }).toBeLessThan(1)
        await page.keyboard.press(key)
        expect(await changed(), key).toBe(entries + 1)
        // The editor holds 'change' back for 200 ms. One too many would be here before that of the next entry.
        await expect.poll(() => changeCount(page), { message: 'HUNG: the host hears of no change', timeout: 120_000 }).toBe(start + entries + 1)
        // Its own number typed again, and the field only entered and left.
        await input.click({ clickCount: 3 })
        await page.keyboard.type(number)
        await page.keyboard.press(key)
        await input.click()
        await page.keyboard.press('Tab')
        expect(await changed(), 'an entry that changes nothing').toBe(entries + 1)
      }
    })
  }

  test('before-group + after-group fire around groupSelectedElements', async ({ page }) => {
    await openEmbedHost(page)
    await page.evaluate(async () => {
      await window.__svgeditEmbed.editor.loadFromString!(
        '<svg xmlns="http://www.w3.org/2000/svg"><rect id="r1" x="0" y="0" width="10" height="10"/><rect id="r2" x="20" y="0" width="10" height="10"/></svg>'
      )
      await window.__svgeditEmbed.editor.selectAllInCurrentLayer!()
      window.__clearLog()
      await window.__svgeditEmbed.editor.groupSelectedElements!()
    })
    const log = await page.evaluate(() => window.__getLog())
    expect(log).toMatch(/BEFORE-GROUP/)
    expect(log).toMatch(/AFTER-GROUP/)
    expect(log.indexOf('BEFORE-GROUP')).toBeLessThan(log.indexOf('AFTER-GROUP'))
  })

  test('before-move + after-move fire around moveSelectedElements', async ({ page }) => {
    await openEmbedHost(page)
    await page.evaluate(async () => {
      await window.__svgeditEmbed.editor.loadFromString!(
        '<svg xmlns="http://www.w3.org/2000/svg"><rect id="r1" x="0" y="0" width="10" height="10"/></svg>'
      )
      await window.__svgeditEmbed.editor.selectAllInCurrentLayer!()
      window.__clearLog()
      // moveSelectedElements with a non-empty selection returns a BatchCommand whose
      // subcommands hold Element refs (SVGRectElement etc.). The embed serializer leaves
      // class instances as-is, and postMessage's structured clone rejects them, so the
      // call rejects with an error reply. The events STILL fire (svgCanvas runs
      // synchronously to completion before the reply is constructed), so the test
      // asserts the log, and waits for the error reply only as the sign that the call
      // has finished. BatchCommand serialization across the embed boundary is a real
      // but separate gap; flagged as a post-v1.2 follow-up.
      await window.__svgeditEmbed.editor.moveSelectedElements!(5, 5, false).catch(() => {})
    })
    const log = await page.evaluate(() => window.__getLog())
    expect(log).toMatch(/BEFORE-MOVE/)
    expect(log).toMatch(/AFTER-MOVE/)
    expect(log.indexOf('BEFORE-MOVE')).toBeLessThan(log.indexOf('AFTER-MOVE'))
  })

  test('after-move fires even when no command is produced (empty selection)', async ({ page }) => {
    await openEmbedHost(page)
    await page.evaluate(async () => {
      await window.__svgeditEmbed.editor.clearSelection!()
      window.__clearLog()
      // Empty selection → moveSelectedElements returns undefined (serializable). No catch needed.
      await window.__svgeditEmbed.editor.moveSelectedElements!(1, 1, false)
    })
    const log = await page.evaluate(() => window.__getLog())
    expect(log).toMatch(/BEFORE-MOVE/)
    expect(log).toMatch(/AFTER-MOVE/)
  })
})
