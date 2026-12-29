import * as net from 'node:net'

/** Bind-test a single port. Resolves true if free, false if busy. Closes the
 *  test server immediately on success so the port is reusable by the real listener.
 *  `host` is the address that listener will use. Windows lets one program have a port on
 *  127.0.0.1 and another have it on every address, so a test without it would find the
 *  port of another user's server free. */
export function tryPort (port: number, host?: string): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const server = net.createServer()
    let settled = false
    const done = (free: boolean): void => {
      if (settled) return
      settled = true
      try { server.close() } catch { /* ignore */ }
      resolve(free)
    }
    server.once('error', () => { done(false) })
    server.once('listening', () => {
      settled = true
      server.close(() => { resolve(true) })
    })
    server.listen(port, host)
  })
}

export const LAST_PORT = 65535

/** Whether a server can be told to use this port. For 0 the system would pick another one. */
export function isPort (n: number): boolean {
  return Number.isInteger(n) && n > 0 && n <= LAST_PORT
}

/** Parse the SVGEDIT_WEB_PORT override into a valid port, or null. */
export function webPortOverride (env: string | undefined): number | null {
  const n = Number(env)
  return isPort(n) ? n : null
}

/** Walk [start, end] inclusive in order; return the first free port, or null. */
export async function findAvailablePort (start: number, end: number, host?: string): Promise<number | null> {
  if (!Number.isInteger(start) || !Number.isInteger(end) || start > end) return null
  for (let port = start; port <= end; port++) {
    const free = await tryPort(port, host)
    if (free) return port
  }
  return null
}
