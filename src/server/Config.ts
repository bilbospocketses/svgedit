import { randomUUID } from 'node:crypto'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isPort } from './PortPicker.js'

export interface FlatConfig {
  webPort?: number
}

const serverDir = path.dirname(fileURLToPath(import.meta.url))

/** Resolve the writable-state root. `SVGEDIT_DATA_ROOT` wins; otherwise a dev
 *  fallback at `<repo>/.svgedit-data` (two levels up from `dist/server`).
 *  #7 extends this with the real install layout (%PROGRAMDATA% / /var/opt). */
export function resolveDataRoot (
  env: NodeJS.ProcessEnv = process.env,
  baseDir: string = serverDir
): string {
  const override = env['SVGEDIT_DATA_ROOT']
  if (override !== undefined && override !== '') return override
  return path.resolve(baseDir, '..', '..', '.svgedit-data')
}

function configPath (dataRoot: string): string {
  return path.join(dataRoot, 'config.json')
}

/** Tells the log that the settings are there and cannot be used. Never what the file says. */
function logUnreadable (file: string, reason: string): void {
  process.stderr.write(`svgedit server could not read its settings, ${file}: ${reason}\n`)
}

const codeOf = (err: unknown): string => (err as NodeJS.ErrnoException).code ?? String(err)

/** Read `<dataRoot>/config.json`. A missing file is silent. One that cannot be used counts as empty, and the log names it. */
export function readConfig (dataRoot: string = resolveDataRoot()): FlatConfig {
  const file = configPath(dataRoot)
  let raw: string
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch (err) {
    if (codeOf(err) !== 'ENOENT') logUnreadable(file, codeOf(err))
    return {}
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    // Not the error itself: it quotes the file.
    logUnreadable(file, 'it is not whole JSON')
    return {}
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    logUnreadable(file, 'it holds no settings')
    return {}
  }
  if (!('webPort' in parsed)) return {}
  const wp = parsed.webPort
  const isWhole = typeof wp === 'number' && Number.isInteger(wp)
  if (isWhole && isPort(wp)) return { webPort: wp }
  logUnreadable(file, isWhole ? 'its webPort is not between 1 and 65535' : 'its webPort is not a whole number')
  return {}
}

/** What the system says when a file or a folder does not allow something, and not that a disk is full or broken. */
const REFUSALS = ['EPERM', 'EACCES', 'EBUSY', 'EROFS', 'EXDEV', 'EINVAL', 'ENOSYS', 'ENOTSUP']
const isRefusal = (err: unknown): boolean => REFUSALS.includes(codeOf(err))

const RENAME_TRIES = 5
const RENAME_PAUSE_MS = 50

/** Renames a file over another. On Windows a virus scanner can hold that one for a moment, so there are a few tries. */
function renameOver (from: string, to: string): void {
  for (let tries = 1; ; tries++) {
    try {
      fs.renameSync(from, to)
      return
    } catch (err) {
      if (process.platform !== 'win32' || !isRefusal(err) || tries === RENAME_TRIES) throw err
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RENAME_PAUSE_MS)
    }
  }
}

/**
 * Writes a file whole or not at all: a new one beside it takes its place, with its mode and its owner. A link stays,
 * and what it names is replaced.
 * @returns False, with nothing changed, where the file can be written but not replaced: one that is mounted by itself,
 *   that has a second name, or whose folder takes no new file
 * @throws When the file cannot be written, or the new one could not be finished. The old one is as it was then
 */
function replaceWhole (file: string, text: string): boolean {
  const old = fs.statSync(file, { throwIfNoEntry: false })
  if (old) {
    // A rename would replace a file that must not be written, such as that of another user.
    fs.closeSync(fs.openSync(file, 'r+'))
    if (!old.isFile() || old.nlink > 1) return false
  } else if (fs.lstatSync(file, { throwIfNoEntry: false })) {
    return false // a link to a file that is not there yet
  }
  const target = old ? fs.realpathSync(file) : file
  const temp = `${target}.${randomUUID()}.tmp`
  try {
    const fd = fs.openSync(temp, 'wx')
    try {
      fs.writeFileSync(fd, text, 'utf8')
      if (old) {
        const { uid, gid } = fs.fstatSync(fd)
        if (uid !== old.uid || gid !== old.gid) fs.fchownSync(fd, old.uid, old.gid)
        fs.fchmodSync(fd, old.mode)
      }
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    renameOver(temp, target)
    return true
  } catch (err) {
    fs.rmSync(temp, { force: true })
    // A rename that Windows refuses to the end is a file that is held, and that one takes no text either.
    const isHeld = process.platform === 'win32' && (err as NodeJS.ErrnoException).syscall === 'rename'
    if (isRefusal(err) && !isHeld) return false
    throw err
  }
}

/** Persist `{ webPort }` as `<dataRoot>/config.json`, whole or not at all where the file can be replaced. Other keys are not kept. */
export function persistWebPort (port: number, dataRoot: string = resolveDataRoot()): void {
  fs.mkdirSync(dataRoot, { recursive: true })
  const file = configPath(dataRoot)
  const text = `${JSON.stringify({ webPort: port } satisfies FlatConfig, null, 2)}\n`
  if (!replaceWhole(file, text)) fs.writeFileSync(file, text, 'utf8')
}
