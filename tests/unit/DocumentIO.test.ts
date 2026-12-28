import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DocumentIO, type DocumentIOHost } from '../../src/editor/DocumentIO.js'

/**
 * Characterizes DocumentIO (extracted from Editor in the #108 PR-1). Uses a
 * minimal host stub; `seAlert`/`seConfirm` are ambient globals, stubbed here.
 */
const makeHost = (overrides = {}) => ({
  svgCanvas: {
    setSvgString: vi.fn(() => '<svg/>'),
    runExtensions: vi.fn(),
    undoMgr: { getUndoStackSize: vi.fn(() => 0) }
  },
  i18next: { t: (k: string) => k },
  updateCanvas: vi.fn(),
  ready: (cb: () => unknown) => Promise.resolve(cb()),
  ...overrides
})

describe('DocumentIO', () => {
  beforeEach(() => {
    globalThis.seAlert = vi.fn()
    globalThis.seConfirm = vi.fn(async () => 'Cancel')
  })

  it('loadSvgString sets the SVG and updates the canvas on success', () => {
    const host = makeHost()
    new DocumentIO(host as unknown as DocumentIOHost).loadSvgString('<svg id="x"/>')
    expect(host.svgCanvas.setSvgString).toHaveBeenCalledWith('<svg id="x"/>')
    expect(host.updateCanvas).toHaveBeenCalledWith(false, undefined)
  })

  it.each([true, false])('loadSvgString leaves the mark for unsaved changes at %s', (showSaveWarning) => {
    const host = makeHost({ showSaveWarning })
    host.svgCanvas.setSvgString.mockImplementation(() => {
      Object.assign(host, { showSaveWarning: true })
      return '<svg/>'
    })
    new DocumentIO(host as unknown as DocumentIOHost).loadSvgString('<svg/>')
    expect(host).toHaveProperty('showSaveWarning', showSaveWarning)
  })

  it('loadSvgString keeps a change that a failed load made in the old drawing', () => {
    const host = makeHost({ showSaveWarning: false })
    host.svgCanvas.setSvgString.mockImplementation(() => {
      Object.assign(host, { showSaveWarning: true })
      return false as unknown as string
    })
    expect(() => new DocumentIO(host as unknown as DocumentIOHost).loadSvgString('bad', { noAlert: true })).toThrow()
    expect(host).toHaveProperty('showSaveWarning', true)
  })

  it('loadSvgString tells the extensions of a drawing that was loaded, once it is there, and not of one that was not', () => {
    const host = makeHost()
    const documentIO = new DocumentIO(host as unknown as DocumentIOHost)
    documentIO.loadSvgString('<svg/>')
    expect(host.svgCanvas.runExtensions.mock.calls).toEqual([[{ action: 'documentLoaded' }]])
    expect(host.updateCanvas.mock.invocationCallOrder[0]).toBeLessThan(host.svgCanvas.runExtensions.mock.invocationCallOrder[0]!)
    host.svgCanvas.setSvgString.mockReturnValue(false as unknown as string)
    expect(() => { documentIO.loadSvgString('bad', { noAlert: true }) }).toThrow()
    expect(host.svgCanvas.runExtensions).toHaveBeenCalledTimes(1)
  })

  it('loadSvgString throws and alerts when setSvgString returns false', () => {
    const host = makeHost({ svgCanvas: { setSvgString: vi.fn(() => false), undoMgr: { getUndoStackSize: () => 0 } } })
    expect(() => new DocumentIO(host as unknown as DocumentIOHost).loadSvgString('bad')).toThrow('Error loading SVG')
    expect(globalThis.seAlert).toHaveBeenCalled()
    expect(host.updateCanvas).not.toHaveBeenCalled()
  })

  it('loadSvgString with noAlert throws without alerting', () => {
    const host = makeHost({ svgCanvas: { setSvgString: () => false, undoMgr: { getUndoStackSize: () => 0 } } })
    expect(() => new DocumentIO(host as unknown as DocumentIOHost).loadSvgString('bad', { noAlert: true })).toThrow('Error loading SVG')
    expect(globalThis.seAlert).not.toHaveBeenCalled()
  })

  it('openPrep returns true when the undo stack is empty (no confirm)', async () => {
    const host = makeHost()
    expect(await new DocumentIO(host as unknown as DocumentIOHost).openPrep()).toBe(true)
    expect(globalThis.seConfirm).not.toHaveBeenCalled()
  })

  it('openPrep confirms when there is undo history', async () => {
    const host = makeHost({ svgCanvas: { setSvgString: vi.fn(), undoMgr: { getUndoStackSize: () => 3 } } })
    await new DocumentIO(host as unknown as DocumentIOHost).openPrep()
    expect(globalThis.seConfirm).toHaveBeenCalledWith('notification.QwantToOpen')
  })

  it('loadFromString loads via ready()', async () => {
    const host = makeHost()
    await new DocumentIO(host as unknown as DocumentIOHost).loadFromString('<svg/>')
    expect(host.svgCanvas.setSvgString).toHaveBeenCalledWith('<svg/>')
  })

  it('loadFromDataURI decodes percent-encoded SVG and loads it', async () => {
    const host = makeHost()
    await new DocumentIO(host as unknown as DocumentIOHost).loadFromDataURI('data:image/svg+xml,' + encodeURIComponent('<svg id="d"/>'))
    expect(host.svgCanvas.setSvgString).toHaveBeenCalledWith('<svg id="d"/>')
  })

  it('loadFromURL rejects a cross-origin URL when noAlert is set', async () => {
    const host = makeHost()
    await expect(new DocumentIO(host as unknown as DocumentIOHost).loadFromURL('https://evil.example/x.svg', { noAlert: true }))
      .rejects.toThrow('URLLoadFail')
    expect(host.svgCanvas.setSvgString).not.toHaveBeenCalled()
  })

  describe('loadFromURL with the answer 404', () => {
    beforeEach(() => {
      vi.stubGlobal('fetch', vi.fn(async () => new Response('<svg id="error-page"/>', { status: 404 })))
    })
    afterEach(() => { vi.unstubAllGlobals() })

    it('says so once, with the status, and loads nothing', async () => {
      const host = makeHost()
      await new DocumentIO(host as unknown as DocumentIOHost).loadFromURL('/missing.svg')
      expect(vi.mocked(globalThis.seAlert).mock.calls).toEqual([['notification.URLLoadFail: \nError: 404']])
      expect(host.svgCanvas.setSvgString).not.toHaveBeenCalled()
    })

    it('only rejects when noAlert is set, and loads nothing', async () => {
      const host = makeHost()
      await expect(new DocumentIO(host as unknown as DocumentIOHost).loadFromURL('/missing.svg', { noAlert: true })).rejects.toThrow('URLLoadFail')
      expect(globalThis.seAlert).not.toHaveBeenCalled()
      expect(host.svgCanvas.setSvgString).not.toHaveBeenCalled()
    })
  })
})
