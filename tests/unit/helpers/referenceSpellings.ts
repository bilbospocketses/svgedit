/**
 * Ways to write a reference to an id, measured in Chromium and Firefox. Each one reaches the id
 * in at least one of them.
 */
export type Spelling = [id: string, ref: string]

/** Spellings inside `url(...)`, where CSS escapes and quotes count. */
export const inUrl: Spelling[] = [
  ['a:b', '#a\\:b'], ['a:b', '"#a\\:b"'], ['a:b', "'#a\\:b'"], ['a:b', '#a\\3a b'], ['a:b', '#a\\00003ab'],
  ['a:b', '#a%3Ab'], ['a:b', '#a%3ab'],
  ['a b', '#a%20b'], ['a b', '"#a%20b"'], ['a b', "'#a%20b'"], ['a b', '"#a b"'], ['a b', '#a\\ b'], ['a b', '#a\\20 b'],
  ['a%20b', '#a%2520b'], ['a%b', '#a%b'], ['a%b', '#a%25b'], ['a%zz', '#a%zz'], ['a%zz', '#a%25zz'],
  ['é', '#é'], ['é', '#%C3%A9'], ['é', '#%E9'], ['é', '#\\e9 '], ['a%C3%A9', '#a%C3%A9'],
  ['a)b', '#a\\)b'], ['a)b', '"#a)b"'], ['a)b', '#a%29b'],
  ['a"b', "'#a\"b'"], ['a"b', '"#a\\"b"'], ['a"b', '#a%22b'],
  ['a\\:b', '#a\\\\:b'], ['a\\:b', '#a%5C:b'],
  ['ab', '"#a\\\nb"'], ['ab', '\\#ab'], ['ab', '#%61b'], ['a#b', '#a#b'], ['a#b', '#a%23b']
]

/** Spellings in an `href`, where only percent-encoding counts. */
export const inHref: Spelling[] = [
  ['a:b', '#a:b'], ['a:b', '#a%3Ab'], ['a b', '#a%20b'], ['a b', '#a b'], ['a%20b', '#a%2520b'],
  ['a%b', '#a%b'], ['a%b', '#a%25b'], ['a%zz', '#a%25zz'], ['é', '#%C3%A9'], ['é', '#%E9'], ['a%C3%A9', '#a%C3%A9'],
  ['a\\:b', '#a\\:b'], ['a\\:b', '#a%5C:b'], ['a)b', '#a)b'], ['a"b', '#a%22b'], ['ab', '#%61b'], ['a#b', '#a%23b'],
  ['ab', ' #ab ']
]

/** Every character that a pattern takes for a blank. */
export const BLANKS = [...Array(0x10000).keys()].map((code) => String.fromCharCode(code)).filter((char) => /\s/.test(char))

/** Whether CSS takes the character for a blank. */
export const isCssBlank = (char: string): boolean => ' \t\n\r\f'.includes(char)

/** The blanks that a drawing can hold: XML has no line tabulation and no form feed. */
export const XML_BLANKS = BLANKS.filter((char) => !'\v\f'.includes(char))

/** The character as markup that no parser takes for another one. */
export const inXml = (char: string): string => `&#${char.charCodeAt(0)};`
