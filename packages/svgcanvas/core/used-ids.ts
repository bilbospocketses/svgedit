/**
 * Reads the ids that references name, the way browsers read them.
 *
 * One spelling can mean several ids: browsers decode CSS escapes and percent-encoding, and differ
 * on encoded non-ASCII text. Each reading comes back, the one browsers prefer first.
 * @module used-ids
 * @license MIT
 */
import { NS } from './namespaces.js'

// A blank as CSS knows it. The `\s` of a pattern takes many more characters, which CSS reads as part of a name.
const BLANK = String.raw`[ \t\n\r\f]`
// CSS reads the name `url` in capitals and with escaped letters too.
const URL_NAME = [['u', '[57]5'], ['r', '[57]2'], ['l', '[46]c']]
  .map(([letter, hex]) => `(?:\\\\?${letter}|\\\\0{0,4}${hex}(?:\\r\\n|${BLANK})?)`).join('')
// Quotes, escapes and a missing `)` follow CSS; the `g` flag finds every value in a list. The groups
// are the double-quoted, single-quoted or bare reference, and what closes it.
const CSS_URL = new RegExp(
  URL_NAME + String.raw`\(${BLANK}*(?:"([^"\\]*(?:\\[\s\S][^"\\]*)*)|'([^'\\]*(?:\\[\s\S][^'\\]*)*)|([^)\\]*(?:\\[\s\S][^)\\]*)*))(["']?${BLANK}*\)?)`, 'gi'
)
const CSS_URL_START = new RegExp(URL_NAME + String.raw`\(`, 'gi')
// A hex code with one optional space after it, an escaped line break, or any other character.
const CSS_ESCAPE = new RegExp(String.raw`\\(?:([\da-f]{1,6})(?:\r\n|${BLANK})?|(\r\n|[\n\r\f])|([\s\S]))`, 'gi')
const PERCENT_RUN = /(?:%[\da-f]{2})+/gi
// A `;`, and what can hold one that ends nothing: a url, a comment, a string, an escape.
const CSS_SEMICOLON = new RegExp(
  CSS_URL.source + String.raw`|\/\*[\s\S]*?(?:\*\/|$)|"[^"\\]*(?:\\[\s\S][^"\\]*)*"|'[^'\\]*(?:\\[\s\S][^'\\]*)*'` +
  String.raw`|\\[\s\S]|;`, 'gi'
)

/** Replaces each CSS escape with the character it stands for. */
export const decodeCss = (text: string): string =>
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

/**
 * Drops ASCII spaces and control characters at both ends, as URLs do, and no other space.
 * A pattern for the end would start again at every blank inside, which is slow for a long run.
 */
const trimUrl = (url: string): string => {
  let start = 0
  let end = url.length
  while (start < end && url.charCodeAt(start) <= 0x20) start++
  while (end > start && url.charCodeAt(end - 1) <= 0x20) end--
  return url.slice(start, end)
}

/** The ids an `href` can mean. Empty for anything but a `#fragment`. */
export const readHrefIds = (href: string | null | undefined): string[] => {
  const text = trimUrl(href ?? '')
  if (!text.startsWith('#')) return []
  const id = text.slice(1)
  return [...new Set([id.replace(PERCENT_RUN, decodeUtf8), id.replace(PERCENT_RUN, decodeLatin1), id])]
}

const readWritten = (written: string): string[] =>
  [...new Set([...readHrefIds(decodeCss(written)), ...readHrefIds(written)])]

/** For each `url(...)` in the text, the ids it can mean. Empty for a url that is not local. */
export const readUrlIds = (text: string | null | undefined): string[][] => {
  if (!text?.includes('(')) return []
  return [...text.matchAll(CSS_URL)].map(([, double, single, bare]) => readWritten(double ?? single ?? bare ?? ''))
}

/** Whether every `url(...)` in the text can only mean an id in the drawing. True for a text without one. */
export const hasOnlyLocalUrls = (text: string): boolean => {
  const urls = readUrlIds(text)
  return urls.every((ids) => ids.length > 0) && urls.length === (text.match(CSS_URL_START)?.length ?? 0)
}

/** The text with a space in place of each `url(...)`. */
export const withoutUrls = (text: string): string => text.replace(CSS_URL, ' ')

/** The declarations of a style attribute. A `;` inside a url, a string or a comment ends none. */
export const splitDeclarations = (style: string): string[] => {
  const declarations: string[] = []
  let start = 0
  for (const { 0: token, index } of style.matchAll(CSS_SEMICOLON)) {
    if (token !== ';') continue
    declarations.push(style.slice(start, index))
    start = index + 1
  }
  return [...declarations, style.slice(start)]
}

/**
 * Rewrites each local `url(...)` in the text to the id `rename` returns, and keeps the rest as written.
 * With `plain`, a rewritten one also loses its quotes and escapes and becomes `url(#id)`.
 */
export const renameUrlIds = (text: string, rename: (ids: string[]) => string | undefined, plain = false): string =>
  text.replace(CSS_URL, (all, double?: string, single?: string, bare?: string, close?: string) => {
    const written = double ?? single ?? bare ?? ''
    const id = rename(readWritten(written))
    if (id === undefined) return all
    const end = close ?? ''
    return plain ? writeUrl(id) : `${all.slice(0, all.length - written.length - end.length)}#${encodeId(id)}${end}`
  })

const encodeId = (id: string): string => id.replace(/[^\w.:\-\u0080-\uFFFF]/g, (char) =>
  '%' + char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'))

/** Writes a `url(...)` that every browser reads as `id`, whatever characters the id holds. */
export const writeUrl = (id: string): string => `url(#${encodeId(id)})`

/** The result for the first id that has one. */
export const findById = <T>(ids: string[], find: (id: string) => T | null | undefined): T | null => {
  for (const id of ids) {
    const found = find(id)
    if (found !== null && found !== undefined) return found
  }
  return null
}

/**
 * Every id the element itself uses: its `href`, each `url(#id)` in an attribute, and `<style>` text.
 * All readings count: a caller that keeps a def too many does no harm, but one that drops a def in
 * use does.
 */
export const getUsedIds = (el: Element): string[] => {
  const ids = [...el.attributes].flatMap(({ value }) => readUrlIds(value).flat())
  if (el.localName === 'style') ids.push(...readUrlIds(el.textContent).flat())
  if (el.namespaceURI === NS.SVG) {
    ids.push(...readHrefIds(el.getAttribute('href') ?? el.getAttributeNS(NS.XLINK, 'href')))
  }
  return [...new Set(ids)]
}
