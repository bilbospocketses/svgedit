// @vitest-environment node
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { changedFiles, checkInstall, fileStates, stopApp, whoElseCanWrite, withOtherNode, type AclItem, type InstallSteps } from '../../../../scripts/release/check-msi.js'

const SYSTEM = 'S-1-5-18'
const ADMINISTRATORS = 'S-1-5-32-544'
const TRUSTED_INSTALLER = 'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464'
const CREATOR_OWNER = 'S-1-3-0'
const USERS = 'S-1-5-32-545'
const EVERYONE = 'S-1-1-0'
const APP_PACKAGES = 'S-1-15-2-1'

const FULL = 0x1f01ff
const MODIFY = 0x1301bf
const READ_AND_RUN = 0x1200a9
/** As .NET reports GENERIC_READ | GENERIC_EXECUTE, a negative number. */
const GENERIC_READ_AND_RUN = 0xa0000000 | 0

const allow = (sid: string, rights: number) => ({ sid, rights, allow: true })
const EXE = 'C:\\Program Files\\SvgEdit\\current\\svgedit.exe'
const programFiles = (path = EXE): AclItem => ({
  path,
  owner: SYSTEM,
  rules: [
    allow(TRUSTED_INSTALLER, FULL), allow(SYSTEM, FULL), allow(ADMINISTRATORS, FULL), allow(CREATOR_OWNER, 0x10000000),
    allow(USERS, READ_AND_RUN), allow(USERS, GENERIC_READ_AND_RUN), allow(APP_PACKAGES, READ_AND_RUN)
  ]
})
const withRule = (rule: AclItem['rules'][number]): AclItem => {
  const item = programFiles()
  return { ...item, rules: [...item.rules, rule] }
}

describe('who can write to the install folder', () => {
  it('accepts what Program Files gives by default', () => {
    expect(whoElseCanWrite([programFiles('C:\\Program Files\\SvgEdit'), programFiles()], EXE)).toEqual([])
  })

  it.each([
    ['Modify', MODIFY], ['Full control', FULL], ['write data', 0x2], ['append data', 0x4], ['write extended attributes', 0x10],
    ['delete children', 0x40], ['write attributes', 0x100], ['delete', 0x10000], ['change permissions', 0x40000],
    ['take ownership', 0x80000], ['generic all', 0x10000000], ['generic write', 0x40000000]
  ])('names the account, the item and the right for %s', (_name, rights) => {
    const [problem, ...rest] = whoElseCanWrite([programFiles('C:\\Program Files\\SvgEdit'), withRule(allow(USERS, rights))], EXE)
    expect(rest).toEqual([])
    expect(problem).toBe(`${EXE}: ${USERS} can write (0x${rights.toString(16)})`)
  })

  it.each([EVERYONE, 'S-1-5-4', 'S-1-5-21-1-2-3-1001', APP_PACKAGES])('refuses any other account, such as %s', sid => {
    expect(whoElseCanWrite([withRule(allow(sid, MODIFY))], EXE)).toHaveLength(1)
  })

  it('does not count a right that is denied', () => {
    expect(whoElseCanWrite([withRule({ sid: USERS, rights: MODIFY, allow: false })], EXE)).toEqual([])
  })

  it('refuses another owner, who could change the permissions', () => {
    expect(whoElseCanWrite([{ ...programFiles(), owner: 'S-1-5-21-1-2-3-1001' }], EXE)).toEqual([`${EXE}: owned by S-1-5-21-1-2-3-1001`])
  })

  it('never passes a list that does not hold the app', () => {
    expect(() => whoElseCanWrite([], EXE)).toThrow(`${EXE} was not read`)
    expect(() => whoElseCanWrite([programFiles('C:\\Program Files\\SvgEdit')], EXE)).toThrow(`${EXE} was not read`)
  })
})

describe('files the app changes in its install folder', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'svgedit-msi-'))
    mkdirSync(join(dir, 'current'))
    writeFileSync(join(dir, 'current', 'svgedit.exe'), 'app')
    writeFileSync(join(dir, 'Update.exe'), 'update')
  })
  afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

  it('sees none when nothing changed', () => {
    expect(fileStates(dir).size).toBe(2)
    expect(changedFiles(fileStates(dir), fileStates(dir))).toEqual([])
  })

  it('names what was added, changed and removed', () => {
    const before = fileStates(dir)
    writeFileSync(join(dir, 'current', 'svgedit-launcher.log'), 'line')
    writeFileSync(join(dir, 'current', 'svgedit.exe'), 'other app')
    rmSync(join(dir, 'Update.exe'))
    expect(changedFiles(before, fileStates(dir)).sort()).toEqual([
      join(dir, 'Update.exe'), join(dir, 'current', 'svgedit-launcher.log'), join(dir, 'current', 'svgedit.exe')
    ].sort())
  })
})

describe('the check of an installed MSI', () => {
  const steps = (overrides: Partial<InstallSteps> = {}): { steps: InstallSteps; done: string[] } => {
    const done: string[] = []
    const step = <T>(name: string, value: T) => (): T => { done.push(name); return value }
    return {
      done,
      steps: {
        exe: EXE,
        install: step('install', undefined),
        start: step('start', Promise.resolve()),
        files: step('files', new Map([[EXE, '1']])),
        readAcl: step('readAcl', [programFiles()]),
        uninstall: step('uninstall', undefined),
        ...overrides
      }
    }
  }

  it('reads the permissions after the app has run, and uninstalls it', async () => {
    const { steps: all, done } = steps()
    await checkInstall(all)
    expect(done).toEqual(['install', 'files', 'start', 'files', 'readAcl', 'uninstall'])
  })

  it.each<[string, Partial<InstallSteps>, string]>([
    ['another account can write', { readAcl: () => [withRule(allow(USERS, MODIFY))] }, `${USERS} can write`],
    ['the app does not start', { start: () => Promise.reject(new Error('the app ended with code 1')) }, 'the app ended with code 1'],
    ['the permissions cannot be read', { readAcl: () => { throw new Error('access is denied') } }, 'access is denied']
  ])('fails when %s, and still uninstalls it', async (_name, overrides, message) => {
    const { steps: all, done } = steps(overrides)
    await expect(checkInstall(all)).rejects.toThrow(message)
    expect(done.at(-1)).toBe('uninstall')
  })

  it('reads and reports the permissions even when the app failed', async () => {
    const { steps: all, done } = steps({
      start: () => Promise.reject(new Error('taskkill ended with 128')),
      readAcl: () => [withRule(allow(USERS, MODIFY))]
    })
    await expect(checkInstall(all)).rejects.toThrow(/taskkill ended with 128\n.*can write/)
    expect(done).toEqual(['install', 'files', 'files', 'uninstall'])
  })

  it('fails when the app changed a file in its folder', async () => {
    let read = 0
    const { steps: all } = steps({ files: () => new Map([[EXE, '1'], ...(read++ === 0 ? [] : [['C:\\new.log', '1'] as const])]) })
    await expect(checkInstall(all)).rejects.toThrow('the app changed C:\\new.log')
  })

  it('reports a failed uninstall next to what failed before it', async () => {
    const { steps: all } = steps({
      readAcl: () => [withRule(allow(USERS, MODIFY))],
      uninstall: () => { throw new Error('msiexec /x ended with 1603') }
    })
    await expect(checkInstall(all)).rejects.toThrow(/can write.*\n.*msiexec \/x ended with 1603/)
  })
})

describe('the other Node in the data folder', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'svgedit-node-')) })
  afterEach(() => { rmSync(dir, { recursive: true, force: true }) })
  const others = (): string[] => [join(dir, 'dependencies', 'node', 'node.exe'), join(dir, 'dependencies', 'node', 'bin', 'node.exe')]

  it('is there while the app runs, and gone afterwards', async () => {
    await withOtherNode(dir, () => {
      expect(others().map(file => readFileSync(file, 'utf8'))).toEqual(['not a program', 'not a program'])
      return Promise.resolve()
    })
    expect(readdirSync(dir)).toEqual([])
  })

  it('is gone when the app failed too, and the failure is passed on', async () => {
    await expect(withOtherNode(dir, () => Promise.reject(new Error('the app ended')))).rejects.toThrow('the app ended')
    expect(readdirSync(dir)).toEqual([])
  })

  it('never replaces a folder that is already there', async () => {
    mkdirSync(join(dir, 'dependencies'))
    await expect(withOtherNode(dir, () => Promise.resolve())).rejects.toThrow('is already there')
    expect(existsSync(join(dir, 'dependencies'))).toBe(true)
  })
})

describe('stopping the app', () => {
  /** An app that is gone after `checks` looks at it. */
  const run = async (status: number | null, checks: number): Promise<{ kills: number; waits: number }> => {
    const count = { kills: 0, waits: 0 }
    let looks = 0
    await stopApp(() => { count.kills++; return status }, () => Promise.resolve(looks++ >= checks), () => { count.waits++; return Promise.resolve() })
    return count
  }

  it.each([0, 1, 128, null])('is done when the app is gone, though taskkill ended with %s', async status => {
    expect(await run(status, 0)).toEqual({ kills: 1, waits: 0 })
  })
  it('waits as long as it takes after taskkill worked', async () => {
    expect(await run(0, 500)).toEqual({ kills: 1, waits: 500 })
  })
  it('tries again when taskkill failed and the app still runs', async () => {
    expect(await run(128, 2)).toEqual({ kills: 3, waits: 2 })
  })
  it('fails when the app never ends', async () => {
    await expect(run(128, Infinity)).rejects.toThrow('taskkill ended with 128, and the app still runs')
  })
})

describe('the launcher', () => {
  const LAUNCHER = fileURLToPath(new URL('../../../../launcher/', import.meta.url))
  const FORBIDDEN = /\bx?i?cacls\b|takeown|S-1-5-11\b|\/grant\b|Set-Acl|\b(?:SetNamedSecurityInfo|SetSecurityInfo|SetEntriesInAcl|SetFileSecurity|SetKernelObjectSecurity)/i

  it('never opens a folder to other accounts', () => {
    const sources = readdirSync(join(LAUNCHER, 'src'), { recursive: true, encoding: 'utf8' }).filter(file => file.endsWith('.rs'))
    expect(sources).toContain('main.rs')
    const found = [...sources.map(file => join('src', file)), 'build.rs', 'Cargo.toml']
      .flatMap(file => readFileSync(join(LAUNCHER, file), 'utf8').split('\n').flatMap((line, i) => FORBIDDEN.test(line) ? [`${file}:${i + 1}: ${line.trim()}`] : []))
    expect(found).toEqual([])
  })

  it.each(['icacls.exe', '"*S-1-5-11"', '"{}" /grant {}:(OI)(CI)M', 'SetNamedSecurityInfoW('])('would notice %s', text => {
    expect(text).toMatch(FORBIDDEN)
  })
})
