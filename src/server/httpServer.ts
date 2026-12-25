import type { IncomingMessage, ServerResponse } from 'node:http'
import * as http from 'node:http'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import sirv from 'sirv'

export type ApiHandler = (req: IncomingMessage, res: ServerResponse) => Promise<boolean>

export interface CreateServerOptions {
  staticDir?: string
  apiHandlers?: ApiHandler[]
  /**
   * Host-header allow-list (DNS-rebinding guard). Defaults to the loopback set;
   * pass `null` to disable the check when an operator has explicitly opted into a
   * non-loopback bind via {@link resolveBindHost} (LAN exposure is then their call).
   */
  allowedHosts?: Iterable<string> | null
}

const serverDir = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_STATIC_DIR = path.resolve(serverDir, '..', 'editor') // dist/server → dist/editor

// Loopback hostnames a locally-served editor may legitimately be reached at.
const DEFAULT_ALLOWED_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

/**
 * The interface the server should bind. Loopback (127.0.0.1) by default so the
 * editor is not reachable from the LAN; an operator can opt into a wider bind
 * via `SVGEDIT_BIND_HOST` (e.g. `0.0.0.0`), taking responsibility for exposure.
 */
export function resolveBindHost (): string {
  const override = process.env.SVGEDIT_BIND_HOST
  return override !== undefined && override !== '' ? override : '127.0.0.1'
}

/** Whether a request's Host header is in the allow-list (port-insensitive). */
function hostAllowed (req: IncomingMessage, allowed: ReadonlySet<string>): boolean {
  const raw = req.headers.host
  if (raw === undefined || raw === '') return false
  const host = raw.replace(/:\d+$/, '').toLowerCase()
  return allowed.has(host)
}

function healthz (req: IncomingMessage, res: ServerResponse): boolean {
  if (req.url === '/healthz') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"status":"ok"}')
    return true
  }
  return false
}

export function createServer (options: CreateServerOptions = {}): http.Server {
  const staticDir = options.staticDir ?? DEFAULT_STATIC_DIR
  const apiHandlers = options.apiHandlers ?? []
  // Static files are safe under any host name. An API is not: without the check, a web page
  // can rebind its own name to this server and call it from the visitor's browser.
  if (apiHandlers.length > 0 && options.allowedHosts === null) {
    throw new Error('API handlers need the Host header check: pass allowedHosts the names this server is reached by, not null')
  }
  // Static serving is pinned to production semantics: `dev: false` keeps sirv on
  // its pre-indexed file map (no per-request `fs` reads, and that index skips
  // dotfiles), and `dotfiles: false` makes the dotfile exclusion explicit rather
  // than relying on sirv's implicit default — so a stray `.env`/`.git` never ships.
  const serveStatic = sirv(staticDir, { etag: true, single: false, dev: false, dotfiles: false })
  const allowedHosts: ReadonlySet<string> | null =
    options.allowedHosts === null ? null : new Set(options.allowedHosts ?? DEFAULT_ALLOWED_HOSTS)

  return http.createServer((req, res) => {
    const fail = (err: unknown): void => {
      // The details go to the server's own log, never to the caller.
      console.error('svgedit server: request failed:', err)
      if (res.headersSent) {
        // The socket, not res: a reply waiting its turn on a shared connection has none yet.
        req.socket.destroy()
        return
      }
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end('{"error":"Internal server error"}')
    }
    // sirv streams a file into the response with no error listener of its own, so a file
    // that has gone or cannot be read would end the process. Nor does anything close the
    // file when the client goes away before the end of it. The connection is watched as well
    // as the reply, because Node 22 never closes a reply still queued behind another one.
    res.on('pipe', source => {
      source.on('error', fail)
      const { socket } = req
      const close = (): void => {
        socket.off('close', close)
        source.destroy()
      }
      if (socket.destroyed) {
        close()
        return
      }
      socket.setMaxListeners(0) // one per unfinished file, and a client may queue many
      for (const emitter of [socket, res, source]) emitter.once('close', close)
    })
    void (async () => {
      try {
        if (allowedHosts !== null && !hostAllowed(req, allowedHosts)) {
          res.writeHead(403, { 'content-type': 'text/plain' })
          res.end('Forbidden')
          return
        }
        for (const handler of apiHandlers) {
          if (await handler(req, res)) return
        }
        if (healthz(req, res)) return
        serveStatic(req, res, () => {
          res.writeHead(404, { 'content-type': 'text/plain' })
          res.end('Not Found')
        })
      } catch (err) {
        fail(err)
      }
    })()
  })
}

/** Graceful close: stop accepting new connections + force-close lingering
 *  keepalive sockets (Node ≥18.2) so browser tabs don't block exit. */
export function closeServer (server: http.Server): void {
  server.close()
  server.closeAllConnections()
}
