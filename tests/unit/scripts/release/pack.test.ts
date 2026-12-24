// @vitest-environment node
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { RUNTIME, swapRuntime } from '../../../../scripts/release/appimage-runtime.js'
import { packArguments } from '../../../../scripts/release/pack.js'
import { VPK_VERSION, checkVpkMatchesCrate, crateVersion } from '../../../../scripts/release/vpk.js'
import { elf } from './elf-fixture.js'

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

describe('AppImage runtime swap', () => {
  const PAYLOAD = 'hsqs and the rest of the filesystem'
  const appImage = (...parts: Array<string | Buffer>): string => {
    const file = join(dir, 'app.AppImage')
    writeFileSync(file, Buffer.concat(parts.map(part => Buffer.from(part))))
    chmodSync(file, 0o755)
    return file
  }

  it('pins a dated release, never the rolling one', () => {
    expect(RUNTIME.url).toMatch(/\/download\/\d{8}\/runtime-x86_64$/)
    expect(RUNTIME.sha256).toMatch(/^[0-9a-f]{64}$/)
  })

  it.each([
    ['the section table', elf({ sectionEnd: 500 })],
    ['a section', elf({ sectionEnd: 900, tableStart: 600 })]
  ])('replaces a runtime that ends with %s, keeps the filesystem and stays executable', (_name, runtime) => {
    const file = appImage(runtime, PAYLOAD)
    swapRuntime(file, Buffer.from('NEW RUNTIME'))
    expect(readFileSync(file, 'utf8')).toBe(`NEW RUNTIME${PAYLOAD}`)
    expect(statSync(file).mode & 0o777).toBe(0o755)
    expect(readdirSync(dir)).toEqual(['app.AppImage'])
  })

  const whole = elf({ sectionEnd: 500 })
  const with32Bit = Buffer.from(whole)
  with32Bit[4] = 1
  const withoutSections = Buffer.from(whole)
  withoutSections.writeUInt16LE(0, 0x3c)
  it.each<[string, Array<string | Buffer>, string]>([
    ['is empty', [], 'not a 64-bit ELF program'],
    ['ends inside the header', [whole.subarray(0, 40)], 'not a 64-bit ELF program'],
    ['is a 32-bit program', [with32Bit, PAYLOAD], 'not a 64-bit ELF program'],
    ['has no section table', [withoutSections, PAYLOAD], 'no section table'],
    ['ends inside the section table', [whole.subarray(0, whole.length - 1)], 'ends too early'],
    ['ends inside a section', [elf({ sectionEnd: 900, tableStart: 600 }).subarray(0, 899)], 'ends too early'],
    ['has nothing after the runtime', [whole], `no squashfs filesystem at offset ${whole.length}`],
    ['has something else after the runtime', [whole, 'x', PAYLOAD], `no squashfs filesystem at offset ${whole.length}`]
  ])('changes nothing when the AppImage %s', (_name, parts, message) => {
    const file = appImage(...parts)
    const before = readFileSync(file)
    expect(() => { swapRuntime(file, Buffer.from('NEW RUNTIME')) }).toThrow(message)
    expect(readFileSync(file).equals(before)).toBe(true)
    expect(readdirSync(dir)).toEqual(['app.AppImage'])
  })

  it('never runs the AppImage', () => {
    const ran = join(dir, 'ran')
    const file = appImage(`#!/bin/sh\ntouch '${ran}'\necho 512\nexit 0\n`.padEnd(512, '#'), PAYLOAD)
    expect(() => { swapRuntime(file, Buffer.from('NEW RUNTIME')) }).toThrow('not a 64-bit ELF program')
    expect(existsSync(ran)).toBe(false)
  })
})
