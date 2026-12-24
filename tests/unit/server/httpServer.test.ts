// @vitest-environment node
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import * as fs from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import * as net from 'node:net'
import type { AddressInfo } from 'node:net'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { closeServer, createServer } from '../../../src/server/httpServer.js'

const tmpDirs: string[] = []
function staticFixture (): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'svgedit-static-'))
  tmpDirs.push(dir)
  fs.writeFileSync(path.join(dir, 'index.html'), '<!doctype html><title>hi</title>editor-root', 'utf8')
  return dir
}
function listen (server: ReturnType<typeof createServer>): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => { resolve((server.address() as AddressInfo).port) })
  })
}
const get = (url: string): string => `GET ${url} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n`

/**
 * Requests a large file `count` times at once on one connection, which queues every reply but
 * the first, and closes the connection when all of them are stuck partway. Returns the file
 * streams as they are once the server has seen the connection close.
 */
async function leaveMidDownload (count: number, afterPipe?: (res: ServerResponse) => void): Promise<fs.ReadStream[]> {
  const staticDir = staticFixture()
  const file = path.join(staticDir, 'big.bin')
  fs.writeFileSync(file, Buffer.alloc(16 * 1024 * 1024))
  const sources: fs.ReadStream[] = []
  let allStuck = (): void => {}
  const stuck = new Promise<void>(resolve => { allStuck = resolve })
  const server = createServer({
    staticDir,
    apiHandlers: [(_req: IncomingMessage, res: ServerResponse) => {
      const source = fs.createReadStream(file)
      sources.push(source)
      source.on('pause', () => {
        if (sources.length === count && sources.every(each => each.isPaused())) allStuck()
      })
      source.pipe(res)
      afterPipe?.(res)
      return Promise.resolve(true)
    }]
  })
  const port = await listen(server)
  try {
    const connected = once(server, 'connection') as Promise<[net.Socket]>
    const client = net.connect(port, '127.0.0.1') // never reads, so no reply can finish
    client.write(get('/big.bin').repeat(count))
    const [socket] = await connected
    const socketClosed = new Promise(resolve => { socket.once('close', resolve) })
    await stuck
    client.destroy()
    await socketClosed
    return sources
  } finally {
    closeServer(server)
  }
}

/** Fails at once on a stream nobody closed, then waits for the files themselves to close. */
async function expectClosedEarly (sources: fs.ReadStream[]): Promise<void> {
  try {
    expect(sources.map(source => source.destroyed)).toEqual(sources.map(() => true))
    await Promise.all(sources.map(source => source.closed || once(source, 'close')))
    expect(sources.map(source => source.readableEnded)).toEqual(sources.map(() => false))
  } finally {
    for (const source of sources) source.destroy()
  }
}

afterEach(() => {
  while (tmpDirs.length > 0) {
    const dir = tmpDirs.pop()
    if (dir !== undefined) fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('createServer', () => {
  it('serves static index, answers /healthz, and 404s unknown paths', async () => {
    const server = createServer({ staticDir: staticFixture() })
    const port = await listen(server)
    try {
      const root = await fetch(`http://127.0.0.1:${port}/`)
      expect(root.status).toBe(200)
      expect(await root.text()).toContain('editor-root')

      const health = await fetch(`http://127.0.0.1:${port}/healthz`)
      expect(health.status).toBe(200)
      expect(await health.json()).toEqual({ status: 'ok' })

      const missing = await fetch(`http://127.0.0.1:${port}/nope`)
      expect(missing.status).toBe(404)
    } finally {
      closeServer(server)
    }
  })

  it('lets an API handler short-circuit before static', async () => {
    const server = createServer({
      staticDir: staticFixture(),
      apiHandlers: [async (req: IncomingMessage, res: ServerResponse) => {
        if (req.url === '/api/ping') {
          res.writeHead(200, { 'content-type': 'text/plain' })
          res.end('pong')
          return true
        }
        return false
      }]
    })
    const port = await listen(server)
    try {
      const ping = await fetch(`http://127.0.0.1:${port}/api/ping`)
      expect(await ping.text()).toBe('pong')
    } finally {
      closeServer(server)
    }
  })

  it('answers a failed request with a plain 500 and logs the details', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const failure = new Error('ENOENT: /secret/path')
    const server = createServer({
      staticDir: staticFixture(),
      apiHandlers: [() => Promise.reject(failure)]
    })
    const port = await listen(server)
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/boom`)
      expect(res.status).toBe(500)
      expect(await res.json()).toEqual({ error: 'Internal server error' })
      expect(log).toHaveBeenCalledWith(expect.any(String), failure)
    } finally {
      closeServer(server)
      log.mockRestore()
    }
  })

  it('drops the connection when a request fails after its reply started', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const server = createServer({
      staticDir: staticFixture(),
      apiHandlers: [(_req: IncomingMessage, res: ServerResponse) => {
        res.writeHead(200, { 'content-type': 'text/plain' })
        res.write('partial')
        return Promise.reject(new Error('late failure'))
      }]
    })
    const port = await listen(server)
    try {
      await expect(fetch(`http://127.0.0.1:${port}/api/late`).then(res => res.text())).rejects.toThrow()
      const health = await fetch(`http://127.0.0.1:${port}/healthz`)
      expect(health.status).toBe(200)
    } finally {
      closeServer(server)
      log.mockRestore()
    }
  })

  it('survives a static file that disappears after the server started', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const staticDir = staticFixture()
    fs.writeFileSync(path.join(staticDir, 'gone.js'), 'export {}', 'utf8')
    const server = createServer({ staticDir })
    fs.rmSync(path.join(staticDir, 'gone.js'))
    const port = await listen(server)
    try {
      await expect(fetch(`http://127.0.0.1:${port}/gone.js`).then(res => res.text())).rejects.toThrow()
      expect(log).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ code: 'ENOENT' }))
      const root = await fetch(`http://127.0.0.1:${port}/`)
      expect(root.status).toBe(200)
    } finally {
      closeServer(server)
      log.mockRestore()
    }
  })

  it('closes the file when the client cancels a download', async () => {
    const staticDir = staticFixture()
    const file = path.join(staticDir, 'big.bin')
    fs.writeFileSync(file, Buffer.alloc(16 * 1024 * 1024))
    const source = fs.createReadStream(file)
    const server = createServer({
      staticDir,
      apiHandlers: [(_req: IncomingMessage, res: ServerResponse) => {
        source.pipe(res)
        return Promise.resolve(true)
      }]
    })
    const port = await listen(server)
    try {
      const closed = once(source, 'close')
      const client = net.connect(port, '127.0.0.1')
      client.write('GET /big.bin HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n')
      await once(client, 'data')
      client.destroy()
      await closed
      expect(source.readableEnded).toBe(false) // closed early, not read to the end
    } finally {
      closeServer(server)
    }
  })

  it('closes the files of queued replies too when the client leaves', async () => {
    const sources = await leaveMidDownload(2)
    expect(sources).toHaveLength(2)
    await expectClosedEarly(sources)
  })

  it('closes the file with the connection when the reply never reports its end', async () => {
    // Node 22 never closes a queued reply. Newer versions do, so that is staged here.
    await expectClosedEarly(await leaveMidDownload(1, res => { res.removeAllListeners('close') }))
  })

  it('closes a file that is sent only after the client has left', async () => {
    const staticDir = staticFixture()
    let arrived = (): void => {}
    const requested = new Promise<void>(resolve => { arrived = resolve })
    let piped = (_source: fs.ReadStream): void => {}
    const late = new Promise<fs.ReadStream>(resolve => { piped = resolve })
    const server = createServer({
      staticDir,
      apiHandlers: [async (req: IncomingMessage, res: ServerResponse) => {
        const left = new Promise(resolve => { req.socket.once('close', resolve) })
        arrived()
        await left
        const source = fs.createReadStream(path.join(staticDir, 'index.html'))
        source.pipe(res)
        piped(source)
        return true
      }]
    })
    const port = await listen(server)
    try {
      const client = net.connect(port, '127.0.0.1')
      client.write(get('/'))
      await requested
      client.destroy()
      await expectClosedEarly([await late])
    } finally {
      closeServer(server)
    }
  })

  // Twenty is past the ten listeners at which Node warns of a leak.
  it.each([
    { order: 'one after another', batches: 20, perBatch: 1 },
    { order: 'all at once', batches: 1, perBatch: 20 }
  ])('leaves no listeners on a connection that asks for many files, $order', async ({ batches, perBatch }) => {
    const warnings: Error[] = []
    const onWarning = (warning: Error): void => { warnings.push(warning) }
    process.on('warning', onWarning)
    let replies: Array<Promise<unknown>> = []
    let batchArrived = (): void => {}
    const server = createServer({
      staticDir: staticFixture(),
      apiHandlers: [(_req: IncomingMessage, res: ServerResponse) => {
        replies.push(once(res, 'close'))
        if (replies.length === perBatch) batchArrived()
        return Promise.resolve(false)
      }]
    })
    const port = await listen(server)
    const client = net.connect(port, '127.0.0.1')
    try {
      const [socket] = await once(server, 'connection') as [net.Socket]
      const before = socket.listenerCount('close')
      client.resume()
      for (let i = 0; i < batches; i++) {
        replies = []
        const arrived = new Promise<void>(resolve => { batchArrived = resolve })
        client.write(get('/').repeat(perBatch))
        await arrived
        await Promise.all(replies)
      }
      expect(socket.destroyed).toBe(false)
      expect(socket.listenerCount('close')).toBe(before)
      expect(warnings).toEqual([])
    } finally {
      process.off('warning', onWarning)
      client.destroy()
      closeServer(server)
    }
  })

  it('closes the connection when a request waiting behind another one fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const staticDir = staticFixture()
    fs.writeFileSync(path.join(staticDir, 'gone.js'), 'export {}', 'utf8')
    const server = createServer({ staticDir })
    fs.rmSync(path.join(staticDir, 'gone.js'))
    const port = await listen(server)
    try {
      const client = net.connect(port, '127.0.0.1')
      client.on('error', () => {}) // a reset is one way for the connection to close
      const closed = once(client, 'close')
      client.write(['/', '/gone.js', '/'].map(url => `GET ${url} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n`).join(''))
      client.resume()
      await closed
      expect(log).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ code: 'ENOENT' }))
    } finally {
      closeServer(server)
      log.mockRestore()
    }
  })
})

describe('the server process', () => {
  const start = async () => {
    const probe = net.createServer()
    probe.listen(0, '127.0.0.1')
    await once(probe, 'listening')
    const { port } = probe.address() as AddressInfo
    probe.close()
    await once(probe, 'close')

    const repo = fileURLToPath(new URL('../../../', import.meta.url))
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'svgedit-data-'))
    tmpDirs.push(dataRoot)
    const child = spawn(process.execPath, ['--import', 'tsx', path.join(repo, 'src/server/index.ts')], {
      cwd: repo,
      env: { ...process.env, SVGEDIT_WEB_PORT: String(port), SVGEDIT_DATA_ROOT: dataRoot, SVGEDIT_BIND_HOST: '' },
      stdio: ['ignore', 'pipe', 'pipe']
    })
    return { child, exited: once(child, 'exit'), port }
  }

  it('stays up when nobody reads its output from the start', async () => {
    const { child, exited, port } = await start()
    try {
      child.stdout.destroy() // long before the server prints that it listens
      let status: number | undefined
      while (status === undefined && child.exitCode === null) {
        status = await fetch(`http://127.0.0.1:${port}/healthz`).then(res => res.status, () => undefined)
      }
      expect(status).toBe(200)
      expect(child.exitCode).toBeNull()
    } finally {
      child.kill('SIGKILL')
      await exited
    }
  })

  it('stays up when its log can no longer be written', async () => {
    const { child, exited, port } = await start()
    try {
      let output = ''
      while (!output.includes('listening')) {
        const [chunk] = await Promise.race([
          once(child.stdout, 'data'),
          exited.then(() => { throw new Error(`the server ended before it listened: ${output}`) })
        ]) as [Buffer]
        output += chunk.toString()
      }
      child.stderr.destroy() // whoever read the log is gone
      for (let i = 0; i < 4; i++) {
        // A range that ends before it starts fails after the reply has begun.
        await fetch(`http://127.0.0.1:${port}/index.html`, { headers: { Range: 'bytes=5-2' } }).then(res => res.text()).catch(() => {})
      }
      const health = await fetch(`http://127.0.0.1:${port}/healthz`)
      expect(health.status).toBe(200)
      expect(child.exitCode).toBeNull()
    } finally {
      child.kill('SIGKILL')
      await exited
    }
  })
})
