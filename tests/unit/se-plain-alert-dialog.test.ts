// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import Editor from '../../src/editor/Editor.js'
import SePlainAlertDialog from '../../src/editor/dialogs/SePlainAlertDialog.js'

afterEach(() => {
  document.body.textContent = ''
  vi.unstubAllGlobals()
})

/** A question on the page. It is not opened, because jsdom has no modal dialogs. */
const ask = async (choices: string[]) => {
  const question = new SePlainAlertDialog()
  question.choices = choices
  document.body.append(question)
  await question.updateComplete
  return { question, dialog: question.shadowRoot!.querySelector('dialog')! }
}

describe('a question that is closed without a button', () => {
  // jsdom has no close request either: the rows send the events that a browser sends for one.
  it.each([
    { choices: ['Ok', 'Cancel'], answer: 'Cancel' },
    { choices: ['Ok'], answer: 'Ok' }
  ])('answers $answer when the choices are $choices', async ({ choices, answer }) => {
    const { question, dialog } = await ask(choices)
    const closed = question.whenClosed()
    dialog.dispatchEvent(new Event('close'))
    await expect(closed).resolves.toEqual({ choice: answer })
  })

  it('is canceled by the cancel event, also when Cancel is no choice', async () => {
    const { question, dialog } = await ask(['Yes', 'No'])
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }))
    expect(question.keyChoice).toBe('Cancel')
  })
})

describe('the confirm that the editor has for an embedding page', () => {
  it('is true for Ok and false for Cancel', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener () {}, removeEventListener () {} }))
    const seConfirm = vi.fn().mockResolvedValueOnce('Ok').mockResolvedValueOnce('Cancel')
    vi.stubGlobal('seConfirm', seConfirm)
    const { _embedServer: server } = new Editor(document.createElement('div'))
    expect(await server.requestDialog('confirm', ['Sure?'])).toBe(true)
    expect(await server.requestDialog('confirm', ['Sure?'])).toBe(false)
    expect(seConfirm).toHaveBeenCalledTimes(2)
  })
})
