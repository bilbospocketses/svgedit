// @vitest-environment node
import { spawn } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, type TestContext } from 'vitest'

const SCRIPT = fileURLToPath(new URL('../../../.github/scripts/stall-watch.sh', import.meta.url))

// timing: allow -- how often the script looks, not a bound on anything
const POLL = { STALL_POLL_S: '1' }
// timing: allow -- must-time-out rows: the command never makes progress, so any window ends the same way
const SHORT_WINDOW = { ...POLL, STALL_S: '3' }
// Eight looks without progress are a stall, and what these steps do, they do for twelve.
// timing: allow -- every look waits until work was done since the last one, however long that takes
const WORK_WINDOW = { STALL_POLL_S: '0.5', STALL_S: '4', STALL_NET_DEV: '/dev/null' }

// No test may reach the real docker: a stall can stop containers.
const DOCKER = `#!/bin/bash
echo "$*" >> "\${0%/*}/docker-calls"
case "$*" in
  'ps -q --filter label=step=probe-1') printf 'mine-1\\nmine-2\\n' ;;
  'ps -q'*) echo someone-elses ;;
esac
`

// Stands in for the script's wait between two looks. With WORK_WINDOW it writes one line to the pipe
// `wake` before each look, makes the file `twelfth` before that one, and lasts until the worker has worked.
const SLEEP = `#!/bin/bash
box=\${0%/*}
/bin/sleep "$@"
if [ "$1" != ${WORK_WINDOW.STALL_POLL_S} ]; then exit; fi
echo >> "$box/looks"
if [ "$(wc -l < "$box/looks")" -ge 12 ]; then touch "$box/twelfth"; fi
if [ -p "$box/wake" ]; then echo 1<> "$box/wake"; fi
if [ ! -e "$box/worker" ]; then exit; fi
touch "$box/turn"
while [ -e "$box/turn" ] && [ ! -e "$box/over" ]; do /bin/sleep 0.1; done
`

// Works once per look, for more looks than WORK_WINDOW has, so only its work can keep the step alive.
const WORKER = `box=\${BASH_SOURCE%/*}
ticks () { read -r -a stat < "/proc/$BASHPID/stat"; used=$((stat[13] + stat[14])); }
work () {
  while [ ! -e "$box/turn" ] && [ -d "$box" ]; do /bin/sleep 0.1; done
  ticks; local enough=$((used + 10))
  while [ "$used" -lt "$enough" ]; do ticks; done
}
if [ "$1" = hand-over ]; then
  # One look sees this process; it ends before the next, leaving the work to a new one.
  work; rm -f "$box/turn"
  while [ ! -e "$box/turn" ] && [ -d "$box" ]; do /bin/sleep 0.1; done
  bash "\${BASH_SOURCE}" &
  exit
fi
for _ in {1..12}; do work; rm -f "$box/turn"; done
touch "$box/over"
if [ -p "$box/done" ]; then echo 1<> "$box/done"; fi
`

// Never ends by itself. With `deaf` it ignores TERM; otherwise it says that it got one.
const STRAY = `box=\${BASH_SOURCE%/*}
if [ "$1" = deaf ]; then trap '' TERM; else trap 'echo told to stop; exit' TERM; fi
mkfifo "$box/hold.$$"; exec 3<> "$box/hold.$$"
echo up >> "$box/started"
read -r <&3
`

// Waits for $1 strays, then lets the script look freely: no look ends before that (see SLEEP).
const STRAYS_UP = `until [ "$(grep -c up "$BOX/started" 2> /dev/null)" = "$1" ]; do /bin/sleep 0.1; done; touch "$BOX/over"`

// Stands in for `date` and `stat`, as if the clock was set when the file `clock` was made: from then
// on it is off by the seconds in that file. A file written before that keeps its time.
const CLOCK = `#!/bin/bash
box=\${0%/*}
out=$(PATH=/usr/bin:/bin "\${0##*/}" "$@") || exit
set=$([ "\${0##*/}" = stat ] && [ "$box/clock" -nt "\${@: -1}" ] || cat "$box/clock" 2> /dev/null)
if [ -n "$set" ] && [[ $out =~ ^([0-9]{9,})(.*)$ ]]; then
  out=$((BASH_REMATCH[1] + set))\${BASH_REMATCH[2]}
fi
echo "$out"
`

// Counts the script's looks. With POLL, it sleeps one second before each, and at no other time.
const COUNTED_SLEEP = `#!/bin/bash
/bin/sleep "$@"
if [ "$1" = 1 ]; then echo >> "\${0%/*}/looks"; fi
`
const STAND_IN_CLOCK = { date: CLOCK, stat: CLOCK, sleep: COUNTED_SLEEP }

// `looks N` waits until the script has begun its look number N. For the watched command.
const LOOKS = 'looks () { until [ "$(cat "$BOX/looks" 2> /dev/null | wc -l)" -ge "$1" ]; do /bin/sleep 0.1; done; }'

// Replaces bash's own kill: the process whose number is in the file `root` is one it may not signal.
const KILL = '() { if [ "$2" = "$(cat "$BOX/root" 2> /dev/null)" ]; then return 1; fi; builtin kill "$@"; }'

interface Result { status: number | null; output: string; docker: string[]; box: string }

/** The processes still running a file of the test's own folder. */
async function running (box: string, file = '') {
  const found: number[] = []
  for (const pid of (await readdir('/proc')).filter(name => /^\d+$/.test(name))) {
    const command = await readFile(`/proc/${pid}/cmdline`, 'utf8').catch(() => '')
    if (command.includes(join(box, file))) found.push(Number(pid))
  }
  return found
}

/** Runs bash with a private folder, `$BOX`, first on its PATH; returns its status, output and docker calls. */
async function run (ctx: TestContext, args: string[], env: Record<string, string>, files: Record<string, string> = {}): Promise<Result> {
  const box = await mkdtemp(join(tmpdir(), 'stall-watch-'))
  let stop = () => {}
  // Also after a timeout, when nothing below the await runs.
  ctx.onTestFinished(async () => {
    stop()
    for (const pid of await running(box)) process.kill(pid, 'SIGKILL')
    await rm(box, { recursive: true, force: true, maxRetries: 5 })
  })
  await writeFile(join(box, 'docker'), DOCKER, { mode: 0o755 })
  await writeFile(join(box, 'docker-calls'), '')
  await writeFile(join(box, 'sleep'), SLEEP, { mode: 0o755 })
  await writeFile(join(box, 'stray'), STRAY)
  for (const [name, text] of Object.entries(files)) await writeFile(join(box, name), text, { mode: 0o755 })

  const { status, output } = await new Promise<Pick<Result, 'status' | 'output'>>((resolve, reject) => {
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
  return { status, output, docker: calls.split('\n').filter(Boolean), box }
}

type Kind = 'own' | 'outside'
const watch = (ctx: TestContext, command: string, env: Record<string, string>, options: string[] = [], kind: Kind = 'outside') =>
  run(ctx, [SCRIPT, '--kind', kind, '--name', 'probe', ...options, '--', 'bash', '-c', command], env)

// Our own code: the loop that counts the looks starts programs all the time, which is progress for an outside one.
const watchWithClock = (ctx: TestContext, command: string, env: Record<string, string>) =>
  run(ctx, [SCRIPT, '--kind', 'own', '--name', 'probe', '--', 'bash', '-c', `${LOOKS}; ${command}`], { ...POLL, ...env }, STAND_IN_CLOCK)

/** Runs a silent command that does something before each look, and expects it to reach its own end. */
async function expectToLive (ctx: TestContext, command: string, files: Record<string, string> = {}) {
  const { status, output } = await run(ctx, [SCRIPT, '--kind', 'outside', '--name', 'probe', '--', 'bash', '-c', `${command}; exit 7`], WORK_WINDOW, files)
  ctx.expect(output).not.toContain('HANG RECORD')
  ctx.expect(status).toBe(7)
}

/** The same, for a worker the command starts and then only waits for, without doing anything itself. */
const expectToLiveOn = (ctx: TestContext, start: string) =>
  expectToLive(ctx, `mkfifo "$BOX/done"; exec 3<> "$BOX/done"; ${start}; read -r <&3`, { worker: WORKER })

const BURN = 'until [ -e "$BOX/twelfth" ]; do :; done'

/** Waits until no stray is left; one that was not killed never ends, and the test times out. */
async function expectNoStray (ctx: TestContext, { box, output }: Result, started: number) {
  ctx.expect(await readFile(join(box, 'started'), 'utf8')).toBe('up\n'.repeat(started))
  while ((await running(box, 'stray')).length > 0) await new Promise(resolve => { setImmediate(resolve) })
  // The script and its reader were not among the stopped.
  ctx.expect(output).toContain('probe duration')
}

describe.concurrent('stall-watch.sh', () => {
  it.for<Kind>(['own', 'outside'])('stops a command that prints nothing and does nothing: %s', async (kind, ctx) => {
    const { status, output } = await watch(ctx, 'sleep 600', SHORT_WINDOW, [], kind)
    ctx.expect(output).toContain('HANG RECORD: probe')
    ctx.expect(status).toBe(124)
  })

  it('lets a silent outside command run while it uses CPU', async ctx => {
    await expectToLive(ctx, BURN)
  })

  it('lets a silent outside command run while it reads and writes, however little', async ctx => {
    await expectToLive(ctx, 'mkfifo "$BOX/wake"; exec 3<> "$BOX/wake"; for n in {1..12}; do read -r <&3; echo > "$BOX/data"; done')
  })

  it('stops our own code when it only uses CPU', async ctx => {
    const { status, output } = await watch(ctx, `${BURN}; exit 7`, WORK_WINDOW, [], 'own')
    ctx.expect(output).toContain('HANG RECORD: probe')
    ctx.expect(status).toBe(124)
  })

  it('counts the work of a child process', async ctx => {
    await expectToLive(ctx, 'bash "$BOX/worker"', { worker: WORKER })
  })

  it('counts an orphan in a process group of its own', async ctx => {
    await expectToLiveOn(ctx, 'env -i bash -c \'set -m; bash "$0" &\' "$BOX/worker"')
  })

  it('counts an orphan in a session of its own', async ctx => {
    await expectToLiveOn(ctx, 'setsid bash -c \'bash "$BOX/worker" &\'')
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
      bash "${SCRIPT}" --kind outside --name probe -- sleep 600
      exit`
    const { status, output } = await run(ctx, ['-c', script], SHORT_WINDOW)
    ctx.expect(output).toContain('HANG RECORD: probe')
    ctx.expect(status).toBe(124)
  })

  it('does not take a clock that is set forward for quiet time', async ctx => {
    const { status, output } = await watchWithClock(ctx, 'looks 2; echo 3600 > "$BOX/clock"; looks 5; exit 7', { STALL_S: '600' })
    ctx.expect(output).not.toContain('HANG RECORD')
    ctx.expect(status).toBe(7)
  })

  it('finds a stall after the clock is set back', async ctx => {
    // timing: allow -- a must-time-out row: five looks without progress, and the command waits for 25
    const { status, output } = await watchWithClock(ctx, 'looks 2; echo -3600 > "$BOX/clock"; looks 25; exit 7', { STALL_S: '5' })
    ctx.expect(output).toContain('HANG RECORD: probe')
    ctx.expect(status).toBe(124)
  })

  it('sees new output after the clock is set back', async ctx => {
    // timing: allow -- six looks without a line are a stall, and there is one before nearly every look
    const { status, output } = await watchWithClock(ctx, 'echo up; looks 2; echo -3600 > "$BOX/clock"; for n in {3..14}; do echo line; looks $n; done; exit 7', { STALL_S: '6' })
    ctx.expect(output).not.toContain('HANG RECORD')
    ctx.expect(status).toBe(7)
  })

  it('does not take a clock that is set forward for quiet time after the command has ended', async ctx => {
    const { status, output } = await watchWithClock(ctx, '(looks 3; echo 3600 > "$BOX/clock"; looks 6; echo late work done) & exit 5', { STALL_S: '600', STALL_DRAIN_S: '600' })
    ctx.expect(output).toContain('late work done')
    ctx.expect(output).not.toContain('leftovers')
    ctx.expect(status).toBe(5)
  })

  it('names a process it could not stop, without its arguments', async ctx => {
    const command = 'bash "$BOX/stray" deaf --password=hunter2 > /dev/null 2>&1 & echo $! > "$BOX/root"; sleep 600'
    const { status, output, box } = await watch(ctx, command, { ...SHORT_WINDOW, 'BASH_FUNC_kill%%': KILL })
    const pid = (await readFile(join(box, 'root'), 'utf8')).trim()
    ctx.expect(output).toMatch(new RegExp(`^::error title=probe stop::this user may not kill it, end not proven: 1 process\\(es\\): ${pid} bash \\(start \\d+\\)$`, 'm'))
    ctx.expect(status).toBe(124)
  })

  it('leaves nothing of a stalled step running', async ctx => {
    const command = `
      setsid bash "$BOX/stray" polite &
      setsid bash "$BOX/stray" deaf &
      setsid env -i bash "$BOX/stray" deaf &
      env -i bash -c 'set -m; bash "$0" deaf &' "$BOX/stray"
      set -- 4; ${STRAYS_UP}; sleep 600`
    const result = await run(ctx, [SCRIPT, '--kind', 'outside', '--name', 'probe', '--', 'bash', '-c', command], WORK_WINDOW, { worker: WORKER })
    ctx.expect(result.output).toContain('told to stop')
    ctx.expect(result.status).toBe(124)
    await expectNoStray(ctx, result, 4)
  })

  it('leaves processes outside a stalled step alone', async ctx => {
    // One in the session the script runs in, one in a session of its own.
    const script = `
      bash "$BOX/stray" outside > /dev/null 2>&1 & one=$!
      setsid bash "$BOX/stray" outside > /dev/null 2>&1 & two=$!
      set -- 2; ${STRAYS_UP}
      bash "${SCRIPT}" --kind outside --name probe -- sleep 600
      code=$?; kill -0 $one && kill -0 $two && echo both alive
      kill $one $two; exit $code`
    const { status, output } = await run(ctx, ['-c', script], WORK_WINDOW, { worker: WORKER })
    ctx.expect(output).toContain('both alive')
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
  const FRACTIONS = [{ STALL_S: '2.5' }, { STALL_S: '', STALL_MIN: '0.05' }, { STALL_SUSPECT_S: '0.4' }]
  it.for(FRACTIONS)('takes a fraction, and never rounds it to 0: %o', async (fraction, ctx) => {
    const { status, output } = await watch(ctx, 'sleep 600', { ...SHORT_WINDOW, ...fraction })
    ctx.expect(output).toContain('HANG RECORD: probe')
    ctx.expect(status).toBe(124)
  })

  it.for(['STALL_S', 'STALL_MIN', 'STALL_POLL_S', 'STALL_DRAIN_S', 'STALL_GRACE_S', 'STALL_SUSPECT_S', 'STALL_SUSPECT_MIN', 'STALL_RX_MIB', 'STALL_DOCKER_S'])('refuses a %s that is not a number', async (setting, ctx) => {
    const { status, output } = await watch(ctx, 'echo ran', { [setting]: 'soon' })
    ctx.expect(output).toContain(`${setting} is not a number: soon`)
    ctx.expect(output).not.toContain('ran')
    ctx.expect(status).toBe(2)
  })

  it('refuses a poll interval of 0, which would never add up to a stall', async ctx => {
    const { status, output } = await watch(ctx, 'echo ran', { STALL_POLL_S: '0.0' })
    ctx.expect(output).toContain('STALL_POLL_S must be above 0: 0.0')
    ctx.expect(output).not.toContain('ran')
    ctx.expect(status).toBe(2)
  })

  it.for(['STALL_CPU_S', 'STALL_IO_MIB'])('refuses the removed setting %s', async (setting, ctx) => {
    const { status, output } = await watch(ctx, 'echo ran', { [setting]: '1' })
    ctx.expect(output).toContain('STALL_CPU_S and STALL_IO_MIB are gone')
    ctx.expect(output).not.toContain('ran')
    ctx.expect(status).toBe(2)
  })

  it.for([[], ['--kind', 'ours'], ['--kind']])('refuses a command without saying whose it is: %o', async (kind, ctx) => {
    const { status, output } = await run(ctx, [SCRIPT, '--name', 'probe', ...kind, '--', 'echo', 'ran'], POLL)
    ctx.expect(output).toContain('--kind own or --kind outside is needed')
    ctx.expect(output).not.toContain('ran')
    ctx.expect(status).toBe(2)
  })

  // A bare key would match other steps' containers too.
  it.for(['step', 'step=', '=probe-1'])('refuses the container label %s', async (label, ctx) => {
    const { status, output, docker } = await watch(ctx, 'echo ran', POLL, ['--containers', label])
    ctx.expect(output).toContain('--containers needs KEY=VALUE')
    ctx.expect(output).not.toContain('ran')
    ctx.expect(status).toBe(2)
    ctx.expect(docker).toEqual([])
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

  it('leaves nothing a finished step left holding its output', async ctx => {
    const command = `
      setsid bash "$BOX/stray" deaf &
      env -i bash -c 'set -m; bash "$0" deaf &' "$BOX/stray"
      set -- 2; ${STRAYS_UP}; exit 5`
    // timing: allow -- a must-time-out row: the leftovers never print or end
    const result = await run(ctx, [SCRIPT, '--kind', 'outside', '--name', 'probe', '--', 'bash', '-c', command], { ...POLL, STALL_S: '600', STALL_DRAIN_S: '2.5' })
    ctx.expect(result.output).toContain('leftovers')
    ctx.expect(result.output).not.toContain('not proven')
    // They are listed by program: arguments can hold secrets.
    ctx.expect(result.output).toMatch(/^ *\d+ .* bash$/m)
    ctx.expect(result.output).not.toContain('/stray')
    ctx.expect(result.status).toBe(5)
    await expectNoStray(ctx, result, 2)
  })

  it('removes the log it made for itself', async ctx => {
    const { status, box } = await watch(ctx, 'echo hello', POLL)
    ctx.expect(status).toBe(0)
    ctx.expect((await readdir(box)).sort()).toEqual(['docker', 'docker-calls', 'sleep', 'stray'])
  })

  it('keeps a log the caller named', async ctx => {
    const { status, box } = await run(ctx, ['-c', `bash "${SCRIPT}" --kind own --log "$BOX/logs/step.log" -- echo hello`], POLL)
    ctx.expect(status).toBe(0)
    ctx.expect(await readFile(join(box, 'logs/step.log'), 'utf8')).toBe('hello\n')
  })
})
