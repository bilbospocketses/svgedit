import { describe, it, expect, afterEach, vi } from 'vitest'
import '../../src/editor/dialogs/seStatusDialog.js'

const make = async () => {
  const el = document.createElement('se-status-dialog') as any
  document.body.append(el)
  await el.updateComplete
  return el
}

afterEach(() => {
  document.body.textContent = ''
})

describe('se-status-dialog i18n', () => {
  it('localizes the Cancel button from the i18next key after init', async () => {
    const el = await make()
    // init pushes the localized labels; common.cancel drives the Cancel button.
    el.init({ t: (k: string) => (k === 'common.cancel' ? 'LOCALIZED_CANCEL' : k) })
    await el.updateComplete
    const btn = el.shadowRoot.querySelector('button')
    expect(btn.textContent.trim()).toBe('LOCALIZED_CANCEL')
  })
})

describe('se-status-dialog opens and closes', () => {
  /** Makes one, with the text "Loading", and gives what its dialog is told after each `close`. */
  const told = async (...closes: string[][]) => {
    const el = await make()
    const dialog = el.shadowRoot.querySelector('dialog')
    // jsdom has neither.
    dialog.showModal = vi.fn(() => { dialog.open = true })
    dialog.close = vi.fn(() => { dialog.open = false })
    el.title = 'Loading'
    for (const values of closes) {
      for (const value of values) el.setAttribute('close', value)
      await el.updateComplete
      await new Promise((resolve) => { setTimeout(resolve) })
    }
    expect(el.shadowRoot.querySelector('.content').textContent).toBe('Loading')
    return { isOpen: dialog.open, opened: dialog.showModal.mock.calls.length }
  }

  it.each([
    ['opens once', [['false']], true, 1],
    ['closes', [['false'], ['true']], false, 1],
    ['stays closed when it is closed twice', [['false'], ['true'], ['true']], false, 1],
    ['stays closed when it is closed before it is open', [['false', 'true']], false, 0],
    ['opens again', [['false'], ['true'], ['false']], true, 2]
  ])('%s', async (_what, closes, isOpen, opened) => {
    expect(await told(...closes)).toEqual({ isOpen, opened })
  })
})
