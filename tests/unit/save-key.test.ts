// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { isSaveKey } from '../../src/editor/common/shortcut.js'

const press = (init: KeyboardEventInit) => isSaveKey(new KeyboardEvent('keydown', init))

describe('isSaveKey', () => {
  it.each<[string, KeyboardEventInit]>([
    ['Ctrl+S', { key: 's', code: 'KeyS', ctrlKey: true }],
    ['Cmd+S', { key: 's', code: 'KeyS', metaKey: true }],
    ['Ctrl+S with Caps Lock on', { key: 'S', code: 'KeyS', ctrlKey: true }],
    ['Ctrl+S on a Cyrillic layout', { key: 'ы', code: 'KeyS', ctrlKey: true }],
    ['Ctrl+S on a Dvorak layout', { key: 's', code: 'Semicolon', ctrlKey: true }]
  ])('takes %s', (_name, init) => {
    expect(press(init)).toBe(true)
  })

  it.each<[string, KeyboardEventInit]>([
    ['S', { key: 's', code: 'KeyS' }],
    ['Shift+Ctrl+S', { key: 'S', code: 'KeyS', ctrlKey: true, shiftKey: true }],
    ['Ctrl+Alt+S, with which some layouts type a letter', { key: 'ś', code: 'KeyS', ctrlKey: true, altKey: true }],
    ['Ctrl+Cmd+S', { key: 's', code: 'KeyS', ctrlKey: true, metaKey: true }],
    ['Ctrl+O on a Dvorak layout', { key: 'o', code: 'KeyS', ctrlKey: true }],
    ['Ctrl+A', { key: 'a', code: 'KeyA', ctrlKey: true }]
  ])('leaves %s alone', (_name, init) => {
    expect(press(init)).toBe(false)
  })
})
