// @vitest-environment node
import * as fs from 'node:fs'
import * as net from 'node:net'
import * as os from 'node:os'
import * as path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readConfig } from '../../../src/server/Config.js'
import { DEFAULT_WEB_PORT, resolveWebPort } from '../../../src/server/resolveWebPort.js'

const tmpDirs: string[] = []
function makeTmpRoot (): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'svgedit-port-'))
  tmpDirs.push(dir)
  return dir
}
function listenOn (port: number, host?: string): Promise<net.Server> {
  return new Promise((resolve, reject) => {
    const s = net.createServer()
    s.once('error', reject)
    s.listen(port, host, () => {
      s.off('error', reject)
      resolve(s)
    })
  })
}
function listenOnEphemeral (host?: string): Promise<net.Server> {
  return listenOn(0, host)
}
async function isFree (port: number, host: string): Promise<boolean> {
  try {
    await closeServer(await listenOn(port, host))
    return true
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EADDRINUSE') return false
    throw err
  }
}
function portOf (s: net.Server): number {
  const addr = s.address()
  return typeof addr === 'object' && addr !== null ? addr.port : 0
}
function closeServer (s: net.Server): Promise<void> {
  return new Promise((resolve) => { s.close(() => { resolve() }) })
}
afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()
    if (dir !== undefined) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('resolveWebPort', () => {
  it('exposes the default port 8100', () => {
    expect(DEFAULT_WEB_PORT).toBe(8100)
  })

  it('honors the SVGEDIT_WEB_PORT override exactly and persists it', async () => {
    const root = makeTmpRoot()
    const probe = await listenOnEphemeral()
    const overridePort = portOf(probe)
    await closeServer(probe) // free it so the override can bind it
    const got = await resolveWebPort({ SVGEDIT_WEB_PORT: String(overridePort) }, root)
    expect(got).toBe(overridePort)
    expect(readConfig(root).webPort).toBe(overridePort)
  })

  it('auto-shifts within the band when the persisted port is busy, and persists the shift', async () => {
    const root = makeTmpRoot()
    const blocker = await listenOnEphemeral()
    const busy = portOf(blocker)
    try {
      fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify({ webPort: busy }), 'utf8')
      const got = await resolveWebPort({}, root)
      expect(got).toBeGreaterThan(busy)
      expect(got).toBeLessThanOrEqual(busy + 99)
      expect(readConfig(root).webPort).toBe(got)
    } finally {
      await closeServer(blocker)
    }
  })

  it('looks no further than the last port there is', async () => {
    const root = makeTmpRoot()
    // Another program can have it already, and then it is as busy as this row needs it.
    const blocker = await listenOn(65535, '127.0.0.1').catch((err: NodeJS.ErrnoException) => {
      if (err.code !== 'EADDRINUSE') throw err
    })
    try {
      fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify({ webPort: 65535 }), 'utf8')
      await expect(resolveWebPort({}, root)).rejects.toThrow('No free port available in range 65535..65535')
      expect(readConfig(root).webPort).toBe(65535)
    } finally {
      if (blocker) await closeServer(blocker)
    }
  })

  // Windows gives 127.0.0.1 and "every address" the same port at once, so only a test of the
  // address the server binds tells whether it can listen. Another loopback address shows it here.
  // The system gives out ports for each address by itself, so another program can have the same
  // number on 127.0.0.1: the port has to be free there too, or the server rightly takes another.
  it('looks only at the address the server binds', async () => {
    const root = makeTmpRoot()
    const held: net.Server[] = [] // the refused ones stay open, so that no number comes twice
    try {
      let other = await listenOnEphemeral('127.0.0.2')
      held.push(other)
      while (!await isFree(portOf(other), '127.0.0.1')) {
        if (held.length === 20) throw new Error('20 ports of 127.0.0.2 were all taken on 127.0.0.1')
        other = await listenOnEphemeral('127.0.0.2')
        held.push(other)
      }
      fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify({ webPort: portOf(other) }), 'utf8')
      expect(await resolveWebPort({}, root)).toBe(portOf(other))
    } finally {
      await Promise.all(held.map(closeServer))
    }
  })

  it('defaults to the DEFAULT_WEB_PORT band when nothing is set', async () => {
    const root = makeTmpRoot()
    const got = await resolveWebPort({}, root)
    expect(got).toBeGreaterThanOrEqual(DEFAULT_WEB_PORT)
    expect(got).toBeLessThanOrEqual(DEFAULT_WEB_PORT + 99)
  })
})
