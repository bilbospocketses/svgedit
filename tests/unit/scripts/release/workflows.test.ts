// @vitest-environment node
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { describe, expect, it } from 'vitest'

const workflow = (name: string): string => readFileSync(new URL(`../../../../.github/workflows/${name}`, import.meta.url), 'utf8')
/** One job's lines, without comments. */
const job = (name: string, text: string): string =>
  (new RegExp(`^ {2}${name}:\\n((?: {4}.*\\n|\\s*\\n| {2}#.*\\n)+)`, 'm').exec(text)?.[1] ?? '').replace(/(^|\s)#.*$/gm, '')

// GitHub's default cancels a waiting job when another one starts to wait.
it.each([['auto-release.yml', 'bump'], ['release.yml', 'publish'], ['docker-publish.yml', 'publish']])('%s lets every %s job wait its turn', (file, name) => {
  expect(job(name, workflow(file))).toMatch(/concurrency:\n {6}group: \S+\n {6}queue: max\n/)
})

it('asks the script whether a release is the latest', () => {
  const publish = job('publish', workflow('release.yml'))
  expect(publish).toContain('latest=$(node scripts/release/release-files.ts latest "$GITHUB_REF_NAME")')
  expect(publish).toMatch(/gh release create .* --latest="\$latest" /)
})

// The docker-keeps check does not read `container:`, only the marker beside it.
it('runs the browser tests in the image docker-images.json declares', () => {
  const { images } = JSON.parse(readFileSync(new URL('../../../../docker-images.json', import.meta.url), 'utf8')) as { images: Array<{ ref: string }> }
  const declared = images.map(image => image.ref).filter(ref => ref.startsWith('mcr.microsoft.com/playwright:'))
  expect(declared).toHaveLength(1)
  // `\W` for the marker's colon: written out, this line would be a marker too.
  const containers = [...workflow('ci.yml').matchAll(/^ +container: (.*?)(?: # docker-keep\W (.*))?$/gm)].map(([, ref, marker]) => ({ ref, marker }))
  expect(containers).toEqual(Array(2).fill({ ref: declared[0], marker: declared[0] }))
})

describe('publishing the Docker image', () => {
  const text = workflow('docker-publish.yml')
  const publish = job('publish', text)
  const group = (yaml: string): string | undefined => /^ *group: (.+)$/m.exec(yaml)?.[1]

  it('has a lock of its own, the same for every version, and cancels no run that publishes', () => {
    expect(group(publish)).toMatch(/^[\w-]+$/)
    expect(group(publish)).not.toBe(group(job('publish', workflow('release.yml'))))
    expect(publish).not.toContain('cancel-in-progress')
    expect(text).toContain("cancel-in-progress: ${{ github.event_name == 'pull_request' }}")
    // GitHub cancels a waiting run when another one joins its group, so a dry run on a tag must not share the release's.
    expect(group(text)).toContain('${{ github.event_name }}')
  })

  it('works out the names inside the lock, from the tags on GitHub', () => {
    const values = (name: string): Array<string | undefined> => [...publish.matchAll(new RegExp(`^ +${name}: (.*)$`, 'gm'))].map(match => match[1])
    expect(publish).toMatch(/ -- node scripts\/docker-tags\.ts "\$RELEASE" origin\n/)
    expect(values('TAGS')).toEqual(Array(2).fill('${{ steps.names.outputs.tags }}'))
    expect(values('LEFT')).toEqual(Array(2).fill('${{ steps.names.outputs.left }}'))
  })

  /** Runs the last step's own script. Its `docker` is a stand-in that prints what follows a tag's "=". */
  const check = (tags: string, left: string) => {
    const [, script = ''] = /- name: Check every tag serves the same image\n(?: {8}\S.*\n)* {8}run: \|\n((?: {10}.*\n)+)/.exec(publish) ?? []
    const dir = mkdtempSync(join(tmpdir(), 'svgedit-check-'))
    try {
      writeFileSync(join(dir, 'docker'), '#!/bin/sh\nfor last; do :; done\necho "${last#*=}"\n')
      chmodSync(join(dir, 'docker'), 0o755)
      const env = { ...process.env, PATH: `${dir}${delimiter}${process.env['PATH'] ?? ''}`, TAGS: tags, LEFT: left }
      const { status, stdout } = spawnSync('bash', ['-e', '-c', script], { encoding: 'utf8', env })
      return { status, stdout }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }

  it('checks a version\'s tag alone, and says which names it left and why', () => {
    expect(check('a:8.0.1=sha256:1 b:8.0.1=sha256:1', 'stable, latest (v8.0.2 is newer)')).toEqual({
      status: 0,
      stdout: 'a:8.0.1=sha256:1 sha256:1\nb:8.0.1=sha256:1 sha256:1\nNot moved: stable, latest (v8.0.2 is newer)\n'
    })
  })

  it('checks every name when all of them moved, and fails when one differs', () => {
    expect(check('a:8=sha256:1 a:latest=sha256:1', '')).toEqual({ status: 0, stdout: 'a:8=sha256:1 sha256:1\na:latest=sha256:1 sha256:1\n' })
    expect(check('a:8=sha256:1 a:latest=sha256:2', '').status).toBe(1)
  })
})
