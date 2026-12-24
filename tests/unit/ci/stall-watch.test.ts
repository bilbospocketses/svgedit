// @vitest-environment node
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, type TestContext } from 'vitest'

const SCRIPT = fileURLToPath(new URL('../../../.github/scripts/stall-watch.sh', import.meta.url))

// timing: allow -- how often the script looks, not a bound on anything
const POLL = { STALL_POLL_S: '1' }
// timing: allow -- must-time-out rows: the command never makes progress, so any window ends the same way
const SHORT_WINDOW = { ...POLL, STALL_S: '3' }
// timing: allow -- every look waits until work was done since the last one, however long that takes
const WORK_WINDOW = { STALL_POLL_S: '0.5', STALL_S: '4', STALL_NET_DEV: '/dev/null' }
// Of the two limits, one is under what the worker does between two looks and one is out of its reach.
// timing: allow -- an amount of work, not a time: the worker uses twice this CPU before every look
const CPU_ONLY = { ...WORK_WINDOW, STALL_CPU_S: '0.05', STALL_IO_MIB: '1000000' }
// timing: allow -- MiB: the worker writes 2 before every look
const IO_ONLY = { ...WORK_WINDOW, STALL_CPU_S: '1000000', STALL_IO_MIB: '1' }

// No test may reach the real docker: a stall can stop containers.
const DOCKER = `#!/bin/bash
echo "$*" >> "\${0%/*}/docker-calls"
case "$*" in
  'ps -q --filter label=step=probe-1') printf 'mine-1\\nmine-2\\n' ;;
  'ps -q'*) echo someone-elses ;;
esac
`

// Stands in for the script's wait between two looks, and makes it last until the worker has worked.
const SLEEP = `#!/bin/bash
box=\${0%/*}
/bin/sleep "$@"
if [ "$1" != ${WORK_WINDOW.STALL_POLL_S} ] || [ ! -e "$box/worker" ]; then exit; fi
touch "$box/turn"
while [ -e "$box/turn" ] && [ ! -e "$box/over" ]; do /bin/sleep 0.1; done
`

// Works once per look for longer than WORK_WINDOW, so only what it does can keep the step alive.
const WORKER = `box=\${BASH_SOURCE%/*}
ticks () { read -r -a stat < "/proc/$BASHPID/stat"; used=$((stat[13] + stat[14])); }
work () {
  while [ ! -e "$box/turn" ] && [ -d "$box" ]; do /bin/sleep 0.1; done
  if [ "$1" = io ]; then printf '%*s' 2097152 '' > "$box/data"; return; fi
  ticks; local enough=$((used + 10))
  while [ "$used" -lt "$enough" ]; do ticks; done
}
if [ "$1" = hand-over ]; then
  # One look sees this process; it ends before the next, leaving the work to a new one.
  work cpu; rm -f "$box/turn"
  while [ ! -e "$box/turn" ] && [ -d "$box" ]; do /bin/sleep 0.1; done
  bash "\${BASH_SOURCE}" cpu &
  exit
fi
while [ $SECONDS -lt 9 ]; do work "$1"; rm -f "$box/turn"; done
touch "$box/over"
if [ -p "$box/done" ]; then echo 1<> "$box/done"; fi
`

interface Result { status: number | null; output: string; docker: string[] }

/** Runs bash with a private folder, `$BOX`, first on its PATH; returns its status, output and docker calls. */
async function run (ctx: TestContext, args: string[], env: Record<string, string>, worker = false): Promise<Result> {
  const box = await mkdtemp(join(tmpdir(), 'stall-watch-'))
  let stop = () => {}
  // Also after a timeout, when nothing below the await runs.
  ctx.onTestFinished(async () => {
    stop()
    await rm(box, { recursive: true, force: true, maxRetries: 5 })
  })
  await writeFile(join(box, 'docker'), DOCKER, { mode: 0o755 })
  await writeFile(join(box, 'docker-calls'), '')
  await writeFile(join(box, 'sleep'), SLEEP, { mode: 0o755 })
  if (worker) await writeFile(join(box, 'worker'), WORKER)

  const { status, output } = await new Promise<Omit<Result, 'docker'>>((resolve, reject) => {
    const child = spawn('bash', args, {
      detached: true,
      env: { ...process.env, PATH: `${box}:${process.env.PATH}`, BOX: box, TMPDIR: box, ...env }
    })
    const { pid } = child
    stop = () => { if (pid !== undefined && child.exitCode === null && child.signalCode === null) process.kill(-pid) }
    let output = ''
    child.stdout.on('data', (chunk: Buffer) => { output += chunk.toString() })
    child.stderr.on('data', (chunk: Buffer) => { output += chunk.toString() })
    child.on('error', reject)
    child.on('close', status => { resolve({ status, output }) })
  })
  const calls = await readFile(join(box, 'docker-calls'), 'utf8')
  return { status, output, docker: calls.split('\n').filter(Boolean) }
}

const watch = (ctx: TestContext, command: string, env: Record<string, string>, options: string[] = []) =>
  run(ctx, [SCRIPT, '--name', 'probe', ...options, '--', 'bash', '-c', command], env)

/** Runs a command whose only activity is the worker's, and expects it to reach its own end. */
async function expectToLive (ctx: TestContext, command: string, env: Record<string, string>) {
  const { status, output } = await run(ctx, [SCRIPT, '--name', 'probe', '--', 'bash', '-c', `${command}; exit 7`], env, true)
  ctx.expect(output).not.toContain('HANG RECORD')
  ctx.expect(status).toBe(7)
}

/** The same, for a worker the command starts and then only waits for. */
const expectToLiveOn = (ctx: TestContext, start: string) =>
  expectToLive(ctx, `mkfifo "$BOX/done"; exec 3<> "$BOX/done"; ${start}; read -r <&3`, CPU_ONLY)

describe.concurrent('stall-watch.sh', () => {
  it('stops a command that prints nothing and does nothing', async ctx => {
    const { status, output } = await watch(ctx, 'sleep 600', SHORT_WINDOW)
    ctx.expect(output).toContain('HANG RECORD: probe')
    ctx.expect(status).toBe(124)
  })

  it('lets a silent command run while it uses CPU', async ctx => {
    await expectToLive(ctx, '. "$BOX/worker" cpu', CPU_ONLY)
  })

  it('lets a silent command run while it writes to files', async ctx => {
    await expectToLive(ctx, '. "$BOX/worker" io', IO_ONLY)
  })

  it('counts the work of a child process', async ctx => {
    await expectToLive(ctx, 'bash "$BOX/worker" cpu', CPU_ONLY)
  })

  it('counts an orphan in a process group of its own', async ctx => {
    await expectToLiveOn(ctx, 'env -i bash -c \'set -m; bash "$0" cpu &\' "$BOX/worker"')
  })

  it('counts an orphan in a session of its own', async ctx => {
    await expectToLiveOn(ctx, 'setsid bash -c \'bash "$BOX/worker" cpu &\'')
  })

  it('counts an orphan with a cleared environment once its parent has been seen', async ctx => {
    await expectToLiveOn(ctx, 'env -i setsid bash "$BOX/worker" hand-over')
  })

  it('does not take data the runner receives for progress', async ctx => {
    // A counter that grows by 100 MiB a second, as another job's download would make it. The loop
    // has a process group (set -m), so that its sleep ends with it.
    const script = `
      export STALL_NET_DEV=$BOX/dev; bytes=0
      set -m
      ( while kill -0 $$; do
          bytes=$((bytes + 104857600))
          printf 'h\\nh\\n  eth0: %s 0\\n' "$bytes" > "$BOX/new" && mv "$BOX/new" "$BOX/dev"
          sleep 1
        done ) > /dev/null 2>&1 &
      feeder=$!
      set +m
      trap 'kill -- "-$feeder"; wait "$feeder"' EXIT
      bash "${SCRIPT}" --name probe -- sleep 600
      exit`
    const { status, output } = await run(ctx, ['-c', script], SHORT_WINDOW)
    ctx.expect(output).toContain('HANG RECORD: probe')
    ctx.expect(status).toBe(124)
  })

  it('stops no container by default', async ctx => {
    const { status, docker } = await watch(ctx, 'sleep 600', SHORT_WINDOW)
    ctx.expect(status).toBe(124)
    ctx.expect(docker).toEqual(['ps'])
  })

  it('stops only the containers with the label it was given', async ctx => {
    const { status, docker } = await watch(ctx, 'sleep 600', SHORT_WINDOW, ['--containers', 'step=probe-1'])
    ctx.expect(status).toBe(124)
    ctx.expect(docker).toEqual(['ps', 'ps -q --filter label=step=probe-1', 'kill mine-1 mine-2'])
  })

  // timing: allow -- must-time-out rows: the command never makes progress, so any window ends the same way
  const FRACTIONS = [{ STALL_S: '2.5' }, { STALL_S: '', STALL_MIN: '0.05' }, { STALL_CPU_S: '0.001' }, { STALL_IO_MIB: '0.0000001' }]
  it.for(FRACTIONS)('takes a fraction, and never rounds it to 0: %o', async (fraction, ctx) => {
    const { status, output } = await watch(ctx, 'sleep 600', { ...SHORT_WINDOW, ...fraction })
    ctx.expect(output).toContain('HANG RECORD: probe')
    ctx.expect(status).toBe(124)
  })

  it.for(['STALL_S', 'STALL_MIN', 'STALL_POLL_S', 'STALL_DRAIN_S', 'STALL_CPU_S', 'STALL_IO_MIB'])('refuses a %s that is not a number', async (setting, ctx) => {
    const { status, output } = await watch(ctx, 'echo ran', { [setting]: 'soon' })
    ctx.expect(output).toContain(`${setting} is not a number: soon`)
    ctx.expect(output).not.toContain('ran')
    ctx.expect(status).toBe(2)
  })

  it('lets a process the command left behind finish', async ctx => {
    const { status, output } = await watch(ctx, '(sleep 3; echo late work done) & exit 5', { ...POLL, STALL_S: '600', STALL_DRAIN_S: '600' })
    ctx.expect(output).toContain('late work done')
    ctx.expect(output).not.toContain('leftovers')
    ctx.expect(status).toBe(5)
  })

  it('names and kills one that never finishes', async ctx => {
    // timing: allow -- a must-time-out row: the leftover never prints or ends
    const { status, output } = await watch(ctx, 'sleep 600 & exit 5', { ...POLL, STALL_S: '600', STALL_DRAIN_S: '2.5' })
    ctx.expect(output).toContain('leftovers')
    ctx.expect(status).toBe(5)
  })
})
