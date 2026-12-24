// @vitest-environment node
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RUNTIME, swapRuntime } from '../../../../scripts/release/appimage-runtime.js'
import { packArguments } from '../../../../scripts/release/pack.js'
import { VPK_VERSION, checkVpkMatchesCrate, crateVersion, ensureVpk } from '../../../../scripts/release/vpk.js'

const REPO = fileURLToPath(new URL('../../../../', import.meta.url))
let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'svgedit-pack-')) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

describe('vpk pack arguments', () => {
  const value = (args: string[], name: string): string | undefined => args[args.indexOf(name) + 1]
  const common = { stageDir: '/stage', packagesDir: '/packages', assetsDir: '/assets' }

  it('makes a per-machine MSI on Windows', () => {
    const args = packArguments({ ...common, platform: 'win32', version: '7.5.0-beta.1' })
    expect(args[0]).toBe('pack')
    expect(value(args, '--packId')).toBe('SvgEdit')
    expect(value(args, '--packTitle')).toBe('SVG Edit')
    expect(value(args, '--packVersion')).toBe('7.5.0-beta.1')
    expect(value(args, '--mainExe')).toBe('svgedit.exe')
    expect(value(args, '--channel')).toBe('beta')
    expect(value(args, '--icon')).toBe(join('/assets', 'svgedit.ico'))
    expect(value(args, '--instLocation')).toBe('PerMachine')
    expect(args).toContain('--msi')
    expect(args).not.toContain('--msiDeploymentTool')
  })

  it('makes an AppImage on Linux, on its own channel, with no Windows options', () => {
    const args = packArguments({ ...common, platform: 'linux', version: '7.5.0' })
    expect(value(args, '--packId')).toBe('SvgEdit')
    expect(value(args, '--packTitle')).toBe('SVG Edit')
    expect(value(args, '--mainExe')).toBe('svgedit')
    expect(value(args, '--channel')).toBe('linux-stable')
    expect(value(args, '--icon')).toBe(join('/assets', 'svgedit.png'))
    expect(value(args, '--categories')).toBe('Graphics;VectorGraphics')
    expect(args).not.toContain('--msi')
    expect(args).not.toContain('--instLocation')
  })
})

describe('vpk version', () => {
  it('suits the velopack crate the launcher is built with', () => {
    const crate = crateVersion(readFileSync(join(REPO, 'launcher/Cargo.lock'), 'utf8'))
    expect(() => { checkVpkMatchesCrate(VPK_VERSION, crate) }).not.toThrow()
  })

  it.each([['1.3.39-g8d2844f', '1.2.0'], ['1.3.39-g8d2844f', '1.3.39-g8d2844f'], ['1.10.0', '1.9.9']])('%s packs an app built with %s', (vpk, crate) => {
    expect(() => { checkVpkMatchesCrate(vpk, crate) }).not.toThrow()
  })

  it.each([['1.2.0', '1.3.39-g8d2844f'], ['1.3.9', '1.3.39'], ['2.0.0', '1.3.39'], ['1.3.39', '2.0.0']])('%s refuses an app built with %s', (vpk, crate) => {
    expect(() => { checkVpkMatchesCrate(vpk, crate) }).toThrow('VPK_VERSION')
  })

  it('reads only the velopack crate\'s version', () => {
    expect(crateVersion('[[package]]\nname = "velopack-x"\nversion = "9.0.0"\n\n[[package]]\nname = "velopack"\nversion = "1.2.3"\n')).toBe('1.2.3')
    expect(() => crateVersion('[[package]]\nname = "other"\nversion = "1.0.0"\n')).toThrow('no velopack crate')
  })
})

describe('ensureVpk', () => {
  const install = (creates: boolean) => {
    const calls: string[][] = []
    return {
      calls,
      run: (file: string, args: string[]): void => {
        calls.push([file, ...args])
        const folder = args[args.indexOf('--tool-path') + 1] ?? ''
        if (!creates) return
        mkdirSync(folder, { recursive: true })
        writeFileSync(join(folder, 'vpk'), '')
      }
    }
  }

  it('installs the pinned version once, in a folder of its own', () => {
    const { calls, run } = install(true)
    const path = ensureVpk({ cacheDir: dir, platform: 'linux', run })
    expect(path).toBe(join(dir, 'vpk', VPK_VERSION, 'vpk'))
    expect(ensureVpk({ cacheDir: dir, platform: 'linux', run })).toBe(path)
    expect(calls).toEqual([['dotnet', 'tool', 'install', 'vpk', '--version', VPK_VERSION, '--tool-path', dirname(path)]])
  })

  it('never falls back to another vpk', () => {
    const { run } = install(false)
    expect(() => ensureVpk({ cacheDir: dir, platform: 'linux', run })).toThrow('dotnet installed no vpk at')
  })
})

describe('AppImage runtime swap', () => {
  const PAYLOAD = 'hsqs and the rest of the filesystem'
  /** A stand-in AppImage: a script that answers --appimage-offset, padding, then the filesystem. */
  const appImage = (offset: number, says = String(offset)): string => {
    const file = join(dir, 'app.AppImage')
    writeFileSync(file, `#!/bin/sh\necho ${says}\nexit 0\n`.padEnd(offset, '#') + PAYLOAD)
    chmodSync(file, 0o755)
    return file
  }

  it('pins a dated release, never the rolling one', () => {
    expect(RUNTIME.url).toMatch(/\/download\/\d{8}\/runtime-x86_64$/)
    expect(RUNTIME.sha256).toMatch(/^[0-9a-f]{64}$/)
  })

  it('replaces the runtime, keeps the filesystem and stays executable', () => {
    const file = appImage(512)
    swapRuntime(file, Buffer.from('NEW RUNTIME'))
    expect(readFileSync(file, 'utf8')).toBe(`NEW RUNTIME${PAYLOAD}`)
    expect(statSync(file).mode & 0o777).toBe(0o755)
    expect(readdirSync(dir)).toEqual(['app.AppImage'])
  })

  it.each([['a wrong offset', '100'], ['no number', 'usage']])('changes nothing when the old runtime gives %s', (_name, says) => {
    const file = appImage(512, says)
    const before = readFileSync(file)
    expect(() => { swapRuntime(file, Buffer.from('NEW RUNTIME')) }).toThrow('no squashfs filesystem at offset')
    expect(readFileSync(file).equals(before)).toBe(true)
  })
})
