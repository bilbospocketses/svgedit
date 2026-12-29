import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ConfigObj from '../../src/editor/ConfigObj.js'
import Editor from '../../src/editor/Editor.js'

// Which settings the page address may give, and which only the page that hosts the editor.

/** Only the host's page gives these: folders, and the switches that stand above the address. */
const HOST_ONLY = ['extPath', 'forceStorage', 'imgPath', 'lockExtensions', 'preventAllURLConfig']

/** Lists that only the host's page fills: scripts, and sites that may talk to the editor. */
const HOST_ONLY_LISTS = ['allowedOrigins', 'userExtensions']

/** The address gives these too. `bkgd_url` is the only one of them that names a file: a picture behind the drawing. */
const FROM_ADDRESS = [
  'baseUnit', 'bkgd_color', 'bkgd_url', 'canvasName',
  'canvas_expansion', 'dimensions', 'dynamicOutput', 'emptyStorageOnDecline', 'exportWindowType', 'export_notice_done', 'extensions', 'gridColor',
  'gridSnapping', 'img_save', 'initFill', 'initOpacity', 'initStroke', 'initTool', 'lang', 'layerView', 'maxUndoHistory',
  'noDefaultExtensions', 'noStorageOnLoad', 'no_save_warning', 'preventURLContentLoading', 'save_notice_done', 'showGrid',
  'showRulers', 'showlayers', 'snappingStep', 'text', 'theme', 'wireframe'
]

const newConfig = (): ConfigObj => new ConfigObj({
  storage: null,
  loadFromDataURI: async () => {},
  loadFromString: async () => {},
  loadFromURL: async () => {}
})

/** The settings of an editor that is opened with this query. The host's page sets `host` before that. */
const opened = (query: string, host?: Record<string, unknown>): ConfigObj => {
  history.replaceState(null, '', `/editor/index.html${query}`)
  const config = newConfig()
  if (host) { config.setConfig(host) }
  config.load()
  return config
}

afterEach(() => {
  history.replaceState(null, '', '/')
  vi.restoreAllMocks()
})

describe('settings in the page address', () => {
  it('has a decision for every setting', () => {
    // Before the editor is loaded, `curConfig` holds the settings that are lists, and nothing else.
    const { defaultConfig, defaultPrefs, curConfig } = newConfig()
    const settings = [defaultConfig, defaultPrefs, curConfig].flatMap(Object.keys)
    // A new setting goes into one of the three lists above. One that names a folder, a script or a site is for the host's page only.
    expect([...HOST_ONLY, ...HOST_ONLY_LISTS, ...FROM_ADDRESS].sort()).toEqual(settings.sort())
  })

  it.each(HOST_ONLY)('does not take %s', (key) => {
    const { [key]: value } = opened('').defaultConfig
    expect(opened(`?${key}=given`).curConfig[key]).toEqual(value)
    expect(opened(`?${key}=`).curConfig[key], 'an empty value').toEqual(value)
    expect(opened(`?${key}=one&${key}=two`).curConfig[key], 'given twice').toEqual(value)
  })

  it.each(HOST_ONLY)('leaves %s as the host\'s page gave it', (key) => {
    expect(opened(`?${key}=given`, { [key]: 'host' }).curConfig[key]).toBe('host')
  })

  it.each(HOST_ONLY_LISTS)('does not take %s', (key) => {
    expect(opened(`?${key}=given`).curConfig[key]).toEqual([])
  })

  describe.each(['index.html', 'iife-index.html', 'xdomain-index.html'])('on the page %s', (page) => {
    /** The settings of this page, opened with this query. The first call of `setConfig` runs as it stands in the page. */
    const openedPage = (query: string): ConfigObj => {
      const html = readFileSync(resolve(import.meta.dirname, '../../src/editor', page), 'utf8')
      const call = /^ {2}svgEditor\.setConfig\(\{.*?^ {2}\}.*?\)$/ms.exec(html)![0]
      history.replaceState(null, '', `/editor/${page}${query}`)
      const config = newConfig()
      runInNewContext(call, { svgEditor: config })
      config.load()
      return config
    }

    it('takes noDefaultExtensions, and loads the default extensions without it', () => {
      expect(openedPage('?noDefaultExtensions=true').curConfig.extensions).toEqual([])
      const { curConfig, defaultExtensions } = openedPage('')
      expect(curConfig.extensions).toEqual(defaultExtensions)
    })

    it('takes the text "false" of noDefaultExtensions as no', () => {
      const { curConfig, defaultExtensions } = openedPage('?noDefaultExtensions=false')
      expect(curConfig.extensions).toEqual(defaultExtensions)
    })

    it('does not take scripts, sites or a folder', () => {
      const { curConfig, defaultConfig } = openedPage('?userExtensions=given&allowedOrigins=given&extPath=given')
      expect(curConfig).toMatchObject({ userExtensions: [], allowedOrigins: [], extPath: defaultConfig.extPath })
    })
  })

  describe('that are a yes or no', () => {
    const { defaultConfig, defaultPrefs } = newConfig()
    const isYesOrNo = (key: string) => typeof { ...defaultPrefs, ...defaultConfig }[key] === 'boolean'
    const valueOf = (config: ConfigObj, key: string) => key in config.curConfig ? config.curConfig[key] : config.pref(key)

    it.each(FROM_ADDRESS.filter(isYesOrNo))('takes the text "false" of %s as no, and only that text', (key) => {
      expect(valueOf(opened(`?${key}=false`), key)).toBe(false)
      for (const text of ['true', '1', 'no']) { expect(valueOf(opened(`?${key}=${text}`), key)).toBe(text) }
    })

    it('are not those with a number or a text', () => {
      expect(opened('?canvasName=false&maxUndoHistory=false').curConfig).toMatchObject({ canvasName: 'false', maxUndoHistory: 'false' })
    })

    it.each(HOST_ONLY.filter(isYesOrNo))('cannot be switched off when the host has %s, also where the host lets the address change things', (key) => {
      history.replaceState(null, '', `/editor/index.html?${key}=false`)
      const config = newConfig()
      config.setConfig({ [key]: true }, { allowInitialUserOverride: true })
      config.load()
      expect(config.curConfig[key]).toBe(true)
    })
  })

  // Nothing has read them for years, but a page can still have them.
  it.each(['avoidClientSide', 'avoidClientSideDownload', 'avoidClientSideOpen'])('goes on without %s, which is no setting any more', (key) => {
    expect(opened('', { [key]: true, baseUnit: 'cm' }).curConfig).toEqual(opened('', { baseUnit: 'cm' }).curConfig)
    expect(opened(`?${key}=true&baseUnit=cm`).curConfig).toEqual(opened('?baseUnit=cm').curConfig)
  })

  it('still takes what the documents promise', () => {
    const { curConfig } = opened('?noDefaultExtensions=true&noStorageOnLoad=true&baseUnit=cm&dimensions=300,240')
    expect(curConfig).toMatchObject({
      noDefaultExtensions: 'true', noStorageOnLoad: 'true', baseUnit: 'cm', dimensions: ['300', '240'], extensions: []
    })
  })
})

describe('the folder of the extensions', () => {
  const OTHER = 'https://other.example/extensions'

  it('is the one beside the editor when nobody sets it', () => {
    expect(opened('').extensionFolder()).toBe(newConfig().defaultConfig.extPath)
  })

  it('is found and checked also in a browser without URL.canParse', () => {
    const canParse = Object.getOwnPropertyDescriptor(URL, 'canParse')
    Object.defineProperty(URL, 'canParse', { value: undefined, configurable: true })
    try {
      expect(URL.canParse).toBeUndefined()
      const config = opened('')
      expect(config.extensionFolder()).toBe(config.defaultConfig.extPath)
      config.curConfig.extPath = 'http://'
      expect(() => config.extensionFolder()).toThrow('The folder of the extensions is not one of this site')
    } finally {
      // The test environment inherits it, so there may be none to put back
      if (canParse) { Object.defineProperty(URL, 'canParse', canParse) } else { Reflect.deleteProperty(URL, 'canParse') }
    }
    expect(URL.canParse('http://')).toBe(false)
  })

  it.each([OTHER, '//other.example/extensions', './own', 'blob:given'])('is %s when the host\'s page says so', (folder) => {
    expect(opened('', { extPath: folder }).extensionFolder()).toBe(folder)
  })

  it('is the host\'s also when the host lets the address change its settings', () => {
    history.replaceState(null, '', '/editor/index.html?extPath=given')
    const config = newConfig()
    config.setConfig({ extPath: OTHER }, { allowInitialUserOverride: true })
    config.load()
    expect(config.extensionFolder()).toBe(OTHER)
  })

  it('is the host\'s also when the host overwrites nothing', () => {
    history.replaceState(null, '', '/editor/index.html?extPath=given')
    const config = newConfig()
    config.setConfig({ extPath: OTHER }, { overwrite: false })
    config.load()
    expect(config.extensionFolder()).toBe(OTHER)
  })

  it.each([
    OTHER, '//other.example/extensions', '\\\\other.example/extensions', '/\\other.example/extensions',
    'data:text/javascript,', `blob:${location.origin}/given`, `https://${location.host}/extensions`, 'http://'
  ])('is not %s when it came another way', (folder) => {
    const config = opened('')
    config.setConfig({ extPath: folder }, { overwrite: false }) // does nothing, a value is there
    expect(config.extensionFolder()).toBe(config.defaultConfig.extPath)
    config.curConfig.extPath = folder
    expect(() => config.extensionFolder()).toThrow('The folder of the extensions is not one of this site')
  })

  it('does not become the host\'s by a call that changes nothing', () => {
    const config = opened('')
    config.curConfig.extPath = OTHER
    config.setConfig({ extPath: './own' }, { overwrite: false })
    expect(config.curConfig.extPath).toBe(OTHER)
    expect(() => config.extensionFolder()).toThrow('The folder of the extensions is not one of this site')
  })

  it.each(['./own', '/own/extensions', `${location.origin}/own`])('may be %s, on this site, whoever set it', (folder) => {
    const config = opened('')
    config.curConfig.extPath = folder
    expect(config.extensionFolder()).toBe(folder)
  })

  it('is asked for before an extension is loaded', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const configObj = opened('')
    configObj.curConfig.extPath = OTHER
    configObj.curConfig.extensions = ['ext-grid']
    const host = {
      $svgEditor: document.createElement('div'), configObj, svgCanvas: { bind () {}, call () {} }, addExtension: async () => {}
    }
    await Editor.prototype.extAndLocaleFunc.call(host as unknown as Editor)
    expect(errors.mock.calls).toEqual([
      ['Extension failed to load: ext-grid; ', new Error('The folder of the extensions is not one of this site')]
    ])
  })
})
