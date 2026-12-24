/**
 * Finds the ids an element refers to.
 * @module used-ids
 * @license MIT
 */
import { NS } from './namespaces.js'
import { getHref } from './utilities.js'

// Quotes, escapes and a missing `)` follow CSS; the `g` flag finds every value in a list.
const CSS_URL = /url\(\s*(?:"((?:[^"\\]|\\[\s\S])*)|'((?:[^'\\]|\\[\s\S])*)|((?:[^)\\]|\\[\s\S])*))/gi
// A hex code with one optional space after it, an escaped line break, or any other character.
const CSS_ESCAPE = /\\(?:([\da-f]{1,6})(?:\r\n|\s)?|(\r\n|[\n\r\f])|([\s\S]))/gi
const PERCENT_RUN = /(?:%[\da-f]{2})+/gi

const decodeCss = (text: string): string =>
  text.replace(CSS_ESCAPE, (_all, hex?: string, lineBreak?: string, char?: string) => {
    if (lineBreak) return ''
    if (hex === undefined) return char ?? ''
    const code = parseInt(hex, 16)
    return code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : '\uFFFD'
  })

const decodeLatin1 = (run: string): string =>
  run.replace(/%(..)/g, (_all, hex: string) => String.fromCharCode(parseInt(hex, 16)))

const decodeUtf8 = (run: string): string => {
  try {
    return decodeURIComponent(run)
  } catch {
    return decodeLatin1(run)
  }
}

/** The ids `#fragment` can mean. Browsers differ on encoded non-ASCII text, so each reading counts. */
const readFragment = (reference: string): string[] => {
  const text = reference.trim()
  if (!text.startsWith('#')) return []
  const id = text.slice(1)
  if (!id.includes('%')) return [id]
  return [id, id.replace(PERCENT_RUN, decodeUtf8), id.replace(PERCENT_RUN, decodeLatin1)]
}

const readUrls = (text: string): string[] => {
  if (!/url\(/i.test(text)) return []
  return [...text.matchAll(CSS_URL)].flatMap(([, double, single, bare]) => {
    const written = double ?? single ?? bare ?? ''
    return [...readFragment(written), ...(written.includes('\\') ? readFragment(decodeCss(written)) : [])]
  })
}

/**
 * Every id the element itself uses: its `href`, each `url(#id)` in an attribute, and `<style>` text.
 *
 * References are decoded as browsers do. One that can be read in several ways gives several ids:
 * a caller that keeps a def too many does no harm, but one that drops a def in use does.
 */
export const getUsedIds = (el: Element): string[] => {
  const ids = [...el.attributes].flatMap(({ value }) => readUrls(value))
  if (el.localName === 'style') ids.push(...readUrls(el.textContent ?? ''))
  if (el.namespaceURI === NS.SVG) ids.push(...readFragment(getHref(el) ?? ''))
  return [...new Set(ids)]
}
