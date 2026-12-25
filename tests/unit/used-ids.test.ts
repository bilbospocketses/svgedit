import { describe, expect, it } from 'vitest'
import { readHrefIds, readUrlIds } from '../../packages/svgcanvas/core/used-ids.js'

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
