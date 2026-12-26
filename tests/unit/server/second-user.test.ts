// @vitest-environment node
/**
 * The server as another Windows user meets it: config.json belongs to the first user, so it can be
 * read but not written. The launcher learns the port from the line the server prints.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import * as fs from 'node:fs'
import * as net from 'node:net'
import * as os from 'node:os'
import * as path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, expect, it } from 'vitest'

const REPO = fileURLToPath(new URL('../../../', import.meta.url))

let dataRoot: string
let config: string
let firstUser: net.Server
let savedPort: number
let server: ChildProcess | undefined
beforeEach(async () => {
  dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'svgedit-second-user-'))
  config = path.join(dataRoot, 'config.json')
  firstUser = net.createServer().listen(0, '127.0.0.1')
  await once(firstUser, 'listening')
  savedPort = (firstUser.address() as net.AddressInfo).port
  fs.writeFileSync(config, JSON.stringify({ webPort: savedPort }), { mode: 0o444 })
})
afterEach(async () => {
  if (server?.exitCode === null) {
    server.kill()
    await once(server, 'exit')
  }
  server = undefined
  firstUser.close()
  fs.chmodSync(config, 0o644)
  fs.rmSync(dataRoot, { recursive: true, force: true })
})

/** Starts the real server and returns the first line it prints, and what it wrote to stderr by then. */
async function start (): Promise<{ line: string; errors: string }> {
  const child = spawn(process.execPath, ['--import', 'tsx', path.join('src', 'server', 'index.ts')], {
    cwd: REPO,
    env: { ...process.env, SVGEDIT_DATA_ROOT: dataRoot, SVGEDIT_WEB_PORT: '', SVGEDIT_BIND_HOST: '' },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  server = child
  let errors = ''
  child.stderr.on('data', (chunk: Buffer) => { errors += chunk.toString() })
  const lines = createInterface({ input: child.stdout })
  const line = await Promise.race([
    once(lines, 'line').then(([text]) => text as string),
    once(child, 'exit').then(([code]) => `the server ended with code ${String(code)}: ${errors}`)
  ])
  return { line, errors }
}

/** The port in the line, read the way the launcher reads it. */
function portIn (line: string): number {
  const launcher = fs.readFileSync(path.join(REPO, 'launcher', 'src', 'server_port.rs'), 'utf8')
  const prefix = /const LISTENING: &str = "([^"]+)";/.exec(launcher)?.[1] ?? 'no prefix found'
  expect(line.startsWith(prefix), line).toBe(true)
  return Number(/:(\d+)\/$/.exec(line)?.[1])
}

it('starts on the next port and says so when the saved one is taken', async () => {
  const { line, errors } = await start()
  const port = portIn(line)
  expect(port).toBeGreaterThan(savedPort)
  expect((await fetch(`http://127.0.0.1:${port}/healthz`)).status).toBe(200)
  expect(errors).toContain(`could not save its port, ${port}`)
  expect(JSON.parse(fs.readFileSync(config, 'utf8'))).toEqual({ webPort: savedPort })
})

it('starts on the saved port when it is free, with nothing to save', async () => {
  firstUser.close()
  await once(firstUser, 'close')
  const { line, errors } = await start()
  expect(portIn(line)).toBe(savedPort)
  expect((await fetch(`http://127.0.0.1:${savedPort}/healthz`)).status).toBe(200)
  expect(errors).toBe('')
})
