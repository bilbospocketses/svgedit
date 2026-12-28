import { test, expect } from './fixtures.js'
import { ASKS, look } from './ask-helpers.js'
import { setSnapping } from './box-helpers.js'
import { openDrawing } from './draw-helpers.js'
import { startEditor } from './file-helpers.js'
import { enterGroup } from './group-helpers.js'

// While a group is open, everything around it is shown weaker. That is for the screen, and in no picture.

const BODY = '<g id="g"><rect id="a" x="60" y="60" width="60" height="40" fill="#00aa00"/></g>' +
  '<rect id="b" x="200" y="60" width="60" height="40" fill="#0000aa"/>' +
  '<rect id="c" x="200" y="160" width="60" height="40" fill="#0000aa" opacity="0.8"/>'

/** What the file says of how strong each shape is. */
const strength = (text: string) => ['g', 'a', 'b', 'c'].map(id => / opacity="([^"]*)"/.exec(new RegExp(`<\\w+ [^>]*id="${id}"[^>]*>`).exec(text)![0])?.[1])

test.beforeEach(async ({ page, baseURL }) => {
  await startEditor(page, 'without file handles', baseURL!)
  await setSnapping(page, false)
  await openDrawing(page, BODY)
})

for (const type of ['PNG', 'PDF']) {
  test(`an export as ${type} while a group is open has all shapes as strong as they are`, async ({ page }) => {
    await enterGroup(page, 'a')
    const seen = await look(page)
    expect(seen.group).toBe('g')
    expect(await page.locator('#b').getAttribute('opacity'), 'on the screen').toBe('0.33')
    for (const time of ['first', 'second']) {
      expect(strength(await ASKS[`an export as ${type}`]!(page)), `the ${time} time`).toEqual([undefined, undefined, undefined, '0.8'])
      expect(await look(page), 'what is on the screen').toEqual(seen)
    }
  })
}

test('the picture itself shows a shape beside the open group in its full color', async ({ page }) => {
  await enterGroup(page, 'a')
  const colors = await page.evaluate(async () => {
    const { datauri } = await window.svgEditor.svgCanvas.rasterExport('PNG', 1, 'x', { avoidEvent: true }) as { datauri: string }
    const image = new Image()
    image.src = datauri
    await image.decode()
    const canvas = document.createElement('canvas')
    canvas.width = image.width
    canvas.height = image.height
    const context = canvas.getContext('2d')!
    context.drawImage(image, 0, 0)
    return [[90, 80], [230, 80]].map(([x, y]) => [...context.getImageData(x!, y!, 1, 1).data])
  })
  expect(colors).toEqual([[0, 170, 0, 255], [0, 0, 170, 255]])
})
