// @vitest-environment node
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'vitest'

const SCRIPT = fileURLToPath(new URL('../../../.github/scripts/stall-watch.sh', import.meta.url))

// timing: allow -- how often the script looks, not a bound on anything
const POLL = { STALL_POLL_S: '1' }
// timing: allow -- must-time-out rows: the command never makes progress, so any window ends the same way
const SHORT_WINDOW = { ...POLL, STALL_S: '3' }
// timing: allow -- the command uses CPU throughout, and one clock tick of it in the window is enough
const BUSY_WINDOW = { ...POLL, STALL_S: '4', STALL_CPU_S: '0.01' }
// Longer than the window above, so only its CPU use can keep it alive.
const BUSY = 'end=$((SECONDS + 9)); while [ $SECONDS -lt $end ]; do :; done'

/** Runs a bash command and returns its exit status and output. */
function run (args: string[], env: Record<string, string>): Promise<{ status: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn('bash', args, { env: { ...process.env, ...env } })
    let output = ''
    child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString() })
    child.stderr.on('data', (chunk: Buffer) => { output += chunk.toString() })
    child.on('error', reject)
    child.on('close', status => { resolve({ status, output }) })
  })
}

const watch = (command: string, env: Record<string, string>) =>
  run([SCRIPT, '--name', 'probe', '--', 'bash', '-c', command], env)

describe.concurrent('stall-watch.sh', () => {
  it('stops a command that prints nothing and does nothing', async ({ expect }) => {
    const { status, output } = await watch('sleep 600', SHORT_WINDOW)
    expect(output).toContain('HANG RECORD: probe')
    expect(status).toBe(124)
  })

  it('lets a silent command run while it uses CPU', async ({ expect }) => {
    const { status, output } = await watch(`${BUSY}; exit 7`, BUSY_WINDOW)
    expect(output).not.toContain('HANG RECORD')
    expect(status).toBe(7)
  })

  it('counts the work of a child process', async ({ expect }) => {
    const { status, output } = await watch(`bash -c '${BUSY}'; exit 7`, BUSY_WINDOW)
    expect(output).not.toContain('HANG RECORD')
    expect(status).toBe(7)
  })

  it('does not take data the runner receives for progress', async ({ expect }) => {
    // A counter that grows by 100 MiB a second, as another job's download would make it.
    const script = `
      dir=$(mktemp -d); export STALL_NET_DEV=$dir/dev; bytes=0
      ( while [ -d "$dir" ]; do
          bytes=$((bytes + 104857600))
          printf 'h\\nh\\n  eth0: %s 0\\n' "$bytes" > "$dir/new" && mv "$dir/new" "$dir/dev"
          sleep 1
        done ) > /dev/null 2>&1 &
      bash "${SCRIPT}" --name probe -- sleep 600
      code=$?; rm -r "$dir"; exit $code`
    const { status, output } = await run(['-c', script], SHORT_WINDOW)
    expect(output).toContain('HANG RECORD: probe')
    expect(status).toBe(124)
  })

  it('lets a process the command left behind finish', async ({ expect }) => {
    const { status, output } = await watch('(sleep 3; echo late work done) & exit 5', { ...POLL, STALL_S: '600', STALL_DRAIN_S: '600' })
    expect(output).toContain('late work done')
    expect(output).not.toContain('leftovers')
    expect(status).toBe(5)
  })

  it('names and kills one that never finishes', async ({ expect }) => {
    // timing: allow -- a must-time-out row: the leftover never prints or ends
    const { status, output } = await watch('sleep 600 & exit 5', { ...POLL, STALL_S: '600', STALL_DRAIN_S: '3' })
    expect(output).toContain('leftovers')
    expect(status).toBe(5)
  })
})
