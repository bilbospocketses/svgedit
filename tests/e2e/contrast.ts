import type { Locator } from '@playwright/test'

export interface ShownText {
  text: string
  contrast: number
}

/**
 * Every text drawn inside an element, shadow roots and slotted elements included, with the contrast
 * between its color and what is really painted behind it: the backgrounds of the elements around it
 * whose box it lies in. Behind a dialog can be anything, so where nothing opaque is behind the text,
 * this is the contrast with black or white, whichever is worse.
 */
export function shownTexts (root: Locator): Promise<ShownText[]> {
  return root.evaluate((root) => {
    const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
    /** The luminance of colors painted over each other, the first one at the bottom. */
    const luminance = (colors: string[]) => {
      for (const color of colors) {
        context.fillStyle = color
        context.fillRect(0, 0, 1, 1)
      }
      const [r, g, b] = [...context.getImageData(0, 0, 1, 1).data].map((value) => {
        const part = value / 255
        return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4
      }) as [number, number, number]
      return 0.2126 * r + 0.7152 * g + 0.0722 * b
    }
    const around = (node: Element): Element | null =>
      node.matches(':modal')
        ? null
        : node.assignedSlot ?? node.parentElement ?? (node.parentNode as ShadowRoot | null)?.host ?? null
    const inside = (element: Element): Element[] => {
      const slotted = element instanceof HTMLSlotElement ? element.assignedElements() : []
      return [element, ...[...(element.shadowRoot ?? element).children, ...slotted].flatMap(inside)]
    }
    return inside(root).flatMap((element) => {
      const nodes = [...element.childNodes].filter((node): node is Text => node instanceof Text && node.data.trim() !== '')
      if (!nodes.length || element.localName === 'style' || !element.checkVisibility({ visibilityProperty: true })) return []
      const range = document.createRange()
      range.setStartBefore(nodes[0]!)
      range.setEndAfter(nodes.at(-1)!)
      const area = range.getBoundingClientRect()
      const [x, y] = [area.x + area.width / 2, area.y + area.height / 2]
      const backgrounds: string[] = []
      for (let box: Element | null = element; box; box = around(box)) {
        const { left, right, top, bottom } = box.getBoundingClientRect()
        if (left <= x && x <= right && top <= y && y <= bottom) backgrounds.unshift(getComputedStyle(box).backgroundColor)
      }
      const { color } = getComputedStyle(element)
      return [{
        text: nodes.map(({ data }) => data).join('').trim(),
        contrast: Math.min(...['white', 'black'].map((bottom) => {
          const [dark, light] = [luminance([bottom, ...backgrounds]), luminance([bottom, ...backgrounds, color])]
            .sort((a, b) => a - b) as [number, number]
          return (light + 0.05) / (dark + 0.05)
        }))
      }]
    })
  })
}
