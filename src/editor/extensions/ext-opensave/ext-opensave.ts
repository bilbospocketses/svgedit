/**
 * @file ext-opensave.js
 *
 * @license MIT
 *
 *
 */

/**
   * @listens module:svgcanvas.SvgCanvas#event:saved
   */
import { fileOpen, fileSave } from 'browser-fs-access'
import { getFocusedField } from '../../common/focused-field.js'
import { isDialogOpen } from '../../common/open-dialog.js'
import { isSaveKey } from '../../common/shortcut.js'
import { getSvgEditor } from '../../svgEditorInstance.js'
import { loadExtensionTranslation } from '../loadExtensionTranslation.js'
import enLocale from './locale/en.js'

const name = 'opensave'
/** The file that Save writes to. `null` when the drawing has none, or the browser has no file handles. */
let handle: FileSystemFileHandle | null = null
/** Goes up with every new drawing in the editor. A save that ends after one no longer belongs to the drawing. */
let drawingCount = 0
/** Goes up with every file picked to open, and with every new drawing. Only the last one picked opens. */
let pickCount = 0
let isSaving = false

/** Another drawing is in the editor now. It has no file yet, and no file that is still being read may replace it. */
const forgetFile = (): void => {
  handle = null
  drawingCount++
  pickCount++
}

const isAbort = (err: unknown): boolean => err instanceof Error && err.name === 'AbortError'

export default {
  name,
  async init () {
    const svgEditor = getSvgEditor()
    const svgCanvas = svgEditor.svgCanvas
    const { $id, $click } = svgCanvas
    await loadExtensionTranslation(name, enLocale, 'translation')
    const importImage = (e: Event) => {
      // This handler runs for both file-input `change` events (e.target is HTMLInputElement)
      // and `drop` events on the drop zone (e is DragEvent with e.dataTransfer).
      const target = e.target as HTMLInputElement | null
      const fileInput = (target && target.type === 'file') ? target : null
      const resetFileInput = () => {
        if (fileInput) {
          fileInput.value = ''
        }
      }
      // only import files
      const dragE = e as DragEvent
      if (dragE.dataTransfer && !dragE.dataTransfer.types?.includes('Files')) return

      e.stopPropagation()
      e.preventDefault()
      const file = (e.type === 'drop' && dragE.dataTransfer)
        ? dragE.dataTransfer.files[0]
        : (e.currentTarget as HTMLInputElement).files?.[0]
      if (!file) {
        resetFileInput()
        return
      }

      if (!file.type.includes('image')) {
        resetFileInput()
        seAlert(svgEditor.i18next.t('notification.onlyImages'))
        return
      }
      const statusDialog = $id('se-status-dialog')!
      statusDialog.title = svgEditor.i18next.t('notification.loadingImage')
      statusDialog.setAttribute('close', 'false')
      /** The file is in, or it cannot be imported, and says so. */
      const finish = (failure?: string) => {
        statusDialog.setAttribute('close', 'true')
        resetFileInput()
        if (failure) seAlert(svgEditor.i18next.t(failure))
      }
      // Detected an image
      // svg handling
      let reader: FileReader
      if (file.type.includes('svg')) {
        reader = new FileReader()
        reader.onloadend = (ev) => {
          // imgImport.shiftKey (shift key pressed or not) will determine if import should preserve dimension)
          const result = ev.target?.result as string | null
          const newElement = svgCanvas.importSvgString(result ?? '', imgImport.shiftKey)
          if (!newElement) {
            // What is selected is still what was selected before.
            finish('notification.errorLoadingSVG')
            return
          }
          svgCanvas.alignSelectedElements('m', 'page')
          svgCanvas.alignSelectedElements('c', 'page')
          // highlight imported element, otherwise we get strange empty selectbox
          svgCanvas.selectOnly([newElement])
          finish()
        }
        reader.readAsText(file)
      } else {
        // bitmap handling
        reader = new FileReader()
        reader.onloadend = (ev2) => {
          const result = ev2.target?.result as string
          /**
              * Insert the new image until we know its dimensions.
              */
          const insertNewImage = (imageWidth: number, imageHeight: number) => {
            const newImage = svgCanvas.addSVGElementsFromJson({
              element: 'image',
              attr: {
                x: 0,
                y: 0,
                width: imageWidth,
                height: imageHeight,
                id: svgCanvas.getNextId(),
                style: 'pointer-events:inherit'
              }
            })
            svgCanvas.setHref(newImage, result)
            svgCanvas.selectOnly([newImage])
            svgCanvas.alignSelectedElements('m', 'page')
            svgCanvas.alignSelectedElements('c', 'page')
            svgEditor.topPanel.updateContextPanel()
            finish()
          }
          // create dummy img so we know the default dimensions
          let imgWidth = 100
          let imgHeight = 100
          const img = new Image()
          img.style.opacity = '0'
          img.addEventListener('load', () => {
            imgWidth = img.offsetWidth || img.naturalWidth || img.width
            imgHeight = img.offsetHeight || img.naturalHeight || img.height
            insertNewImage(imgWidth, imgHeight)
          })
          img.addEventListener('error', () => { finish('notification.imageNotRead') })
          img.src = result
        }
        reader.readAsDataURL(file)
      }
    }
    // create an input with type file to open the filesystem dialog
    const imgImport = document.createElement('input') as HTMLInputElement & { shiftKey?: boolean }
    imgImport.type = 'file'
    imgImport.addEventListener('change', importImage)
    // dropping a svg file will import it in the svg as well
    svgEditor.workarea.addEventListener('drop', importImage)

    const clickClear = async function () {
      const [x, y] = svgEditor.configObj.curConfig.dimensions as [number | 'fit', number]
      const ok = await seConfirm(svgEditor.i18next.t('notification.QwantToClear'))
      if (ok === 'Cancel') {
        return
      }
      forgetFile()
      svgEditor.leftPanel.clickSelect()
      svgEditor.svgCanvas.clear()
      svgEditor.svgCanvas.setResolution(x, y)
      svgEditor.updateCanvas(true)
      svgEditor.zoomImage()
      // Setting the page size is part of New.
      svgCanvas.undoMgr.resetUndoStack()
      svgEditor.markSaved()
      svgEditor.layersPanel.populateLayers()
      svgEditor.topPanel.updateContextPanel()
      svgEditor.topPanel.updateTitle('untitled.svg')
    }

    /**
     * By default,  this.editor.svgCanvas.open() is a no-op. It is up to an extension
     *  mechanism (opera widget, etc.) to call `setCustomHandlers()` which
     *  will make it do something.
     */
    const clickOpen = async function () {
      // ask user before clearing an unsaved SVG
      const response = await svgEditor.openPrep()
      if (response === 'Cancel') { return }
      let file
      let text
      let pick = 0
      let pickedCount = 0
      try {
        file = await fileOpen({
          mimeTypes: ['image/svg+xml'],
          extensions: ['.svg']
        })
        pick = ++pickCount
        pickedCount = svgEditor.changeCount
        text = await file.text()
      } catch (err) {
        // The user closed the picker without a file, or has another drawing by now.
        if (pick ? pick !== pickCount : isAbort(err)) { return }
        console.error(err)
        seAlert(svgEditor.i18next.t('notification.errorLoadingSVG'))
        return
      }
      if (pick !== pickCount) { return }
      // A file from a network or a cloud drive can take seconds. The answer from before does not cover
      // what was drawn since.
      if (svgEditor.changeCount !== pickedCount) {
        const answer = await svgEditor.openPrep()
        if (answer === 'Cancel' || pick !== pickCount) { return }
      }
      try {
        svgEditor.loadSvgString(text)
      } catch (err) {
        // The user has been told, and the old drawing is still there.
        console.error(err)
        return
      }
      // Undoing the opening itself would leave an empty drawing under the name of the file.
      svgCanvas.undoMgr.resetUndoStack()
      svgEditor.markSaved()
      // After the load, which forgets the file of the drawing before.
      handle = file.handle ?? null
      svgEditor.topPanel.updateTitle(file.name)
      svgEditor.topPanel.updateContextPanel()
      svgEditor.layersPanel.populateLayers()
      svgCanvas.runExtensions({
        action: 'onOpenedDocument',
        vars: {
          name: file.name,
          lastModified: file.lastModified,
          size: file.size,
          type: file.type
        }
      })
    }

    /** The drawing as the content of a file. */
    const getFileContent = (): Blob => {
      // In the future, more options can be provided here
      const saveOpts = {
        images: svgEditor.configObj.pref('img_save'),
        round_digits: 2
      }
      // Saving ends a path that is being drawn. It becomes a step, and is in the file.
      if (svgCanvas.getDrawnPath()) { svgCanvas.pathActions.end() }
      // remove the selected outline before serializing
      svgCanvas.clearSelection()
      svgCanvas.pathActions.clear(true)
      // Update save options if provided
      const saveOptions = svgCanvas.mergeDeep(svgCanvas.getSvgOption(), saveOpts)
      for (const [key, value] of Object.entries(saveOptions)) {
        svgCanvas.setSvgOption(key, value)
      }
      svgCanvas.setSvgOption('apply', true)

      // no need for doctype, see https://jwatt.org/svg/authoring/#doctype-declaration
      return new Blob(['<?xml version="1.0"?>\n' + svgCanvas.svgCanvasToString()], { type: 'image/svg+xml' })
    }

    const clickSave = async function (type: string) {
      // The source dialog holds a text that is not part of the drawing yet.
      if (isSaving || $id('se-svg-editor-dialog')?.getAttribute('dialog') === 'open') { return }
      isSaving = true
      const drawing = drawingCount
      let target = type === 'save' ? handle : null
      let saved: FileSystemFileHandle | null
      let savedCount: number
      try {
        const content = getFileContent()
        savedCount = svgEditor.changeCount
        // A file that was moved or deleted has to be picked anew.
        if (target && !await target.getFile().then(() => true, () => false)) { target = null }
        saved = await fileSave(content, {
          fileName: svgEditor.title,
          extensions: ['.svg']
        }, target, false, (picked) => { target = picked })
      } catch (err) {
        // Without a target the user closed the picker. With one, the browser refused to write the file.
        if (!target && isAbort(err)) { return }
        console.error(err)
        seAlert(svgEditor.i18next.t('opensave.save_failed', { name: target?.name ?? svgEditor.title }))
        return
      } finally {
        isSaving = false
      }
      if (drawing !== drawingCount) { return }
      // browser-fs-access returns null on Firefox's download fallback (no
      // File System Access API support); returns a FileSystemFileHandle on
      // Chromium. Save succeeded either way.
      handle = saved
      // An edit made while the file was being written is not in it.
      if (svgEditor.changeCount === savedCount) { svgEditor.markSaved() }
      if (handle) {
        svgEditor.topPanel.updateTitle(handle.name)
        svgCanvas.runExtensions({
          action: 'onSavedDocument',
          vars: { name: handle.name, kind: handle.kind }
        })
      }
    }

    const saveOnKey = (e: KeyboardEvent): void => {
      if (!isSaveKey(e)) { return }
      // The browser would offer to save the web page, which looks like the drawing being saved.
      e.preventDefault()
      if (e.repeat || isDialogOpen()) { return }
      const field = getFocusedField()
      // Most fields apply what was typed when they lose the focus.
      field?.blur()
      svgCanvas.finishDrag()
      const selected = svgCanvas.getSelectedElements().filter((el) => el !== null)
      void clickSave('save')
      if (!field) { return }
      // Saving clears the selection, and the field goes with it. Without the field, the next letters
      // typed would be taken for shortcuts.
      svgCanvas.selectOnly(selected, svgCanvas.getMode() !== 'textedit')
      field.focus()
    }

    return {
      name: svgEditor.i18next.t(`${name}:name`),
      // Also for a drawing that a script loads: Save must not write it into the file opened before.
      documentLoaded: forgetFile,
      // The callback should be used to load the DOM with the appropriate UI items
      callback () {
        const buttonTemplate = `
        <se-menu-item id="tool_clear" label="opensave.new_doc" shortcut="N" src="new.svg"></se-menu-item>`
        svgCanvas.insertChildAtIndex($id('main_button')!, buttonTemplate, 0)
        const openButtonTemplate = '<se-menu-item id="tool_open" label="opensave.open_image_doc" src="open.svg"></se-menu-item>'
        svgCanvas.insertChildAtIndex($id('main_button')!, openButtonTemplate, 1)
        const saveButtonTemplate = '<se-menu-item id="tool_save" label="opensave.save_doc" shortcut="S" src="saveImg.svg"></se-menu-item>'
        svgCanvas.insertChildAtIndex($id('main_button')!, saveButtonTemplate, 2)
        const saveAsButtonTemplate = '<se-menu-item id="tool_save_as" label="opensave.save_as_doc" src="saveImg.svg"></se-menu-item>'
        svgCanvas.insertChildAtIndex($id('main_button')!, saveAsButtonTemplate, 3)
        const importButtonTemplate = '<se-menu-item id="tool_import" label="tools.import_doc" src="importImg.svg"></se-menu-item>'
        svgCanvas.insertChildAtIndex($id('main_button')!, importButtonTemplate, 4)

        // handler
        $click($id('tool_clear')!, () => { void clickClear() })
        $click($id('tool_open')!, () => { void clickOpen() })
        $click($id('tool_save')!, () => { void clickSave('save') })
        $click($id('tool_save_as')!, () => { void clickSave('saveas') })
        // In the capture phase, so that no field or dialog can keep the key to itself.
        window.addEventListener('keydown', saveOnKey, true)
        // The canvas keeps a press from moving the focus. In a page that embeds the editor, every key
        // would go on to that page, and Ctrl+S would save that page.
        window.addEventListener('mousedown', () => { if (!document.hasFocus()) { window.focus() } }, true)
        // tool_import pressed with shiftKey will not scale the SVG
        $click($id('tool_import')!, (ev: Event) => { imgImport.shiftKey = (ev as MouseEvent).shiftKey; imgImport.click() })
      }
    }
  }
}
