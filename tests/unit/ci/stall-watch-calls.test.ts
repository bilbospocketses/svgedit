// @vitest-environment node
// How the workflows call the stall watchdog. stall-watch.test.ts and .ps1 test the watchdog itself.
import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (file: string): string => readFileSync(new URL(`../../../.github/${file}`, import.meta.url), 'utf8')
const files = (folder: string): string[] => readdirSync(new URL(`../../../.github/${folder}`, import.meta.url)).map(name => `${folder}/${name}`)
const workflows = files('workflows').filter(name => /\.ya?ml$/.test(name))

/** Every call of the watchdog, from the script's name to the end of its line, joined to one line. */
function callsIn (yaml: string): string[] {
  const commands = yaml
    // A folded block is one line. A backslash joins a line to the next one.
    .replace(/^( *)(.*: >-?)\n((?:\1 +\S.*\n|\s*\n)+)/gm, (_, indent: string, key: string, block: string) => `${indent}${key} ${block.trim().replace(/\s*\n\s*/g, ' ')}\n`)
    .replace(/\\\n\s*/g, '')
    .split('\n').filter(line => !line.trimStart().startsWith('#'))
  return commands.flatMap(line => [...line.matchAll(/(?<=scripts\/)stall-watch\.(?:sh|ps1)\b.*?(?=scripts\/stall-watch\.|$)/g)].map(([call]) => call))
}
/** Without a kind the watchdog refuses to start the command. The .ps1 takes it only as the first argument. */
const saysTheKind = (call: string): boolean => /^stall-watch\.(?:sh|ps1)["']? --kind (?:own|outside) /.test(call)

describe('finding the calls', () => {
  it.each([
    ['on one line', '        run: bash .github/scripts/stall-watch.sh KIND--name Lint -- npm run lint\n'],
    ['over several lines, folded', '        run: >-\n          bash .github/scripts/stall-watch.sh KIND--name "A check" --\n          python3 check.py\n          --repo .\n        env:\n          A: b\n'],
    ['folded before the first option', '        run: >-\n          bash .github/scripts/stall-watch.sh\n          KIND--name "A check" -- python3 check.py\n'],
    ['over several lines, with a backslash', '        run: |\n          bash ../.github/scripts/stall-watch.sh KIND--name "rustup" -- \\\n            rustup toolchain install stable\n          rustup default stable\n'],
    ['with a backslash before the first option', '        run: |\n          bash ../.github/scripts/stall-watch.sh \\\n            KIND--name "rustup" -- rustup toolchain install stable\n'],
    ['of the .ps1', '        run: pwsh -NoProfile -File ../.github/scripts/stall-watch.ps1 KIND"cargo fmt" cargo fmt --check\n']
  ])('sees one %s, with and without a kind', (_, yaml) => {
    const [bare, own, wrong] = ['', '--kind own ', '--kind ours '].map(kind => callsIn(yaml.replace('KIND', kind)))
    for (const calls of [bare, own, wrong]) expect(calls).toHaveLength(1)
    expect(bare?.map(saysTheKind)).toEqual([false])
    expect(own?.map(saysTheKind)).toEqual([true])
    expect(wrong?.map(saysTheKind)).toEqual([false])
  })

  it('sees each of two calls in one step, and none in a comment', () => {
    const yaml = '      # Runs under .github/scripts/stall-watch.sh.\n        run: |\n          bash scripts/stall-watch.sh --kind own -- a\n          # bash scripts/stall-watch.sh -- b\n          bash scripts/stall-watch.sh -- c && bash scripts/stall-watch.sh -- d\n'
    expect(callsIn(yaml).map(saysTheKind)).toEqual([true, false, false])
  })

  it('does not take a kind among the command\'s own arguments', () => {
    expect(callsIn('run: pwsh -File scripts/stall-watch.ps1 "Title" tool --kind own x\n').map(saysTheKind)).toEqual([false])
  })
})

it('every step the watchdog runs says whose program it waits for', () => {
  const calls = workflows.flatMap(name => callsIn(read(name)).map(call => ({ name, call })))
  for (const script of ['stall-watch.sh', 'stall-watch.ps1']) {
    expect(calls.filter(({ call }) => call.startsWith(script)), script).not.toEqual([])
  }
  expect(calls.filter(({ call }) => !saysTheKind(call))).toEqual([])
})

// A container runs on when the client that started it is stopped, so the watchdog stops it by its label.
it('a step that starts containers names their label to the watchdog', () => {
  const starters = files('scripts').filter(name => name.endsWith('.sh')).flatMap(name => {
    const starts = read(name).split('\n').filter(line => !line.trimStart().startsWith('#') && /\bdocker run\b/.test(line))
    return starts.map(line => ({ name, label: / --label (\S+=\S+) /.exec(line)?.[1] }))
  })
  expect(starters).not.toEqual([])
  const calls = workflows.flatMap(name => callsIn(read(name)))
  for (const { name, label } of starters) {
    expect(label, name).toBeDefined()
    const callers = calls.filter(call => call.includes(name))
    expect(callers, name).not.toEqual([])
    expect(callers.filter(call => !call.includes(` --containers ${label} `)), name).toEqual([])
  }
  expect(new Set(starters.map(({ label }) => label)).size).toBe(starters.length)
})
