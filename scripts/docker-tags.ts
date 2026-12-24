// Turns a release tag into the Docker tags it publishes, on every registry.
//
//   node scripts/docker-tags.ts <tag>    print them as a `tags=` line for $GITHUB_OUTPUT
//
// Node runs this file as it is, with no packages installed.
import { realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const IMAGES: readonly string[] = [
  'ghcr.io/bilbospocketses/svgedit',
  'docker.io/bilbospocketses/svgedit'
]

// The two channels a release can have. Anything else is refused, not guessed at: a prerelease
// tagged `latest` reaches everyone who runs the image without naming a tag.
const RELEASE = /^v?(\d+\.\d+\.\d+(-beta(?:\.\d+)?)?)$/

/** The full image references to publish. A beta moves only `beta`. */
export function dockerTags (releaseTag: string): string[] {
  const match = RELEASE.exec(releaseTag)
  const version = match?.[1]
  if (version === undefined) {
    throw new Error(`not a release tag: "${releaseTag}" (expected v1.2.3 or v1.2.3-beta.4)`)
  }
  const names = match?.[2] === undefined ? [version, 'stable', 'latest'] : [version, 'beta']
  return IMAGES.flatMap(image => names.map(name => `${image}:${name}`))
}

// Node resolves symlinks in import.meta.url, so the path it was started with needs the same.
if (process.argv[1] !== undefined && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.stdout.write(`tags=${dockerTags(process.argv[2] ?? '').join(' ')}\n`)
  } catch (error) {
    console.error(`docker-tags: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
