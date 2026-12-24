// @vitest-environment node
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RUNTIME, VPK_RUNTIME, checkRuntime, setRuntime } from '../../../../scripts/release/appimage-runtime.js'
import { packArguments } from '../../../../scripts/release/pack.js'
import { VPK_VERSION, checkVpkMatchesCrate, crateVersion } from '../../../../scripts/release/vpk.js'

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

describe('the AppImage runtime', () => {
  const PINNED = Buffer.from('PINNED RUNTIME')
  const appImage = (text: string): string => {
    const file = join(dir, 'app.AppImage')
    writeFileSync(file, text)
    chmodSync(file, 0o755)
    return file
  }
  const vendor = (version: string): string => {
    const folder = join(dir, '.store', 'vpk', version, 'vendor')
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, VPK_RUNTIME), 'vpk runtime')
    writeFileSync(join(folder, 'appimagekit-runtime-aarch64'), 'other')
    return folder
  }

  it('pins a dated release, never the rolling one', () => {
    expect(RUNTIME.url).toMatch(/\/download\/\d{8}\/runtime-x86_64$/)
    expect(RUNTIME.sha256).toMatch(/^[0-9a-f]{64}$/)
  })

  it('replaces the one inside vpk, and nothing else', () => {
    const folder = vendor('1.0.0')
    setRuntime(dir, PINNED)
    expect(readFileSync(join(folder, VPK_RUNTIME), 'utf8')).toBe('PINNED RUNTIME')
    expect(readFileSync(join(folder, 'appimagekit-runtime-aarch64'), 'utf8')).toBe('other')
  })

  it('leaves the replaced one executable', () => {
    const file = join(vendor('1.0.0'), VPK_RUNTIME)
    chmodSync(file, 0o755)
    setRuntime(dir, PINNED)
    expect(statSync(file).mode & 0o777).toBe(0o755)
  })

  it('refuses a vpk that has none, or more than one', () => {
    expect(() => { setRuntime(dir, PINNED) }).toThrow(`expected one ${VPK_RUNTIME}, found 0`)
    vendor('1.0.0')
    vendor('2.0.0')
    expect(() => { setRuntime(dir, PINNED) }).toThrow(`expected one ${VPK_RUNTIME}, found 2`)
  })

  it('accepts an AppImage that starts with it', () => {
    expect(() => { checkRuntime(appImage('PINNED RUNTIMEhsqs and the rest'), PINNED) }).not.toThrow()
  })

  it.each([
    ['is empty', '', 'does not start with the pinned runtime'],
    ['has another runtime', 'OTHERR RUNTIMEhsqs', 'does not start with the pinned runtime'],
    ['has nothing after it', 'PINNED RUNTIME', 'no squashfs filesystem at offset 14'],
    ['has something else after it', 'PINNED RUNTIMExhsqs', 'no squashfs filesystem at offset 14']
  ])('refuses an AppImage that %s, and changes nothing', (_name, text, message) => {
    const file = appImage(text)
    expect(() => { checkRuntime(file, PINNED) }).toThrow(message)
    expect(readFileSync(file, 'utf8')).toBe(text)
    expect(readdirSync(dir)).toEqual(['app.AppImage'])
  })

  it('never runs the AppImage it checks', () => {
    const ran = join(dir, 'ran')
    const script = `#!/bin/sh\ntouch '${ran}'\nexit 0\n`
    const file = appImage(`${script}hsqs`)
    expect(() => { checkRuntime(file, Buffer.from(script)) }).not.toThrow()
    expect(() => { checkRuntime(file, PINNED) }).toThrow('does not start with the pinned runtime')
    expect(existsSync(ran)).toBe(false)
  })
})
