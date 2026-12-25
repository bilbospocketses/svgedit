/**
 * Tells whether two gradients paint the same.
 * @module same-gradient
 * @license MIT
 */

// SVG's own defaults. fx and fy are not listed: they default to cx and cy.
const DEFAULTS: Record<string, Record<string, string>> = {
  linearGradient: { x1: '0%', y1: '0%', x2: '100%', y2: '0%' },
  radialGradient: { cx: '50%', cy: '50%', r: '50%', fr: '0%' }
}
const SHARED_DEFAULTS = { gradientTransform: '', gradientUnits: 'objectBoundingBox', spreadMethod: 'pad' }
const STOP_DEFAULTS = { offset: '0', 'stop-color': '#000000', 'stop-opacity': '1' }
const LENGTHS = ['x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'fx', 'fy', 'fr']

/** Writes equal numbers the same way: `.5`, `0.50` and, where it means a fraction, `50%`. */
const normalizeNumber = (value: string, percentIsFraction: boolean): string => {
  const isPercent = value.endsWith('%')
  const digits = isPercent ? value.slice(0, -1) : value
  const number = digits.trim() === '' ? NaN : Number(digits)
  if (Number.isNaN(number)) return value
  if (!isPercent) return String(number)
  return percentIsFraction ? String(number / 100) : `${number}%`
}

/** Every attribute that can affect painting. One this module does not know still counts. */
const readAttributes = (elem: Element): Map<string, string> => {
  const attrs = new Map<string, string>()
  for (const { name, value } of elem.attributes) {
    if (name !== 'id' && name !== 'xmlns' && !name.startsWith('xmlns:')) attrs.set(name, value.trim())
  }
  return attrs
}

const addDefaults = (attrs: Map<string, string>, defaults: Record<string, string>): void => {
  for (const [name, value] of Object.entries(defaults)) {
    if (!attrs.has(name)) attrs.set(name, value)
  }
}

const normalize = (attrs: Map<string, string>, names: string[], percentIsFraction: boolean): void => {
  for (const name of names) {
    const value = attrs.get(name)
    if (value !== undefined) attrs.set(name, normalizeNumber(value, percentIsFraction))
  }
}

const toKey = (attrs: Map<string, string>): string =>
  JSON.stringify([...attrs].sort(([a], [b]) => (a < b ? -1 : 1)))

const gradientKey = (grad: Element): string => {
  const attrs = readAttributes(grad)
  // With a template, a missing attribute comes from the template, not from the defaults.
  if (!attrs.get('href') && !attrs.get('xlink:href')) {
    addDefaults(attrs, { ...DEFAULTS[grad.tagName], ...SHARED_DEFAULTS })
    if (grad.tagName === 'radialGradient') {
      addDefaults(attrs, { fx: attrs.get('cx') ?? '', fy: attrs.get('cy') ?? '' })
    }
  }
  normalize(attrs, LENGTHS, attrs.get('gradientUnits') === 'objectBoundingBox')
  return toKey(attrs)
}

const stopKey = (stop: Element): string => {
  // Anything but a stop, such as an animation, is compared as written.
  if (stop.localName !== 'stop' || stop.childElementCount) return stop.outerHTML
  const attrs = readAttributes(stop)
  const otherStyles: string[] = []
  for (const declaration of (attrs.get('style') ?? '').split(';')) {
    const colon = declaration.indexOf(':')
    const name = declaration.slice(0, colon).trim().toLowerCase()
    // An inline style wins over the attribute.
    if (name === 'stop-color' || name === 'stop-opacity') attrs.set(name, declaration.slice(colon + 1).trim())
    else if (declaration.trim()) otherStyles.push(declaration.trim())
  }
  attrs.delete('style')
  if (otherStyles.length) attrs.set('style', otherStyles.join(';'))
  addDefaults(attrs, STOP_DEFAULTS)
  attrs.set('stop-color', (attrs.get('stop-color') ?? '').toLowerCase())
  normalize(attrs, ['offset', 'stop-opacity'], true)
  return toKey(attrs)
}

/**
 * Returns the last of `candidates` that paints exactly like `grad`, or null.
 *
 * When it cannot tell, it calls two gradients different: a spare gradient does no harm, but
 * reusing one that differs loses what the user just changed.
 */
export const findSameGradient = <T extends Element>(grad: Element, candidates: Iterable<T>): T | null => {
  const key = gradientKey(grad)
  const stopKeys = [...grad.children].map(stopKey)
  for (const candidate of [...candidates].reverse()) {
    if (
      candidate.tagName === grad.tagName &&
      candidate.childElementCount === stopKeys.length &&
      gradientKey(candidate) === key &&
      [...candidate.children].every((stop, i) => stopKey(stop) === stopKeys[i])
    ) {
      return candidate
    }
  }
  return null
}
