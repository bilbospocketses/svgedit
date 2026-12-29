import { describe, expect, it } from 'vitest'
import { decodeCss, hasOnlyLocalUrls, readHrefIds, readUrlIds, withoutUrls } from '../../packages/svgcanvas/core/used-ids.js'
import { BLANKS, isCssBlank } from './helpers/referenceSpellings.js'

describe('readHrefIds', () => {
  it.each([
    ['#a', 'a'],
    ['  #a\t\n', 'a'],
    ['\0\u001F#a\u001F\0', 'a'],
    ['#a b', 'a b'],
    ['#a\u00A0', 'a\u00A0'],
    ['#', '']
  ])('reads %j without the blanks and control characters at its ends', (href, id) => {
    expect(readHrefIds(href)[0]).toBe(id)
  })

  it.each([null, undefined, '', ' \0 ', 'a', 'other.svg#a', '\u00A0#a'])('names no id for %j', (href) => {
    expect(readHrefIds(href)).toEqual([])
  })

  it('reads a very long run of blanks inside an id in one pass', () => {
    // With a search that starts again at every blank this takes minutes, and the test times out
    const id = `a${' '.repeat(600_000)}b`
    expect(readHrefIds(`#${id}`)[0] === id).toBe(true)
    expect(readUrlIds(`url("#${id}")`)[0]![0] === id).toBe(true)
  })
})

describe('a blank in CSS', () => {
  const code = (char: string): string => char.charCodeAt(0).toString(16).padStart(4, '0')
  const cases = BLANKS.map((char) => [code(char), char] as const)

  it('is one of five characters', () => {
    expect(cases.filter(([, char]) => isCssBlank(char)).map(([name]) => name)).toEqual(['0009', '000a', '000c', '000d', '0020'])
    expect(cases.length).toBeGreaterThan(20)
  })

  it.each(cases)('U+%s ends a hex code only when it is one', (_name, char) => {
    expect(decodeCss(`\\67${char}a`)).toBe(isCssBlank(char) ? 'ga' : `g${char}a`)
    expect(readUrlIds(`u\\72${char}l(#g)`)).toEqual(isCssBlank(char) ? [['g']] : [])
    expect(readUrlIds(`url(#\\67${char}a)`)[0]![0]).toBe(isCssBlank(char) ? 'ga' : `g${char}a`)
  })

  it.each(cases)('U+%s before the closing bracket belongs to the reference only when it is one', (_name, char) => {
    expect(withoutUrls(`url("#g"${char})`)).toBe(isCssBlank(char) ? ' ' : ` ${char})`)
  })

  // A url drops control characters at its ends itself, so a line tabulation there changes nothing.
  it.each(cases.filter(([, char]) => char !== '\v'))('U+%s after the bracket is passed over only when it is one', (_name, char) => {
    for (const text of [`url(${char}#g)`, `url(\\20${char}#g)`, `url(${char}"#g")`]) {
      expect(hasOnlyLocalUrls(text), JSON.stringify(text)).toBe(isCssBlank(char))
    }
  })
})
