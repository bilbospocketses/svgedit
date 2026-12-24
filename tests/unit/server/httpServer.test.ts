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
  it('stays up when its log can no longer be written', async () => {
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
    const exited = once(child, 'exit')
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
