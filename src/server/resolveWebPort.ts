import { persistWebPort, readConfig, resolveDataRoot } from './Config.js'
import { resolveBindHost } from './httpServer.js'
import { findAvailablePort, LAST_PORT, webPortOverride } from './PortPicker.js'

export const DEFAULT_WEB_PORT = 8100
const SHIFT_RANGE = 99

/** Resolve the web port, mirroring ws-scrcpy-web's reconcileWebPort():
 *  SVGEDIT_WEB_PORT override (forces the exact free port) → persisted → default,
 *  auto-shifting within [desired, desired+99], up to the last port, when not overridden. Persists the
 *  bound port so it is sticky across restarts. On Windows all users share config.json and only
 *  the first of them can write it, so a failed save is logged and the server starts anyway. */
export async function resolveWebPort (
  env: NodeJS.ProcessEnv = process.env,
  dataRoot: string = resolveDataRoot(env)
): Promise<number> {
  const override = webPortOverride(env['SVGEDIT_WEB_PORT'])
  const persisted = readConfig(dataRoot).webPort
  const desired = override ?? persisted ?? DEFAULT_WEB_PORT
  const end = override !== null ? desired : Math.min(desired + SHIFT_RANGE, LAST_PORT)
  const found = await findAvailablePort(desired, end, resolveBindHost())
  if (found === null) {
    throw new Error(`No free port available in range ${desired}..${end}`)
  }
  if (found !== persisted) {
    try {
      persistWebPort(found, dataRoot)
    } catch (err) {
      process.stderr.write(`svgedit server could not save its port, ${found}: ${err instanceof Error ? err.message : String(err)}\n`)
    }
  }
  return found
}
