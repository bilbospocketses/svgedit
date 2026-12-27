import { test, expect } from './fixtures.js'

for (const name of ['index.html', 'iife-index.html', 'xdomain-index.html']) {
  test(`${name}?noDefaultExtensions=true opens the editor without the default extensions`, async ({ page }) => {
    const asked: string[] = []
    page.on('request', request => { if (request.url().includes('/extensions/')) { asked.push(request.url()) } })

    await page.goto(`/${name}`)
    await page.waitForFunction(() => window.svgEditor?.extensionsAdded)
    await expect(page.locator('#canvasGrid')).toBeAttached()
    expect(asked).not.toEqual([])

    asked.length = 0
    await page.goto(`/${name}?noDefaultExtensions=true`)
    await page.waitForFunction(() => window.svgEditor?.extensionsAdded)
    await expect(page.locator('#svgroot')).toBeVisible()
    await expect(page.locator('#canvasGrid')).not.toBeAttached()
    expect(asked).toEqual([])
  })
}
