import ConfigObj, { regexEscape } from '../../src/editor/ConfigObj.js'

type EditorInstance = ConstructorParameters<typeof ConfigObj>[0]
type Prefs = ConfigObj['defaultPrefs']

describe('ConfigObj', () => {
  const stubEditor = () => ({
    storage: {
      map: new Map(),
      getItem (k: string) { return this.map.get(k) },
      setItem (k: string, v: string) { this.map.set(k, v) }
    },
    loadFromDataURI: () => { (stubEditor as unknown as { loaded: string }).loaded = 'data' },
    loadFromString: () => { (stubEditor as unknown as { loaded: string }).loaded = 'string' },
    loadFromURL: () => { (stubEditor as unknown as { loaded: string }).loaded = 'url' }
  })

  it('escapes regex characters', () => {
    expect(regexEscape('a+b?')).toBe('a\\+b\\?')
  })

  it('loadContentAndPrefs cookie path keeps the default when no cookie is present (#18)', () => {
    const editor = { ...stubEditor(), storage: null }
    const cfg = new ConfigObj(editor as unknown as EditorInstance)
    cfg.curConfig.forceStorage = true
    cfg.defaultPrefs = { _m8bTestPref: 'origdefault' } as unknown as Prefs
    cfg.loadContentAndPrefs()
    // No `svg-edit-_m8bTestPref` cookie exists; the cookie path must preserve the
    // default (it used to clobber it with ''), matching the storage path's `if (val)`.
    expect(cfg.defaultPrefs._m8bTestPref).toBe('origdefault')
  })

  it('merges defaults and respects allowInitialUserOverride', () => {
    const editor = stubEditor()
    const cfg = new ConfigObj(editor as unknown as EditorInstance)
    cfg.setConfig({ gridSnapping: true, userExtensions: ['custom'] })
    cfg.setupCurConfig()

    expect(cfg.curConfig.gridSnapping).toBe(true)
    expect(cfg.curConfig.extensions).toContain('ext-grid')
    expect(cfg.curConfig.extensions.includes('custom') || (cfg.curConfig.userExtensions as unknown as string[]).includes('custom')).toBe(true)

    cfg.setConfig({ lang: 'fr' }, { allowInitialUserOverride: true })
    expect(cfg.defaultPrefs.lang).toBe('fr')
  })

  it('prefers existing values when overwrite is false', () => {
    const editor = stubEditor()
    const cfg = new ConfigObj(editor as unknown as EditorInstance)
    cfg.curConfig.preventAllURLConfig = true
    cfg.curPrefs.lang = 'es'

    cfg.setConfig({ lang: 'de', gridColor: '#fff', extensions: ['x'] }, { overwrite: false })
    expect(cfg.curPrefs.lang).toBe('es')
    expect(cfg.curConfig.gridColor).toBeUndefined()
    expect(cfg.curConfig.extensions).toEqual([])
  })

  it('honors per-branch skip conditions with overwrite:false (no preventAllURLConfig)', () => {
    const cfg = new ConfigObj(stubEditor() as unknown as EditorInstance)
    // Pre-set values that each branch's guard should refuse to overwrite.
    cfg.curPrefs.lang = 'es' // pref already set -> pref branch skips
    cfg.curConfig.gridColor = '#abc' // config own-prop set -> config branch skips
    cfg.curConfig.lockExtensions = true // extensions locked -> array branch skips

    cfg.setConfig({
      lang: 'de',
      gridColor: '#fff',
      extensions: ['x'],
      allowedOrigins: ['https://evil.example'] // allowedOrigins always skipped on overwrite:false
    }, { overwrite: false })

    expect(cfg.curPrefs.lang).toBe('es')
    expect(cfg.curConfig.gridColor).toBe('#abc')
    expect(cfg.curConfig.extensions).not.toContain('x')
    expect(cfg.curConfig.allowedOrigins ?? []).not.toContain('https://evil.example')
  })

  it('#31 coerces a stored boolean pref string back to a boolean', () => {
    const editor = stubEditor()
    editor.storage.setItem('svg-edit-myBool', 'true')
    const cfg = new ConfigObj(editor as unknown as EditorInstance)
    cfg.curConfig.forceStorage = true
    cfg.defaultPrefs = { myBool: false } as unknown as Prefs
    cfg.loadContentAndPrefs()
    // Was a truthy 'true' string before #31; now a real boolean.
    expect(cfg.defaultPrefs.myBool).toBe(true)
  })

  it('#31 coerces a stored numeric pref to a number and leaves strings as strings', () => {
    const editor = stubEditor()
    editor.storage.setItem('svg-edit-myNum', '42')
    editor.storage.setItem('svg-edit-myStr', 'hello')
    const cfg = new ConfigObj(editor as unknown as EditorInstance)
    cfg.curConfig.forceStorage = true
    cfg.defaultPrefs = { myNum: 0, myStr: 'def' } as unknown as Prefs
    cfg.loadContentAndPrefs()
    expect(cfg.defaultPrefs.myNum).toBe(42)
    expect(cfg.defaultPrefs.myStr).toBe('hello')
  })
  describe('what a person chose for the grid, the rulers and the unit', () => {
    const CHOSEN = { gridSnapping: 'true', snappingStep: '2.5', gridColor: '#00aa00', showRulers: 'false', baseUnit: 'mm' }
    const READ = { gridSnapping: true, snappingStep: 2.5, gridColor: '#00aa00', showRulers: false, baseUnit: 'mm' }

    /** The settings of an editor that starts with these ones stored, on a page that has set `host`. */
    const started = (host: Record<string, unknown> = {}) => {
      const editor = stubEditor()
      for (const [key, value] of Object.entries(CHOSEN)) editor.storage.setItem(`svg-edit-${key}`, value)
      const cfg = new ConfigObj(editor as unknown as EditorInstance)
      cfg.setConfig({ forceStorage: true, ...host })
      cfg.load()
      return cfg.curConfig
    }

    it('is read from the storage, each of its own kind', () => {
      expect(started()).toMatchObject(READ)
    })

    it('is read from the cookies where there is no storage', () => {
      const editor = { ...stubEditor(), storage: null }
      const cookies = Object.entries(CHOSEN).map(([key, value]) => `svg-edit-${key}=${encodeURIComponent(value)}`)
      try {
        cookies.forEach((cookie) => { document.cookie = cookie })
        const cfg = new ConfigObj(editor as unknown as EditorInstance)
        cfg.setConfig({ forceStorage: true })
        cfg.load()
        expect(cfg.curConfig).toMatchObject(READ)
      } finally {
        cookies.forEach((cookie) => { document.cookie = `${cookie}; expires=Thu, 01 Jan 1970 00:00:00 GMT` })
      }
    })

    it('gives way to what the host\'s page sets, also when that is the usual value', () => {
      const host = { gridSnapping: false, snappingStep: 10, gridColor: '#000', showRulers: true, baseUnit: 'px' }
      expect(started(host)).toMatchObject(host)
      expect(started({ baseUnit: 'cm' })).toMatchObject({ ...READ, baseUnit: 'cm' })
    })
  })

  // What is not read here is gone afterwards: leaving the page stores the preferences that it has.
  describe('the stored language', () => {
    /** The language of an editor with French stored, opened with this query on a page that has set `host`. */
    const languageOf = (query: string, host: Record<string, unknown> = {}) => {
      const editor = stubEditor()
      editor.storage.setItem('svg-edit-lang', 'fr')
      history.replaceState(null, '', `/${query}`)
      document.cookie = 'svgeditstore=prefsOnly'
      try {
        const cfg = new ConfigObj(editor as unknown as EditorInstance)
        cfg.setConfig(host)
        cfg.load()
        return cfg.pref('lang')
      } finally {
        document.cookie = 'svgeditstore=; expires=Thu, 01 Jan 1970 00:00:00 GMT'
        history.replaceState(null, '', '/')
      }
    }

    it.each(['source=<svg/>', 'source=data:image/svg%2Bxml,<svg/>', 'url=a.svg'])('is read beside ?%s', (query) => {
      expect(languageOf(`?${query}`)).toBe('fr')
      expect(languageOf(`?${query}&lang=de`), 'the address has another').toBe('de')
      expect(languageOf(`?${query}`, { lang: 'de' }), 'the host has another').toBe('de')
      expect(languageOf(`?${query}&noStorageOnLoad=true`), 'nothing may be read').toBe('en')
    })

    it('is read when the host wants that and the address does not', () => {
      expect(languageOf('?noStorageOnLoad=true')).toBe('en')
      expect(languageOf('?noStorageOnLoad=true', { noStorageOnLoad: false })).toBe('fr')
      expect(languageOf('?noStorageOnLoad=false', { noStorageOnLoad: true })).toBe('en')
    })
  })
})
