import { expect } from './fixtures.js'
import { openMainMenu, waitForExtensions } from './helpers.js'
import type { Frame, Page } from '@playwright/test'

/** What the specs put on the window in place of the browser's file pickers. */
export type FilesWindow = Window & {
  /** Every picker the editor asked for, with its options. */
  asked: Array<{ kind: 'open' | 'save', options: PickerOptions }>
  pickToOpen: () => Promise<FileSystemFileHandle[]>
  pickToSave: () => Promise<FileSystemFileHandle>
}

interface PickerOptions {
  suggestedName?: string
  types?: Array<{ accept: Record<string, string[]> }>
}

/** A browser that hands out file handles, or one with a file input and downloads. */
export type Way = 'with file handles' | 'without file handles'
export const WAYS: Way[] = ['with file handles', 'without file handles']

export const drawing = (body: string) =>
  `<svg width="640" height="480" xmlns="http://www.w3.org/2000/svg"><g class="layer"><title>Layer 1</title>${body}</g></svg>`

/**
 * Gives the page the pickers of one kind of browser, whichever one the spec runs in. The files are real:
 * they are in the browser's own private folder.
 */
export async function setWay (page: Page, way: Way, baseURL: string) {
  // The answer to the storage question, so that it does not open over the editor.
  await page.context().addCookies([{ name: 'svgeditstore', value: 'prefsOnly', url: baseURL }])
  await page.addInitScript((way) => {
    const w = window as unknown as FilesWindow & Record<string, unknown>
    w.asked = []
    if (way === 'without file handles') {
      delete w.showOpenFilePicker
      delete w.showSaveFilePicker
      return
    }
    w.showOpenFilePicker = (options: PickerOptions) => {
      w.asked.push({ kind: 'open', options })
      return w.pickToOpen()
    }
    w.showSaveFilePicker = (options: PickerOptions) => {
      w.asked.push({ kind: 'save', options })
      return w.pickToSave()
    }
  }, way)
}

export async function startEditor (page: Page, way: Way, baseURL: string) {
  await setWay(page, way, baseURL)
  await page.goto('/index.html')
  await waitForExtensions(page)
  await page.waitForSelector('#tool_open', { state: 'attached' })
}

export async function clickMenu (page: Page, id: string) {
  await openMainMenu(page)
  await page.locator(`#${id}`).click()
}

export async function writeFile (page: Page | Frame, name: string, text: string) {
  await page.evaluate(async ([name, text]) => {
    const folder = await navigator.storage.getDirectory()
    const file = await (await folder.getFileHandle(name!, { create: true })).createWritable()
    await file.write(text!)
    await file.close()
  }, [name, text])
}

export async function readFile (page: Page | Frame, name: string) {
  return page.evaluate(async (name) => {
    const folder = await navigator.storage.getDirectory()
    return (await (await folder.getFileHandle(name)).getFile()).text()
  }, name)
}

/** Waits until the file holds something else than this text. */
export async function waitForWrite (page: Page | Frame, name: string, old = '') {
  // The read fails while a save puts the new file in the place of the old one.
  const read = () => readFile(page, name).catch(() => old)
  await expect.poll(read, { message: `HUNG: ${name} was never written`, timeout: 120_000 }).not.toBe(old)
}

/** What the next picker answers: a file, by name, or the name of the error it fails with. */
export async function setPick (page: Page | Frame, kind: 'open' | 'save', answer: { file: string } | { error: string }) {
  await page.evaluate(([kind, answer]) => {
    const w = window as unknown as FilesWindow
    const pick = async () => {
      if ('error' in answer) { throw new DOMException('The picker failed.', answer.error) }
      return (await navigator.storage.getDirectory()).getFileHandle(answer.file, { create: true })
    }
    if (kind === 'open') { w.pickToOpen = async () => [await pick()] } else { w.pickToSave = pick }
  }, [kind, answer] as const)
}

export const asked = (page: Page | Frame) => page.evaluate(() => (window as unknown as FilesWindow).asked)

/** Lets everything the page has already started, and that waits for nothing outside, come to its end. */
export const settle = (page: Page | Frame) => page.evaluate(() => new Promise<void>((resolve) => { setTimeout(resolve) }))

/** Presses Open and picks this file. */
export async function pickFile (page: Page, way: Way, name: string, text: string) {
  if (way === 'with file handles') {
    await writeFile(page, name, text)
    await setPick(page, 'open', { file: name })
    await clickMenu(page, 'tool_open')
    return
  }
  const chooser = page.waitForEvent('filechooser')
  await clickMenu(page, 'tool_open')
  await (await chooser).setFiles({ name, mimeType: 'image/svg+xml', buffer: Buffer.from(text) })
}

/** Imports a drawing with one circle, and waits until the editor is done with it. */
export async function importCircle (page: Page) {
  const chooser = page.waitForEvent('filechooser')
  await clickMenu(page, 'tool_import')
  const files = await chooser
  await page.evaluate(() => {
    const status = document.getElementById('se-status-dialog')!
    const w = window as unknown as { imported: Promise<void> }
    w.imported = new Promise((resolve) => {
      new MutationObserver(() => { if (status.getAttribute('close') === 'true') resolve() }).observe(status, { attributes: true })
    })
  })
  await files.setFiles({
    name: 'circle.svg',
    mimeType: 'image/svg+xml',
    buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="50" height="50"><circle cx="25" cy="25" r="20"/></svg>')
  })
  await page.evaluate(() => (window as unknown as { imported: Promise<void> }).imported)
}

export const title = (page: Page) => page.locator('#title_panel > p')

/** Opens a file in an editor without unsaved work, so that nothing is asked first. */
export async function openFile (page: Page, way: Way, name: string, text: string) {
  await pickFile(page, way, name, text)
  await expect(title(page)).toHaveText(name)
}

/** Presses Save, and gives the name and the text of the file it wrote. */
export async function saveFile (page: Page, way: Way, name: string, press = () => clickMenu(page, 'tool_save')) {
  if (way === 'without file handles') {
    const download = page.waitForEvent('download')
    await press()
    const file = await download
    const chunks: Buffer[] = []
    for await (const chunk of await file.createReadStream()) { chunks.push(chunk as Buffer) }
    return { name: file.suggestedFilename(), text: Buffer.concat(chunks).toString('utf8') }
  }
  // Emptied first, so that it shows when the file is written, also with the same text.
  await writeFile(page, name, '')
  await press()
  await waitForWrite(page, name)
  return { name, text: await readFile(page, name) }
}

export const dialogBox = (page: Page) => page.locator('se-plain-alert-dialog')

export async function answerDialog (page: Page, button: 'Ok' | 'Cancel') {
  await dialogBox(page).getByRole('button', { name: button }).click()
}
