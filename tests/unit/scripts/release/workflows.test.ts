// @vitest-environment node
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const workflow = (name: string): string => readFileSync(new URL(`../../../../.github/workflows/${name}`, import.meta.url), 'utf8')
/** One job's lines, without comments. */
const job = (name: string, text: string): string =>
  (new RegExp(`^ {2}${name}:\\n((?: {4}.*\\n|\\s*\\n| {2}#.*\\n)+)`, 'm').exec(text)?.[1] ?? '').replace(/(^|\s)#.*$/gm, '$1')

// GitHub's default cancels a waiting job when another one starts to wait.
it.each([['auto-release.yml', 'bump'], ['release.yml', 'publish'], ['docker-publish.yml', 'publish']])('%s lets every %s job wait its turn', (file, name) => {
  expect(job(name, workflow(file))).toMatch(/concurrency:\n {6}group: \S+\n {6}queue: max\n/)
})

it('asks the script whether a release is the latest', () => {
  const publish = job('publish', workflow('release.yml'))
  expect(publish).toContain('latest=$(node scripts/release/release-files.ts latest "$GITHUB_REF_NAME")')
  expect(publish).toMatch(/gh release create .* --latest="\$latest" /)
})

it('checks that the released launcher is static as the launcher\'s own workflow does', () => {
  /** What stands below a step's name and its condition, with its comments. */
  const check = (file: string, name: string): string =>
    new RegExp(`^ {6}- name: ${name}\\n(?: {8}if: .*\\n)?((?: {8}.*\\n)+)`, 'm').exec(workflow(file))?.[1] ?? ''
  const own = check('launcher.yml', 'Verify Linux binary is static')
  expect(own).toContain('BIN=target/x86_64-unknown-linux-musl/release/svgedit\n')
  expect(check('release.yml', 'Check the launcher is static')).toBe(own.replace('BIN=', 'BIN=launcher/'))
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

  const steps = (yaml: string): string[] => yaml.split(/^ {6}- /m).slice(1)
  /** The one step of a job whose first line has `name`. */
  const step = (yaml: string, name: string): string => {
    const found = steps(yaml).filter(lines => (lines.split('\n')[0] ?? '').includes(name))
    expect(found).toHaveLength(1)
    return found[0] ?? ''
  }

  it('publishes only after the checks, the build, the tests and the scan have passed', () => {
    const image = job('image', text)
    expect(publish).toMatch(/^ {4}needs: \[plan, image\]\n/m)
    expect(image).toMatch(/^ {4}needs: plan\n/m)
    expect(step(image, 'Test the image')).toMatch(/^.*\n {8}run: .* -- bash \.github\/scripts\/docker-smoke\.sh svgedit:ci\n\s*$/)
    expect(step(image, 'Scan the image')).toMatch(/^.*\n {8}if: github\.event_name != 'pull_request'\n {8}run: .* -- bash \.github\/scripts\/docker-scan\.sh svgedit:ci\n\s*$/)
  })

  // setup-node caches npm's folder because package.json names npm. A job that installs nothing
  // finishes first and saves an empty one, under the key the jobs that install restore.
  it('saves no npm cache from a job that installs no packages', () => {
    const names = [...text.slice(text.indexOf('\njobs:\n')).matchAll(/^ {2}([\w-]+):$/gm)].map(([, name = '']) => name)
    expect(names).toEqual(['plan', 'image', 'publish'])
    const setups = names.map(name => job(name, text)).filter(yaml => !/\bnpm (ci|i|install)\b/.test(yaml))
      .flatMap(steps).filter(lines => lines.includes('uses: actions/setup-node@'))
    expect(setups).toHaveLength(2)
    expect(setups.filter(lines => !/^ {10}package-manager-cache: false$/m.test(lines))).toEqual([])
  })

  it('looks for the version after both logins and before publishing, in a dry run too', () => {
    const order = ['Log in to GHCR', 'Log in to Docker Hub', 'Look for the version', 'Fetch both platforms', 'Publish every tag']
      .map(name => steps(publish).indexOf(step(publish, name)))
    expect(order).toEqual([...order].sort((a, b) => a - b))

    const look = step(publish, 'Look for the version')
    expect(look).toContain(' -- node scripts/docker-published.ts "$RELEASE" origin "$GITHUB_OUTPUT"\n')
    expect(look).toContain('id: published\n')
    expect(look).not.toMatch(/^ {8}(if|continue-on-error):/m)
    expect(step(publish, 'Fetch both platforms')).toContain("if: steps.published.outputs.source == 'new-build'\n")
    expect(step(publish, 'Publish every tag')).toContain('SOURCE: ${{ steps.published.outputs.source }}\n')
  })

  // The answer for an image that does not exist yet must be known before the first tag.
  it('logs a dry run in to GHCR as a release does, for the lookup only', () => {
    const login = step(publish, 'Log in to GHCR')
    expect(login).toContain('GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}\n')
    expect(login).not.toMatch(/^ {8}(if|continue-on-error):/m)

    const logout = step(publish, 'Log out of GHCR')
    expect(logout).toMatch(/^.*\n {8}if: github\.event_name != 'push'\n {8}run: docker logout ghcr\.io\n\s*$/)
    const at = steps(publish).indexOf(logout)
    expect(steps(publish)[at - 1]).toBe(step(publish, 'Look for the version'))
    expect(steps(publish).slice(at + 1).join('')).not.toContain('docker login')
  })

  it('gives the Docker Hub secrets to steps of a tag push only', () => {
    const users = ['plan', 'image', 'publish'].flatMap(name => steps(job(name, text))).filter(lines => lines.includes('secrets.DOCKER_'))
    expect(users.map(lines => lines.split('\n')[0])).toEqual(['name: Check the Docker Hub secrets are set', 'name: Log in to Docker Hub'])
    expect(users.filter(lines => !/^ {8}if: github\.event_name == 'push'$/m.test(lines))).toEqual([])
    expect(text.match(/secrets\.DOCKER_/g)).toHaveLength(4)
  })

  it('has one command that can push, in the step the tests below run', () => {
    const PUSHES = /imagetools create|docker (?:image )?push|--push|type=registry|push=true/g
    expect(['plan', 'image', 'publish'].flatMap(name => job(name, text).match(PUSHES) ?? [])).toEqual(['imagetools create'])
    expect(step(publish, 'Publish every tag')).toContain('docker buildx imagetools create "${options[@]}"')
  })

  // The watcher may stop its step, and an upload stopped halfway leaves half a release.
  it('pushes without the stall watcher, as release.yml does', () => {
    expect(step(publish, 'Publish every tag')).not.toContain('stall-watch')
    expect(step(job('publish', workflow('release.yml')), 'Publish the release')).not.toContain('stall-watch')
  })

  let dir: string
  beforeEach(() => {
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'svgedit-publish-')))
    mkdirSync(join(dir, 'bin'))
    mkdirSync(join(dir, '.github', 'scripts'), { recursive: true })
    // Runs the command, and keeps its output in the --log file, without watching it.
    writeFileSync(join(dir, '.github', 'scripts', 'stall-watch.sh'), 'log=/dev/null\nwhile [ "$1" != -- ]; do if [ "$1" = --log ]; then log=$2; fi; shift; done\nshift\n"$@" > "$log" || exit\ncat "$log"\n')
  })
  afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

  /** Runs one publish step's own script as GitHub does, in a folder of its own with these stand-in programs. */
  const run = (name: string, programs: Record<string, string>, env: Record<string, string>) => {
    const [, script = ''] = /^ {8}run: \|\n((?: {10}.*\n)+)/m.exec(step(publish, name)) ?? []
    expect(script).not.toBe('')
    for (const [program, body] of Object.entries(programs)) {
      writeFileSync(join(dir, 'bin', program), `#!/bin/sh\n${body}\n`)
      chmodSync(join(dir, 'bin', program), 0o755)
    }
    const PATH = `${join(dir, 'bin')}${delimiter}${process.env['PATH'] ?? ''}`
    const { status, stdout } = spawnSync('bash', ['-e', '-c', script], { encoding: 'utf8', cwd: dir, env: { ...process.env, PATH, ...env } })
    return { status, stdout }
  }

  describe('the step that works out the names', () => {
    const names = (node: string) => {
      const output = join(dir, 'output')
      writeFileSync(output, 'before=1\n')
      const { status } = run('Work out the Docker tags', { node }, { RELEASE: 'v8.0.1', RUNNER_TEMP: dir, GITHUB_OUTPUT: output })
      return { status, output: readFileSync(output, 'utf8') }
    }

    it('hands the script\'s two lines to the steps after it', () => {
      expect(names('echo "tags=$*"; echo left=none')).toEqual({ status: 0, output: 'before=1\ntags=scripts/docker-tags.ts v8.0.1 origin\nleft=none\n' })
    })

    it('fails with the script, and hands on nothing', () => {
      expect(names('echo "tags=a:1"; exit 1')).toEqual({ status: 1, output: 'before=1\n' })
    })
  })

  describe('the step that publishes', () => {
    const NEW = { amd64: `sha256:${'a'.repeat(64)}`, arm64: `sha256:${'b'.repeat(64)}` }
    const PUBLISHED = `one/app@sha256:${'c'.repeat(64)}`

    /** The arguments its `docker` got. Undefined when it never ran. */
    const publishing = (event: string, env: { TAGS: string; SOURCE: string }) => {
      const { status, stdout } = run('Publish every tag', { docker: 'printf "%s\\n" "$@" > docker-args' }, { GITHUB_EVENT_NAME: event, LEFT: '', ...env })
      const args = join(dir, 'docker-args')
      return { status, stdout, docker: existsSync(args) ? readFileSync(args, 'utf8').trimEnd().split('\n') : undefined }
    }
    const exported = (digests: Record<string, string>): void => {
      for (const [arch, digest] of Object.entries(digests)) {
        mkdirSync(join(dir, 'images', `image-${arch}`), { recursive: true })
        writeFileSync(join(dir, 'images', `image-${arch}`, 'index.json'), JSON.stringify({ manifests: [{ digest }] }))
      }
    }
    const create = ['buildx', 'imagetools', 'create', '--tag', 'one/app:8', '--tag', 'two/app:8']
    const TAGS = 'one/app:8 two/app:8'

    it.each([['push', []], ['workflow_dispatch', ['--dry-run']]])('makes one image of both platforms\' new builds on %s', (event, options) => {
      exported(NEW)
      const layouts = Object.entries(NEW).map(([arch, digest]) => `oci-layout://${dir}/images/image-${arch}@${digest}`)
      expect(publishing(event, { TAGS, SOURCE: 'new-build' })).toMatchObject({ status: 0, docker: [...create, ...options, ...layouts] })
    })

    // The built images are not there: GitHub keeps them for 7 days only.
    it.each([['push', []], ['workflow_dispatch', ['--dry-run']]])('copies the published image as it is on %s', (event, options) => {
      expect(publishing(event, { TAGS, SOURCE: PUBLISHED })).toMatchObject({ status: 0, docker: [...create, ...options, '--prefer-index=false', PUBLISHED] })
    })

    it.each(['workflow_dispatch', 'schedule', 'pull_request', ''])('never pushes on an event other than a tag push: "%s"', event => {
      exported(NEW)
      for (const SOURCE of ['new-build', PUBLISHED]) {
        const { docker } = publishing(event, { TAGS, SOURCE })
        expect(docker?.slice(0, 3)).toEqual(['buildx', 'imagetools', 'create'])
        expect(docker).toContain('--dry-run')
      }
    })

    it.each(['push', 'workflow_dispatch'])('stops without tags, or without a source, on %s', event => {
      exported(NEW)
      for (const env of [{ TAGS: '', SOURCE: 'new-build' }, { TAGS: ' ', SOURCE: PUBLISHED }, { TAGS, SOURCE: '' }, { TAGS, SOURCE: 'one/app:8' }]) {
        const result = publishing(event, env)
        expect(result).toMatchObject({ status: 1, docker: undefined })
        expect(result.stdout).toContain('::error title=')
      }
    })
  })

  // Its `docker` prints what follows a tag's "=".
  const check = (tags: string, left: string) =>
    run('Check every tag serves the same image', { docker: 'for last; do :; done\necho "${last#*=}"' }, { TAGS: tags, LEFT: left })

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
