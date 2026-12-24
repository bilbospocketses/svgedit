// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { channelOf, exeName, feedChannel, packageFiles, platformOf } from '../../../../scripts/release/product.js'

describe('channels', () => {
  it.each([['7.5.0', 'stable'], ['7.5.0-beta.1', 'beta'], ['7.5.0-beta.12', 'beta']])('%s is on %s', (version, channel) => {
    expect(channelOf(version)).toBe(channel)
  })

  it.each(['7.5.0-rc.1', '7.5.0-beta', '7.5.0-beta.1.2', 'v7.5.0', '7.5', ''])('refuses %j', version => {
    expect(() => channelOf(version)).toThrow('neither X.Y.Z nor X.Y.Z-beta.N')
  })

  it('gives each system its own update feed', () => {
    expect(feedChannel('win32', '7.5.0')).toBe('stable')
    expect(feedChannel('linux', '7.5.0')).toBe('linux-stable')
    expect(feedChannel('win32', '7.5.0-beta.1')).toBe('beta')
    expect(feedChannel('linux', '7.5.0-beta.1')).toBe('linux-beta')
  })
})

describe('platforms', () => {
  it('names the executable', () => {
    expect(exeName('win32')).toBe('svgedit.exe')
    expect(exeName('linux')).toBe('svgedit')
  })

  it('refuses a system with no package', () => {
    expect(platformOf('linux')).toBe('linux')
    expect(platformOf('win32')).toBe('win32')
    expect(() => platformOf('darwin')).toThrow('no package for darwin')
  })
})

describe('package files', () => {
  it('lists what each system ships', () => {
    expect(packageFiles('win32', '7.5.0-beta.1')).toEqual([
      'SvgEdit-beta.msi', 'SvgEdit-beta-Portable.zip', 'SvgEdit-7.5.0-beta.1-beta-full.nupkg', 'releases.beta.json'
    ])
    expect(packageFiles('linux', '7.5.0')).toEqual([
      'SvgEdit-linux-stable.AppImage', 'SvgEdit-7.5.0-linux-stable-full.nupkg', 'releases.linux-stable.json'
    ])
  })

  it('never gives two systems the same file name', () => {
    const all = [...packageFiles('win32', '7.5.0'), ...packageFiles('linux', '7.5.0')]
    expect(new Set(all).size).toBe(all.length)
  })
})
