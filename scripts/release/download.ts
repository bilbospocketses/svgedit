// Downloads a pinned file. A slow download is never stopped; one that stops moving is.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname } from 'node:path'

const STALL_MS = 120_000

export interface DownloadOptions {
  /** How long the server may send nothing. It says nothing about how long a download may take. */
  stallMs?: number
  fetch?: (url: string, init: RequestInit) => Promise<Response>
}

export async function download (url: string, { stallMs = STALL_MS, fetch = globalThis.fetch }: DownloadOptions = {}): Promise<Uint8Array> {
  const stop = new AbortController()
  const chunks: Uint8Array[] = []
  let received = 0
  let timer: NodeJS.Timeout | undefined
  const moved = (): void => {
    clearTimeout(timer)
    timer = setTimeout(() => {
      stop.abort(new Error(`${url}: received nothing for ${stallMs / 1000} s, after ${received} bytes`))
    }, stallMs)
  }
  moved()
  try {
    const response = await fetch(url, { signal: stop.signal })
    if (!response.ok || response.body === null) throw new Error(`HTTP ${response.status} from ${url}`)
    const reader = (response.body as ReadableStream<Uint8Array>).getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
      received += value.length
      moved()
    }
    return Buffer.concat(chunks)
  } finally {
    clearTimeout(timer)
  }
}

export function checkSha256 (bytes: Uint8Array, expected: string, label: string): void {
  const actual = createHash('sha256').update(bytes).digest('hex')
  if (actual !== expected) throw new Error(`${label}: SHA-256 is ${actual}, expected ${expected}`)
}

/** Makes sure `file` holds the pinned bytes, and downloads them only when it does not. */
export async function fetchVerified (url: string, sha256: string, file: string, options?: DownloadOptions): Promise<void> {
  const label = basename(file)
  if (existsSync(file)) {
    try {
      checkSha256(readFileSync(file), sha256, label)
      return
    } catch {
      console.log(`${label}: the cached copy is damaged; downloading it again`)
    }
  }
  console.log(`Downloading ${url}`)
  const bytes = await download(url, options)
  checkSha256(bytes, sha256, label)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, bytes)
}
