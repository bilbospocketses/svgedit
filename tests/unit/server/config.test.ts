// @vitest-environment node
import * as fs from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { persistWebPort, readConfig, resolveDataRoot } from '../../../src/server/Config.js'
import { DEFAULT_WEB_PORT, resolveWebPort } from '../../../src/server/resolveWebPort.js'

// The real functions, each of which a row can let fail.
vi.mock('node:fs', async (importOriginal) => {
  const real = await importOriginal<typeof fs>()
  const names = ['writeFileSync', 'renameSync', 'fsyncSync', 'fstatSync', 'fchownSync'] as const
  return { ...real, ...Object.fromEntries(names.map(name => [name, vi.fn(real[name] as (...args: unknown[]) => unknown)])) }
})
const real = await vi.importActual<typeof fs>('node:fs')
const { platform } = process

const tmpDirs: string[] = []
function makeTmpRoot (): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'svgedit-cfg-'))
  tmpDirs.push(dir)
  return dir
}
afterEach(() => {
  vi.resetAllMocks()
  Object.defineProperty(process, 'platform', { value: platform })
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()
    if (dir !== undefined) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('resolveDataRoot', () => {
  it('honors SVGEDIT_DATA_ROOT', () => {
    expect(resolveDataRoot({ SVGEDIT_DATA_ROOT: 'D:/data' }, '/whatever/dist/server')).toBe('D:/data')
  })
  it('falls back to <repo>/.svgedit-data (two levels up from the server dir)', () => {
    const got = resolveDataRoot({}, path.join('repo', 'dist', 'server'))
    expect(got).toBe(path.resolve('repo', '.svgedit-data'))
  })
})

describe('readConfig / persistWebPort', () => {
  it('returns {} for a missing or garbage file', () => {
    const root = makeTmpRoot()
    expect(readConfig(root)).toEqual({})
    fs.writeFileSync(path.join(root, 'config.json'), 'not json', 'utf8')
    expect(readConfig(root)).toEqual({})
  })
  it('round-trips the persisted webPort', () => {
    const root = makeTmpRoot()
    persistWebPort(8123, root)
    expect(readConfig(root)).toEqual({ webPort: 8123 })
  })
  it('creates the data root if it does not exist', () => {
    const root = path.join(makeTmpRoot(), 'nested', 'dir')
    persistWebPort(8100, root)
    expect(readConfig(root).webPort).toBe(8100)
  })
})

/** Lets the next writes of this many characters end like a full disk does: some of it is there, and an error comes. */
const fullDisk = (error = 'ENOSPC') => {
  vi.mocked(fs.writeFileSync).mockImplementation((file, data, options) => {
    real.writeFileSync(file, (data as string).slice(0, 8), options)
    throw Object.assign(new Error(`${error}: write`), { code: error })
  })
}
const refuseRename = (code: string, times = Infinity) => {
  let left = times
  vi.mocked(fs.renameSync).mockImplementation((from, to) => {
    if (left-- > 0) throw Object.assign(new Error(`${code}: rename`), { code, syscall: 'rename' })
    real.renameSync(from, to)
  })
}
const onPlatform = (platform: NodeJS.Platform) => { Object.defineProperty(process, 'platform', { value: platform }) }
const fileIn = (root: string) => path.join(root, 'config.json')
/** A data root with a file that names this port. */
const savedRoot = (port = 8111): string => {
  const root = makeTmpRoot()
  real.writeFileSync(fileIn(root), JSON.stringify({ webPort: port }), 'utf8')
  return root
}

describe('a settings file that cannot be written to the end', () => {
  it('leaves the old port and nothing else in the folder', () => {
    const root = savedRoot()
    fullDisk()
    expect(() => { persistWebPort(8222, root) }).toThrow('ENOSPC')
    expect(readConfig(root)).toEqual({ webPort: 8111 })
    expect(fs.readdirSync(root)).toEqual(['config.json'])
  })

  it('leaves no file when there was none', () => {
    const root = makeTmpRoot()
    fullDisk()
    expect(() => { persistWebPort(8222, root) }).toThrow('ENOSPC')
    expect(fs.readdirSync(root)).toEqual([])
  })

  it('leaves the old port when the disk fails as the file is made safe', () => {
    const root = savedRoot()
    vi.mocked(fs.fsyncSync).mockImplementation(() => { throw Object.assign(new Error('EIO: fsync'), { code: 'EIO' }) })
    expect(() => { persistWebPort(8222, root) }).toThrow('EIO')
    expect(readConfig(root)).toEqual({ webPort: 8111 })
    expect(fs.readdirSync(root)).toEqual(['config.json'])
  })
})

describe('a settings file that is held for a moment on Windows', () => {
  it.each(['EPERM', 'EACCES', 'EBUSY'])('is replaced after two refusals with %s', (code) => {
    const root = savedRoot()
    onPlatform('win32')
    refuseRename(code, 2)
    persistWebPort(8222, root)
    expect(readConfig(root)).toEqual({ webPort: 8222 })
    expect(fs.renameSync).toHaveBeenCalledTimes(3)
    expect(fs.readdirSync(root)).toEqual(['config.json'])
  })

  it('stays as it was when it is held for good, and the caller learns of it after a few tries', () => {
    const root = savedRoot()
    onPlatform('win32')
    refuseRename('EPERM')
    expect(() => { persistWebPort(8222, root) }).toThrow('EPERM')
    expect(fs.renameSync).toHaveBeenCalledTimes(5)
    expect(readConfig(root)).toEqual({ webPort: 8111 })
    expect(fs.readdirSync(root)).toEqual(['config.json'])
  })
})

// Each of these places takes a new port today, and a rename alone would break that.
describe('a settings file that can be written', () => {
  const expectSaved = (root: string) => {
    persistWebPort(8222, root)
    expect(readConfig(root)).toEqual({ webPort: 8222 })
    expect(fs.readdirSync(root), 'nothing is left beside it').toEqual(['config.json'])
  }

  it.each(['EBUSY', 'EPERM', 'EACCES', 'EXDEV'])('is saved where it cannot be replaced, as one that is mounted by itself: %s', (code) => {
    const root = savedRoot()
    onPlatform('linux')
    refuseRename(code)
    expectSaved(root)
  })

  it.each(['linux', 'win32'] as const)('is saved in a folder that takes no new file, on %s', (platform) => {
    const root = savedRoot()
    onPlatform(platform)
    fs.chmodSync(root, 0o555)
    try { expectSaved(root) } finally { fs.chmodSync(root, 0o755) }
  })

  it('stays a link when it is one, and what it names gets the port', () => {
    const [root, other] = [makeTmpRoot(), savedRoot()]
    fs.symlinkSync(path.relative(root, fileIn(other)), fileIn(root))
    expectSaved(root)
    expect(fs.lstatSync(fileIn(root)).isSymbolicLink()).toBe(true)
    expect(readConfig(other)).toEqual({ webPort: 8222 })
    expect(fs.readdirSync(other)).toEqual(['config.json'])
  })

  it('stays a link when what it names is not there yet', () => {
    const [root, other] = [makeTmpRoot(), makeTmpRoot()]
    fs.symlinkSync(fileIn(other), fileIn(root))
    expectSaved(root)
    expect(fs.lstatSync(fileIn(root)).isSymbolicLink()).toBe(true)
    expect(readConfig(other)).toEqual({ webPort: 8222 })
  })

  it('stays one file when it has a second name', () => {
    const [root, other] = [savedRoot(), makeTmpRoot()]
    fs.linkSync(fileIn(root), fileIn(other))
    expectSaved(root)
    expect(readConfig(other)).toEqual({ webPort: 8222 })
  })

  it.each([0o600, 0o640, 0o666])('keeps its mode: %o', (mode) => {
    const root = savedRoot()
    fs.chmodSync(fileIn(root), mode)
    expectSaved(root)
    expect(fs.statSync(fileIn(root)).mode & 0o777).toBe(mode)
  })

  it('keeps its owner, and is written in place where that cannot be given', () => {
    const root = savedRoot()
    const { ino } = fs.statSync(fileIn(root))
    const { fstatSync } = real
    vi.mocked(fs.fstatSync).mockImplementation(((fd: number) => Object.assign(fstatSync(fd), { uid: 12345 })) as typeof fs.fstatSync)
    vi.mocked(fs.fchownSync).mockImplementation(() => { throw Object.assign(new Error('EPERM: fchown'), { code: 'EPERM' }) })
    onPlatform('linux')
    expectSaved(root)
    expect(fs.statSync(fileIn(root)).ino, 'the same file').toBe(ino)
  })
})

it('a settings file that must not be written is not replaced either', () => {
  const root = savedRoot()
  fs.chmodSync(fileIn(root), 0o444)
  expect(() => { persistWebPort(8222, root) }).toThrow(/EACCES|EPERM/)
  expect(readConfig(root)).toEqual({ webPort: 8111 })
  expect(fs.readdirSync(root)).toEqual(['config.json'])
})

describe('the log', () => {
  /** What the server writes to its log while it reads the settings. */
  const logOf = (root: string): string => {
    const log = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    try {
      expect(readConfig(root)).toEqual({})
      return log.mock.calls.map(([text]) => String(text)).join('')
    } finally { log.mockRestore() }
  }

  it.each([
    ['half of it', '{\n  "webPort": 81', 'it is not whole JSON'],
    ['nothing', '', 'it is not whole JSON'],
    ['another text', 'secret words', 'it is not whole JSON'],
    ['a list', '["secret"]', 'it holds no settings'],
    ['a text in quotes', '"secret"', 'it holds no settings'],
    ['null', 'null', 'it holds no settings'],
    ['a port as text', '{"webPort": "8123"}', 'its webPort is not a whole number'],
    ['a port with a fraction', '{"webPort": 81.5}', 'its webPort is not a whole number'],
    ['a port above the last one', '{"webPort": 70000}', 'its webPort is not between 1 and 65535'],
    ['port 0', '{"webPort": 0}', 'its webPort is not between 1 and 65535'],
    ['a port below 0', '{"webPort": -5}', 'its webPort is not between 1 and 65535']
  ])('names a file with %s, and why, and never what it says', (_, content, reason) => {
    const root = makeTmpRoot()
    fs.writeFileSync(fileIn(root), content, 'utf8')
    expect(logOf(root)).toBe(`svgedit server could not read its settings, ${fileIn(root)}: ${reason}\n`)
  })

  it('names a file that cannot be opened', () => {
    const root = makeTmpRoot()
    fs.mkdirSync(fileIn(root))
    expect(logOf(root)).toBe(`svgedit server could not read its settings, ${fileIn(root)}: EISDIR\n`)
  })

  it('has nothing on a file that is missing, or that names no port', () => {
    const root = makeTmpRoot()
    expect(logOf(root)).toBe('')
    expect(logOf(path.join(root, 'no', 'folder'))).toBe('')
    fs.writeFileSync(fileIn(root), '{"another": "key"}', 'utf8')
    expect(logOf(root)).toBe('')
  })

  it.each([
    ['half of it', '{\n  "webPort": 81', 'it is not whole JSON'],
    ['a port above the last one', '{"webPort": 70000}', 'its webPort is not between 1 and 65535'],
    ['port 0', '{"webPort": 0}', 'its webPort is not between 1 and 65535'],
    ['a port below 0', '{"webPort": -5}', 'its webPort is not between 1 and 65535']
  ])('names a file with %s once at a start, which goes on with the usual port and saves it', async (_, content, reason) => {
    const root = makeTmpRoot()
    fs.writeFileSync(fileIn(root), content, 'utf8')
    const log = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    const port = await resolveWebPort({}, root)
    const lines = log.mock.calls.map(([text]) => String(text))
    log.mockRestore()
    expect(port).toBeGreaterThanOrEqual(DEFAULT_WEB_PORT)
    expect(lines).toEqual([`svgedit server could not read its settings, ${fileIn(root)}: ${reason}\n`])
    expect(readConfig(root)).toEqual({ webPort: port })
  })
})
