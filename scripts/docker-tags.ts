// Turns a release tag into the Docker tags it publishes, on every registry.
//
//   node scripts/docker-tags.ts <tag> <repository>
//
// It reads the release tags of <repository>, a git remote or URL, and prints two lines for
// $GITHUB_OUTPUT: `tags=`, and `left=` with the names that stay on a newer release and why.
//
// Node runs this file as it is, with no packages installed.
import { execFileSync } from 'node:child_process'
import { compareVersions } from './release/auto-release.ts'
import { runAsScript } from './release/product.ts'

export const IMAGES: readonly string[] = [
  'ghcr.io/bilbospocketses/svgedit',
  'docker.io/bilbospocketses/svgedit'
]

// The two channels a release can have. Anything else is refused, not guessed at: a prerelease
// tagged `latest` reaches everyone who runs the image without naming a tag.
const NUMBER = '(?:0|[1-9]\\d*)'
const RELEASE = new RegExp(`^v?(${NUMBER}\\.${NUMBER}\\.${NUMBER}(-beta(?:\\.${NUMBER})?)?)$`)
const CHANNEL_NAMES = { stable: ['stable', 'latest'], beta: ['beta'] } as const

interface Release { version: string; channel: keyof typeof CHANNEL_NAMES }

function parse (tag: string): Release | undefined {
  const [, version, beta] = RELEASE.exec(tag) ?? []
  return version === undefined ? undefined : { version, channel: beta === undefined ? 'stable' : 'beta' }
}

function releaseOf (tag: string): Release {
  const release = parse(tag)
  if (release === undefined) throw new Error(`not a release tag: "${tag}" (expected v1.2.3 or v1.2.3-beta.4)`)
  return release
}

/** The version's own tag on every registry. Unlike a channel's names, it belongs to one release only. */
export function versionTags (releaseTag: string): string[] {
  const { version } = releaseOf(releaseTag)
  return IMAGES.map(image => `${image}:${version}`)
}

const releasesIn = (gitTags: string[]): Release[] =>
  gitTags.filter(tag => tag.startsWith('v')).flatMap(tag => parse(tag) ?? [])

/**
 * The first release in `gitTags`, when that is not `releaseTag` itself. First is the lowest version,
 * not the oldest tag: a release that is tagged while this one waits is newer, so it changes nothing.
 * auto-release.yml makes only versions newer than the last, and git tells no times without a clone.
 */
export function earlierRelease (releaseTag: string, gitTags: string[]): string | undefined {
  const { version: own } = releaseOf(releaseTag)
  const first = releasesIn(gitTags).reduce((lowest, { version }) => compareVersions(version, lowest) < 0 ? version : lowest, own)
  return first === own ? undefined : `v${first}`
}

export interface DockerTags {
  /** The full image references to publish. */
  tags: string[]
  /** The channel names that stay where they are, and why. Empty when they all move. */
  left: string
}

/**
 * The version's own tag always, and its channel's names only when `gitTags`, the repository's tags,
 * has no newer release of that channel: an older release can be published again later.
 */
export function dockerTags (releaseTag: string, gitTags: string[]): DockerTags {
  const own = releaseOf(releaseTag)
  const versions = releasesIn(gitTags).filter(({ channel }) => channel === own.channel).map(({ version }) => version)
  const newest = versions.reduce((best, version) => compareVersions(version, best) > 0 ? version : best, own.version)
  const channelNames = CHANNEL_NAMES[own.channel]
  const names = newest === own.version ? [own.version, ...channelNames] : [own.version]
  return {
    tags: IMAGES.flatMap(image => names.map(name => `${image}:${name}`)),
    left: newest === own.version ? '' : `${channelNames.join(', ')} (v${newest} is newer)`
  }
}

/**
 * The release tags of `repository`. Fails when git does, and on a tag push when `releaseTag`, the one
 * being published, is not among them: with an empty or old list, a release could look like the first
 * or the newest. A dry run publishes no tag, so it may have none.
 */
export function releaseTags (repository: string, releaseTag: string): string[] {
  const refs = execFileSync('git', ['ls-remote', '--tags', '--refs', '--', repository, 'refs/tags/v*'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  const tags = refs.split('\n').flatMap(line => line.split('\trefs/tags/').slice(1))
  if (process.env['GITHUB_EVENT_NAME'] === 'push' && !tags.includes(releaseTag)) {
    throw new Error(`git does not list ${releaseTag} in ${repository}, so its list of tags is wrong or old. Nothing is published. Run this again later`)
  }
  return tags
}

await runAsScript(import.meta.url, 'docker-tags', () => {
  const [tag, repository] = process.argv.slice(2)
  if (tag === undefined || repository === undefined) throw new Error('usage: docker-tags.ts <tag> <repository>')
  const { tags, left } = dockerTags(tag, releaseTags(repository, tag))
  process.stdout.write(`tags=${tags.join(' ')}\nleft=${left}\n`)
})
