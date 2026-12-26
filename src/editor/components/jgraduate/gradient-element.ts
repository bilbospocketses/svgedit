/**
 * @file gradient-element — Reads and writes the parts of an SVG gradient the gradient editor shows.
 * @module gradient-element
 */

/** Reads a number, or a percentage as a fraction. */
export const parseFraction = (text: string | null, fallback: number): number => {
  const value = parseFloat(text ?? '')
  if (Number.isNaN(value)) return fallback
  return text?.trim().endsWith('%') ? value / 100 : value
}

const declarationName = (declaration: string): string =>
  declaration.slice(0, declaration.indexOf(':')).trim().toLowerCase()

const declarations = (elem: Element): string[] => (elem.getAttribute('style') ?? '').split(';')

/** Reads a presentation property. An inline style wins over the attribute, as in CSS. */
export const readProperty = (elem: Element, name: string): string | null => {
  const styled = declarations(elem).filter((declaration) => declarationName(declaration) === name).at(-1)
  if (styled === undefined) return elem.getAttribute(name)
  return styled.slice(styled.indexOf(':') + 1).replace(/!\s*important\s*$/i, '').trim()
}

/** Writes a presentation attribute, and drops the inline style that would win over it. */
export const writeProperty = (elem: Element, name: string, value: string): void => {
  if (elem.hasAttribute('style')) {
    const kept = declarations(elem).filter((declaration) => declarationName(declaration) !== name)
    if (kept.some((declaration) => declaration.trim())) elem.setAttribute('style', kept.join(';'))
    else elem.removeAttribute('style')
  }
  elem.setAttribute(name, value)
}

/** Converts any CSS color, such as `red` or `rgb(255 0 0)`, to `#rrggbb`. Its own alpha is left out. */
export const toHexColor = (color: string | null): string => {
  const text = color?.trim() ?? ''
  if (/^#[0-9a-f]{6}$/i.test(text)) return text
  const context = text ? document.createElement('canvas').getContext('2d') : null
  if (!context) return '#000000'
  context.fillStyle = text
  const parsed = context.fillStyle
  if (parsed.startsWith('#')) return parsed
  const channels = /^rgba\((\d+), (\d+), (\d+),/.exec(parsed)
  if (!channels) return '#000000'
  return '#' + channels.slice(1).map((channel) => Number(channel).toString(16).padStart(2, '0')).join('')
}

/** Whether two transforms have the same functions and, within rounding, the same numbers. */
export const isSameTransform = (a: string, b: string): boolean => {
  const tokens = (text: string): string[] => text.match(/[a-z]{2,}|[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi) ?? []
  const [left, right] = [tokens(a), tokens(b)]
  return left.length === right.length &&
    left.every((token, i) => token === right[i] || Math.abs(Number(token) - Number(right[i])) < 1e-6)
}

/** Puts `stops` in place of the stops in `gradient`. Other children, such as a title, stay. */
export const replaceStops = (gradient: Element, stops: Element[]): void => {
  const current = [...gradient.querySelectorAll('stop')]
  if (current.length === stops.length && current.every((stop, i) => stop === stops[i])) return
  const place = document.createComment('')
  if (current[0]) current[0].before(place)
  else gradient.append(place)
  current.forEach((stop) => { stop.remove() })
  place.replaceWith(...stops)
}
