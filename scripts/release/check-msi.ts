// Installs the MSI, starts the app once, and checks that it runs the Node that ships with it and
// that only administrators can write to its folder. Then it uninstalls the MSI.
//
//   node scripts/release/check-msi.ts [--out <folder>]
//
// Needs scripts/release/pack.ts first, Windows and administrator rights. It is meant for a machine
// that is thrown away, such as a CI runner: the app opens the browser as it does for a user.
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { PRODUCT, ROOT, appVersion, exeName, outFolders, packageFiles, runAsScript } from './product.ts'

/** One file or folder, as read-acl.ps1 prints it. Accounts are SIDs, so no language changes them. */
export interface AclItem {
  path: string
  owner: string
  rules: Array<{ sid: string; allow: boolean; rights: number }>
}

const OWNERS: ReadonlySet<string> = new Set([
  'S-1-5-18', // SYSTEM
  'S-1-5-32-544', // Administrators
  'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464' // TrustedInstaller
])
/** CREATOR OWNER stands for whoever owns the item, and the owner is checked on its own. */
const WRITERS: ReadonlySet<string> = new Set([...OWNERS, 'S-1-3-0'])

/**
 * Write data, append, write extended attributes, delete children, write attributes, delete, change
 * permissions, take ownership, generic all, generic write.
 */
const WRITE_RIGHTS = 0x2 | 0x4 | 0x10 | 0x40 | 0x100 | 0x10000 | 0x40000 | 0x80000 | 0x10000000 | 0x40000000

/** Every item an account other than an administrator can write to. `exe` must be in the list. */
export function whoElseCanWrite (items: AclItem[], exe: string): string[] {
  if (!items.some(({ path }) => path.toLowerCase() === exe.toLowerCase())) throw new Error(`${exe} was not read`)
  return items.flatMap(({ path, owner, rules }) => [
    ...(OWNERS.has(owner) ? [] : [`${path}: owned by ${owner}`]),
    ...rules
      .filter(({ sid, allow, rights }) => allow && (rights & WRITE_RIGHTS) !== 0 && !WRITERS.has(sid))
      .map(({ sid, rights }) => `${path}: ${sid} can write (0x${(rights >>> 0).toString(16)})`)
  ])
}

/** The size and time of every file under a folder, by path. */
export function fileStates (folder: string): Map<string, string> {
  const files = readdirSync(folder, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile())
  return new Map(files.map(entry => {
    const path = join(entry.parentPath, entry.name)
    const { size, mtimeMs } = statSync(path)
    return [path, `${size} ${mtimeMs}`]
  }))
}

export function changedFiles (before: Map<string, string>, after: Map<string, string>): string[] {
  return [...new Set([...before.keys(), ...after.keys()])].filter(path => before.get(path) !== after.get(path))
}

export interface InstallSteps {
  exe: string
  install: () => void
  /** Starts the app, waits until it answers, and stops it. */
  start: () => Promise<void>
  files: () => Map<string, string>
  readAcl: () => AclItem[]
  uninstall: () => void
}

export async function checkInstall ({ exe, install, start, files, readAcl, uninstall }: InstallSteps): Promise<void> {
  const problems: string[] = []
  const attempt = async (step: () => void | Promise<void>): Promise<void> => {
    try { await step() } catch (error) { problems.push(error instanceof Error ? error.message : String(error)) }
  }
  install()
  await attempt(async () => {
    const before = files()
    await attempt(start)
    problems.push(...changedFiles(before, files()).map(path => `the app changed ${path}`))
  })
  // On its own, so that nothing above can keep the permissions from being read.
  await attempt(() => { problems.push(...whoElseCanWrite(readAcl(), exe)) })
  await attempt(uninstall)
  if (problems.length > 0) throw new Error(problems.join('\n  '))
}

/**
 * Runs `run` with another node.exe in the app's data folder. It is not a program, so an app that
 * chose it could not start its server.
 */
export async function withOtherNode (dataFolder: string, run: () => Promise<void>): Promise<void> {
  const folder = join(dataFolder, 'dependencies')
  if (existsSync(folder)) throw new Error(`${folder} is already there. Use a machine without svgedit`)
  try {
    for (const file of [join(folder, 'node', 'node.exe'), join(folder, 'node', 'bin', 'node.exe')]) {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, 'not a program')
    }
    await run()
  } finally {
    rmSync(folder, { recursive: true, force: true })
  }
}

/**
 * Ends the app. `kill` returns taskkill's status, which is also an error when a program under the
 * app, such as the browser, ends by itself at that moment. So only `gone` decides.
 */
export async function stopApp (kill: () => number | null, gone: () => Promise<boolean>, wait: () => Promise<unknown>): Promise<void> {
  const TRIES = 10
  let status: number | null = null
  for (let tries = 0; tries < TRIES; tries++) {
    status = kill()
    do {
      if (await gone()) return
      await wait()
    } while (status === 0) // It worked, so the app is on its way out, however long that takes.
  }
  if (!await gone()) throw new Error(`taskkill ended with ${status}, and the app still runs`)
}

const PORT = 18_100

async function answers (): Promise<boolean> {
  try { return (await fetch(`http://127.0.0.1:${PORT}/healthz`)).ok } catch { return false }
}

async function startOnce (exe: string): Promise<void> {
  const app = spawn(exe, { env: { ...process.env, SVGEDIT_WEB_PORT: String(PORT) }, stdio: 'ignore' })
  await once(app, 'spawn')
  // No time limit: stall-watch.ps1 stops this step when nothing moves any more.
  while (!await answers()) {
    if (app.exitCode !== null) throw new Error(`the app ended with code ${app.exitCode} before it answered`)
    await sleep(1000)
  }
  // The whole tree, or the server would still hold files that the uninstall removes.
  await stopApp(
    // Once the app has ended, its process ID may belong to another program.
    () => app.exitCode !== null ? 0 : spawnSync('taskkill.exe', ['/T', '/F', '/PID', String(app.pid)], { stdio: 'inherit' }).status,
    async () => app.exitCode !== null && !await answers(),
    () => sleep(1000)
  )
}

function msiexec (action: '/i' | '/x', msi: string, log: string): void {
  const { status, error } = spawnSync('msiexec.exe', [action, msi, '/qn', '/norestart', '/l*v', log], { stdio: 'inherit' })
  if (error !== undefined) throw error
  const RESTART_NEEDED = 3010
  if (status === 0 || status === RESTART_NEEDED) return
  const lines = existsSync(log) ? readFileSync(log, 'utf16le').trimEnd().split(/\r?\n/).slice(-60) : []
  throw new Error([`msiexec ${action} ended with ${status}`, ...lines].join('\n'))
}

await runAsScript(import.meta.url, 'check-msi', async () => {
  if (process.platform !== 'win32') throw new Error('an MSI installs only on Windows')
  const { values } = parseArgs({ options: { out: { type: 'string' } } })
  const { packages, cache } = outFolders(values.out)
  const msi = join(packages, packageFiles('win32', appVersion())[0] ?? '')
  const folder = join(process.env['ProgramFiles'] ?? 'C:\\Program Files', PRODUCT.id)
  if (existsSync(folder)) throw new Error(`${folder} is already there. Use a machine without svgedit`)
  const dataFolder = join(process.env['ProgramData'] ?? 'C:\\ProgramData', 'svgedit')
  const exe = join(folder, 'current', exeName('win32'))
  await checkInstall({
    exe,
    install: () => { msiexec('/i', msi, join(cache, 'msi-install.log')) },
    start: () => withOtherNode(dataFolder, () => startOnce(exe)),
    files: () => fileStates(folder),
    readAcl: () => {
      const script = join(ROOT, 'scripts', 'release', 'read-acl.ps1')
      const json = execFileSync('pwsh', ['-NoProfile', '-File', script, '-Folder', folder], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'inherit'] })
      const items = JSON.parse(json) as AclItem[]
      console.log(`Read the permissions of ${items.length} files and folders`)
      return items
    },
    uninstall: () => {
      msiexec('/x', msi, join(cache, 'msi-uninstall.log'))
      if (existsSync(exe)) throw new Error(`${exe} is still there after the uninstall`)
    }
  })
  console.log(`The app ran its own Node, and only administrators can write to ${folder}`)
})
