import { expect, type Page } from '@playwright/test'

export async function visitAndApproveStorage (page: Page) {
  await page.goto('about:blank')
  await page.context().clearCookies()
  await page.goto('/index.html')
  await page.evaluate(() => {
    localStorage.clear()
    sessionStorage.clear()
  })
  await page.reload()
  // Cookies and storage are cleared, so ext-storage always opens its consent prompt,
  // asynchronously, after the editor reports ready. Wait for it to open instead of
  // probing for it, so a slow load cannot leave it open over the editor.
  await expect(page.locator('se-storage-dialog')).toHaveAttribute('dialog', 'open')
  await waitForExtensions(page)
  await dismissStorageDialog(page)
  await page.waitForSelector('#svgroot')
  await selectEnglishAndSnap(page)
  await dismissStorageDialog(page)
}

export async function selectEnglishAndSnap (page: Page) {
  await page.waitForFunction(() => window.svgEditor && window.svgEditor.setConfig)
  await page.evaluate(() => {
    window.svgEditor.setConfig({
      lang: 'en',
      gridSnapping: true
    })
  })
}

export async function openMainMenu (page: Page) {
  await page.locator('#main_button').click()
}

export async function setSvgSource (page: Page, svgMarkup: string) {
  await dismissStorageDialog(page)
  await page.locator('#tool_source').click()
  const textarea = page.locator('#svg_source_textarea')
  await expect(textarea).toBeVisible()
  await textarea.fill(svgMarkup)
  await page.locator('#tool_source_save').click()
}

// Every caller runs after visitAndApproveStorage has seen the dialog attached and open
// (ext-storage appends it once and closing only flips its `dialog` attribute), so the
// element is always present here.
export async function dismissStorageDialog (page: Page) {
  const storageDialog = page.locator('se-storage-dialog')

  const isOpen = await storageDialog.getAttribute('dialog')
  if (isOpen !== 'open') return

  const okButton = storageDialog.locator('button#storage_ok')
  try {
    // timing: allow -- not a pass/fail bound: if the OK button is not visible by then, the catch dispatches the dialog's own OK change event, which closes it either way
    await okButton.waitFor({ state: 'visible', timeout: 5000 })
    await okButton.click()
  } catch {
    await page.evaluate(() => {
      const dialog = document.querySelector('se-storage-dialog')
      if (dialog) {
        dialog.dispatchEvent(new CustomEvent('change', {
          detail: { trigger: 'ok', select: 'prefsAndContent', checkbox: false }
        }))
        dialog.setAttribute('dialog', 'close')
      }
    })
  }

  // Both paths above close the dialog synchronously, so this wait ends at once; it
  // must not be swallowed, or a dialog still open would intercept later clicks.
  await page.waitForFunction(
    () => document.querySelector('se-storage-dialog')?.getAttribute('dialog') !== 'open'
  )
}

export async function setRotationAngle (page: Page, degrees: number) {
  await page.locator('#angle').evaluate((el: HTMLElement, value: string) => {
    const input = el.shadowRoot!.querySelector('input')!
    input.value = value
    input.dispatchEvent(new Event('change', { bubbles: true }))
  }, String(degrees))
}

export async function clickCanvas (page: Page, point: { x: number; y: number }) {
  const canvas = page.locator('#svgroot')
  const box = await canvas.boundingBox()
  if (!box) {
    throw new Error('Could not determine canvas bounds')
  }
  await page.mouse.click(box.x + point.x, box.y + point.y)
}

export async function waitForExtensions (page: Page) {
  // Extensions load fire-and-forget after the editor reports ready; ext-grid's
  // init() appends #canvasGrid, so its presence signals that ext-grid's init() ran
  // (and that the shared svgEditorInstance singleton resolved).
  await page.waitForSelector('#canvasGrid', { state: 'attached' })
  // Each comes at its own pace. Only when the last one is in does the editor listen to the keys, and it
  // centers the view once more: before that a key does nothing, and a place on the screen can still move.
  await page.waitForFunction(() => window.svgEditor?.extensionsAdded)
}

export async function dragOnCanvas (page: Page, start: { x: number; y: number }, end: { x: number; y: number }) {
  const canvas = page.locator('#svgroot')
  const box = await canvas.boundingBox()
  if (!box) {
    throw new Error('Could not determine canvas bounds')
  }
  const startX = box.x + start.x
  const startY = box.y + start.y
  const endX = box.x + end.x
  const endY = box.y + end.y

  await page.mouse.move(startX, startY)
  await page.mouse.down()
  await page.mouse.move(endX, endY)
  await page.mouse.up()
}

/** The color drawn at a point of an element, as fractions of its box: the center unless given. */
export async function drawnColor (page: Page, selector: string, x = 0.5, y = 0.5): Promise<number[]> {
  const box = (await page.locator(selector).boundingBox())!
  const clip = { x: Math.round(box.x + box.width * x), y: Math.round(box.y + box.height * y), width: 1, height: 1 }
  const png = (await page.screenshot({ clip })).toString('base64')
  return page.evaluate(async (png) => {
    const image = new Image()
    image.src = 'data:image/png;base64,' + png
    await image.decode()
    const context = document.createElement('canvas').getContext('2d')!
    context.drawImage(image, 0, 0)
    return [...context.getImageData(0, 0, 1, 1).data].slice(0, 3)
  }, png)
}
