import type { Page } from '@playwright/test'

/** The ways in which a page or a script asks for the drawing, and the text that each gets or makes a picture of. */
export const ASKS: Record<string, (page: Page) => Promise<string>> = {
  'getSvgString()': page => page.evaluate(() => window.svgEditor.svgCanvas.getSvgString()),
  'a save by a script': page => page.evaluate(() => window.svgEditor.svgCanvas.svgCanvasToString()),
  ...Object.fromEntries((['PNG', 'PDF'] as const).map(type => [`an export as ${type}`, (page: Page) => page.evaluate(async (type) => {
    const { svgCanvas } = window.svgEditor
    const { createObjectURL } = URL
    const texts: Promise<string>[] = []
    URL.createObjectURL = (blob: Blob) => {
      if (blob.type.startsWith('image/svg+xml')) texts.push(blob.text())
      return createObjectURL.call(URL, blob)
    }
    // The editor would show the PDF in a window of its own.
    const show = svgCanvas.bind('exportedPDF', () => {})
    try {
      if (type === 'PDF') await svgCanvas.exportPDF('x.pdf', 'datauristring')
      else await svgCanvas.rasterExport(type, 1, 'x', { avoidEvent: true })
    } finally {
      URL.createObjectURL = createObjectURL
      if (show) svgCanvas.bind('exportedPDF', show)
    }
    const [text, ...others] = await Promise.all(texts)
    if (!text || others.length) throw new Error('not one drawing was exported')
    return text
  }, type)]))
}

/** All that asking could change: what is drawn and selected, the tool, the open group, the steps, and whether the drawing counts as changed. */
export const look = (page: Page) => page.evaluate(() => {
  const { svgCanvas, changeCount } = window.svgEditor
  return {
    // In their order, each with its attributes and the element around it. The order of the attributes shows nowhere.
    shown: [...document.querySelectorAll('#svgcontent *')].map(element =>
      [element.localName, element.parentElement!.id, ...[...element.attributes].map(({ name, value }) => `${name}="${value}"`).sort()].join(' ')),
    selected: svgCanvas.getSelectedElements().map(element => element?.id),
    mode: svgCanvas.getMode(),
    isPressed: svgCanvas.getStarted(),
    group: svgCanvas.getCurrentGroup()?.id,
    steps: svgCanvas.undoMgr.undoStack.length,
    changeCount
  }
})
