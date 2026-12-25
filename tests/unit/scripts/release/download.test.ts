// @vitest-environment node
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type RequestListener, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { checkSha256, download, fetchVerified } from '../../../../scripts/release/download.js'

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex')

let server: Server | undefined
const serve = async (handler: RequestListener): Promise<string> => {
  const started = createServer(handler)
  server = started
  await new Promise<void>(resolve => { started.listen(0, '127.0.0.1', resolve) })
  return `http://127.0.0.1:${(started.address() as AddressInfo).port}/file`
}
afterEach(() => {
  vi.useRealTimers()
  server?.close()
  server?.closeAllConnections()
  server = undefined
})

describe('download', () => {
  it('returns the bytes', async () => {
    const url = await serve((_req, res) => { res.end('hello') })
    expect(Buffer.from(await download(url)).toString()).toBe('hello')
  })

  it('fails on an HTTP error, naming the URL', async () => {
    const url = await serve((_req, res) => { res.writeHead(404); res.end('no') })
    await expect(download(url)).rejects.toThrow(`HTTP 404 from ${url}`)
  })

  it('stops a download whose data stops coming, and says how far it got', async () => {
    const url = await serve((_req, res) => { res.write('hello') })
    // The clock stands still until the bytes are in, however long a busy machine takes for that.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let arrived = (): void => {}
    const bytesIn = new Promise<void>(resolve => { arrived = resolve })
    const watched = async (from: string, init: RequestInit): Promise<Response> => {
      const { body } = await fetch(from, init)
      const watch = new TransformStream<Uint8Array, Uint8Array>({
        transform (chunk, out) { out.enqueue(chunk); arrived() }
      })
      return new Response(body?.pipeThrough(watch))
    }
    const stopped = expect(download(url, { stallMs: 50, fetch: watched })).rejects.toThrow(/received nothing for 0\.05 s, after 5 bytes/)
    await bytesIn
    await vi.advanceTimersByTimeAsync(50)
    await stopped
  })

  it('stops when the server never answers', async () => {
    const url = await serve(() => { /* never answers */ })
    await expect(download(url, { stallMs: 50 })).rejects.toThrow(/received nothing for 0\.05 s, after 0 bytes/)
  })

  it('never stops a slow download that keeps moving', async () => {
    vi.useFakeTimers()
    let feed: ReadableStreamDefaultController<Uint8Array> | undefined
    let aborted = false
    const slow = (_url: unknown, init?: RequestInit): Promise<Response> => {
      init?.signal?.addEventListener('abort', () => { aborted = true })
      return Promise.resolve(new Response(new ReadableStream<Uint8Array>({ start (controller) { feed = controller } })))
    }
    const result = download('http://slow.test/', { stallMs: 1000, fetch: slow })
    for (let i = 0; i < 20; i++) {
      await vi.advanceTimersByTimeAsync(900)
      feed?.enqueue(new Uint8Array([i]))
    }
    await vi.advanceTimersByTimeAsync(900)
    feed?.close()
    expect(await result).toHaveLength(20)
    expect(aborted).toBe(false)
  })
})

describe('checkSha256', () => {
  it('accepts a match and refuses anything else', () => {
    expect(() => { checkSha256(Buffer.from('a'), sha256('a'), 'file') }).not.toThrow()
    expect(() => { checkSha256(Buffer.from('b'), sha256('a'), 'file') }).toThrow(`file: SHA-256 is ${sha256('b')}, expected ${sha256('a')}`)
  })
})

describe('fetchVerified', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'svgedit-download-')) })
  afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

  it('downloads once, then uses the verified copy', async () => {
    let requests = 0
    const url = await serve((_req, res) => { requests++; res.end('good') })
    const file = join(dir, 'cache', 'thing.bin')
    await fetchVerified(url, sha256('good'), file)
    await fetchVerified(url, sha256('good'), file)
    expect(readFileSync(file, 'utf8')).toBe('good')
    expect(requests).toBe(1)
  })

  it('replaces a cached copy that does not match', async () => {
    const url = await serve((_req, res) => { res.end('good') })
    const file = join(dir, 'thing.bin')
    writeFileSync(file, 'half a dow')
    await fetchVerified(url, sha256('good'), file)
    expect(readFileSync(file, 'utf8')).toBe('good')
  })

  it('keeps nothing when the download does not match', async () => {
    const url = await serve((_req, res) => { res.end('evil') })
    await expect(fetchVerified(url, sha256('good'), join(dir, 'thing.bin'))).rejects.toThrow('thing.bin: SHA-256 is')
    expect(readdirSync(dir)).toEqual([])
  })
})
