// @vitest-environment node
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { VPK_PACKAGE, VPK_VERSION, installVpk, type VpkOptions } from '../../../../scripts/release/vpk.js'

const GOOD = 'the vpk package'
const PINNED = { url: 'https://nuget.test/vpk.nupkg', sha256: createHash('sha256').update(GOOD).digest('hex') }
const PACKAGE = `vpk.${VPK_VERSION}.nupkg`

let cacheDir: string
let downloads: number
let calls: Array<{ file: string; args: string[]; env: NodeJS.ProcessEnv }>
beforeEach(() => {
  cacheDir = mkdtempSync(join(tmpdir(), 'svgedit-vpk-'))
  downloads = 0
  calls = []
})
afterEach(() => { rmSync(cacheDir, { recursive: true, force: true }) })

const value = (args: string[], name: string): string => args[args.indexOf(name) + 1] ?? ''
const answer = (body: string) => (): Promise<Response> => { downloads++; return Promise.resolve(new Response(body)) }
/** The files dotnet leaves: the command, the package it came from, and the unpacked package. */
const installed = (folder: string) => ({
  command: join(folder, 'vpk'),
  nupkg: join(folder, '.store', 'vpk', VPK_VERSION, 'vpk', VPK_VERSION, PACKAGE),
  dll: join(folder, '.store', 'vpk', VPK_VERSION, 'vpk', VPK_VERSION, 'tools', 'vpk.dll')
})
/** Installs like dotnet: from the feed in the config file it is given, or from `source` if that wins. */
const dotnet = (source?: string) => (file: string, args: string[], env: NodeJS.ProcessEnv): void => {
  calls.push({ file, args, env })
  const folder = value(args, '--tool-path')
  expect(existsSync(folder)).toBe(false)
  const bytes = source ?? readFileSync(join(dirname(value(args, '--configfile')), 'feed', PACKAGE), 'utf8')
  const { command, nupkg, dll } = installed(folder)
  mkdirSync(dirname(dll), { recursive: true })
  writeFileSync(command, 'command')
  writeFileSync(nupkg, bytes)
  writeFileSync(dll, `unpacked from ${bytes}`)
}
const install = (options: Partial<VpkOptions> = {}): Promise<string> =>
  installVpk({ cacheDir, platform: 'linux', pin: PINNED, download: { fetch: answer(GOOD) }, run: dotnet(), ...options })

describe('the vpk package', () => {
  it('is pinned to one version on nuget.org, by its content', () => {
    expect(VPK_PACKAGE.url).toBe(`https://api.nuget.org/v3-flatcontainer/vpk/${VPK_VERSION}/vpk.${VPK_VERSION}.nupkg`)
    expect(VPK_PACKAGE.sha256).toMatch(/^[0-9a-f]{64}$/)
  })

  it('is never installed when its bytes are wrong', async () => {
    await expect(install({ download: { fetch: answer('other bytes') } })).rejects.toThrow(`${PACKAGE}: SHA-256 is`)
    expect(calls).toEqual([])
  })

  it('is downloaded again when the cached copy was changed', async () => {
    await install()
    writeFileSync(join(cacheDir, PACKAGE), 'changed')
    await install()
    expect(downloads).toBe(2)
    expect(readFileSync(join(cacheDir, PACKAGE), 'utf8')).toBe(GOOD)
  })
})

describe('installing vpk', () => {
  it('returns the command dotnet installed', async () => {
    const command = await install()
    expect(readFileSync(command, 'utf8')).toBe('command')
    expect(calls.map(({ file, args }) => [file, ...args.slice(0, 5)])).toEqual([['dotnet', 'tool', 'install', 'vpk', '--version', VPK_VERSION]])
    expect(command).toBe(join(value(calls[0]?.args ?? [], '--tool-path'), 'vpk'))
  })

  it('looks for vpk.exe on Windows', async () => {
    const run: VpkOptions['run'] = (file, args, env) => {
      dotnet()(file, args, env)
      writeFileSync(join(value(args, '--tool-path'), 'vpk.exe'), 'command')
    }
    expect(await install({ platform: 'win32', run })).toMatch(/vpk\.exe$/)
  })

  it('gives dotnet one source, a folder that holds only the verified package', async () => {
    await install()
    const file = value(calls[0]?.args ?? [], '--configfile')
    const config = readFileSync(file, 'utf8')
    const sources = /<packageSources>([\s\S]*?)<\/packageSources>/.exec(config)?.[1]?.trim().split(/\n\s*/)
    expect(sources).toEqual(['<clear />', '<add key="verified" value="feed" />'])
    expect(config).toMatch(/<fallbackPackageFolders>\s*<clear \/>\s*<\/fallbackPackageFolders>/)
    expect(readdirSync(join(dirname(file), 'feed'))).toEqual([PACKAGE])
    expect(calls[0]?.args.join(' ')).not.toMatch(/--add-source|https?:/)
  })

  it('gives dotnet empty package caches of its own', async () => {
    await install()
    const env: NodeJS.ProcessEnv = calls[0]?.env ?? {}
    for (const name of ['NUGET_PACKAGES', 'NUGET_HTTP_CACHE_PATH']) {
      expect(env[name]?.startsWith(cacheDir), name).toBe(true)
      expect(existsSync(env[name] ?? ''), name).toBe(false)
    }
    expect(env['PATH']).toBe(process.env['PATH'])
  })

  it('refuses a tool that another source supplied for the same version', async () => {
    await expect(install({ run: dotnet('the same version from another source') })).rejects.toThrow(/\.nupkg: SHA-256 is/)
  })

  it('refuses a tool whose package it cannot find', async () => {
    const run: VpkOptions['run'] = (file, args, env) => {
      dotnet()(file, args, env)
      rmSync(installed(value(args, '--tool-path')).nupkg)
    }
    await expect(install({ run })).rejects.toThrow('left no package to check')
  })
})

describe('a tool that is already there', () => {
  it('is never used: a planted one is gone before dotnet runs', async () => {
    const command = await install()
    rmSync(cacheDir, { recursive: true })
    mkdirSync(dirname(command), { recursive: true })
    writeFileSync(command, 'planted')
    await expect(install({ run: () => { /* installs nothing */ } })).rejects.toThrow(`dotnet installed no vpk at ${command}`)
    expect(existsSync(command)).toBe(false)
  })

  it('is replaced as a whole, so a changed file in it does not survive', async () => {
    const { command, dll } = installed(dirname(await install()))
    writeFileSync(dll, 'changed')
    writeFileSync(join(dirname(dll), 'added.dll'), 'added')
    expect(await install()).toBe(command)
    expect(readFileSync(dll, 'utf8')).toBe(`unpacked from ${GOOD}`)
    expect(readdirSync(dirname(dll))).toEqual(['vpk.dll'])
    expect(downloads).toBe(1)
  })

  it('is not taken from a second package planted next to the verified one', async () => {
    await install()
    const feed = join(dirname(value(calls[0]?.args ?? [], '--configfile')), 'feed')
    writeFileSync(join(feed, 'vpk.99.0.0.nupkg'), 'planted')
    await install()
    expect(readdirSync(feed)).toEqual([PACKAGE])
  })
})
