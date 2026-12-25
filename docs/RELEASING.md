# Releasing svgedit

A release is a label on a pull request. Three workflows do the rest:

1. Merge a PR with the label `release:beta` or `release:stable`.
2. `auto-release.yml` opens a PR titled `chore: bump to vX.Y.Z`. It sets the version everywhere,
   dates the changelog's Unreleased notes, and merges by itself when CI is green.
3. That merge makes `auto-release.yml` tag the commit `vX.Y.Z`.
4. The tag starts `release.yml`, which builds the packages and publishes the GitHub release. It also
   starts `docker-publish.yml`, which publishes the Docker image. Neither waits for the other.

A PR without either label releases nothing. Its notes wait under `## [Unreleased]`.

Only the bump PR itself leads to a tag: it comes from the branch `auto-release/vX.Y.Z` of this
repository. Another PR with the same title is treated like any other.

Never bump a version or push a `v*` tag by hand. Tags are protected: nobody can move or delete
one, so a bad tag uses up its version number.

## Which version comes next

| Now | `release:beta` | `release:stable` |
| --- | --- | --- |
| `7.4.1` | `7.4.2-beta.1` | `7.4.2` |
| `7.4.2-beta.1` | `7.4.2-beta.2` | `7.4.2` |

For any other number, start `auto-release.yml` by hand with the version you want:

```bash
gh workflow run auto-release.yml -f version=9.0.0-beta.1
```

It opens the same bump PR for exactly that version, and steps 2 to 4 above follow. The labels then
count on from it. It takes only `X.Y.Z` and `X.Y.Z-beta.N`, and only a version newer than the
current one: `8.0.0-beta.2` comes before `8.0.0-beta.10`, which comes before `8.0.0`.

## Two releases at once

Every request gets its turn, one at a time. If a bump PR is still open when the next one starts, the
newer version stays and the other one is not released on its own. Its changes are on `master`, so the
newer release holds them:

- **The new request is newer,** such as `7.4.2` after `7.4.2-beta.2`. The older bump PR is closed,
  with a comment that names the newer version.
- **The open bump PR is newer.** It is made again from the newest `master`, and the run says which
  version overtook the request. If you asked for the older version by hand, the run fails instead.

## The first release

The first release is `8.0.0-beta.1`. The files say `7.4.1`, so a label would make `7.4.2-beta.1`
or `7.4.2` instead. After the setup below and a dry run, make it by hand:

```bash
gh workflow run auto-release.yml -f version=8.0.0-beta.1
```

Until that bump is merged, don't put a release label on any PR. After it, `release:beta` makes
`8.0.0-beta.2`, and `release:stable` makes `8.0.0`.

If the first `Docker image` run stops before its step "Publish every tag" starts, nothing was
published, and re-running it is right. Once that step has started, don't re-run it: a registry may not
say that it already has the image, and a second run could then publish two different images under one
version. Create the repository that is missing by hand first, as described under
[When a release fails](#when-a-release-fails), and then release the next version.

After it is published, check that the image on GHCR is public, because a new package can start as
private. On your GitHub profile, open **Packages** > `svgedit`. If it is private, open **Package
settings**, click **Change visibility** under "Danger Zone" and select **Public**. This is permanent.

## One-time setup

The repository owner does this once, before the first release.

1. **Create a GitHub App** (Settings > Developer settings > GitHub Apps). It needs no webhook, and
   two repository permissions: **Contents: read and write** and **Pull requests: read and write**.
   Install it on this repository only.
2. **Add four secrets** (repository Settings > Secrets and variables > Actions):
   - `RELEASE_APP_ID`: the app's ID.
   - `RELEASE_APP_PRIVATE_KEY`: a private key made on the app's page, the whole `.pem` text.
   - `DOCKER_USERNAME`: the Docker Hub account that can push to `bilbospocketses/svgedit`.
   - `DOCKER_PAT`: an access token of that account that may read and write.
3. **Create the two labels:**

   ```bash
   gh label create release:beta --color FBCA04 --description "Merging this PR releases a beta"
   gh label create release:stable --color 0E8A16 --description "Merging this PR releases a stable version"
   ```

The app is needed because GitHub starts no workflow for what the built-in `GITHUB_TOKEN` does: the
bump PR would get no CI, and the tag no build. GitHub also signs the commits an app makes through
its API, and `master` takes only signed commits.

Without the app's secrets, ordinary merges still pass. A merge that asks for a release fails, and the
error names the missing secret. Without the Docker secrets, the GitHub release still goes out, but no
image does, not even to GHCR.

## What a release contains

| File | For |
| --- | --- |
| `SvgEdit-stable.msi` | Windows. Installs for all users, in `C:\Program Files\SvgEdit` |
| `SvgEdit-stable-Portable.zip` | Windows, without installing |
| `SvgEdit-linux-stable.AppImage` | Linux |
| `SvgEdit-<version>-*-full.nupkg`, `releases.*.json` | Velopack's update files, one set per system |
| `SHA256SUMS` | Checksums of all of the above |

A beta has `beta` in place of `stable`. Every package carries its own Node and runs that one, so
users install nothing else. The one exception is a user who sets `SVGEDIT_DEPS_PATH` to a folder
with another Node. The packages are not code-signed, so Windows SmartScreen warns about the MSI.

Each file has a build attestation, which proves that this repository's workflow made it:

```bash
gh attestation verify SvgEdit-stable.msi --repo bilbospocketses/svgedit
```

No release is marked as a pre-release, not even a beta. Velopack's GitHub source skips releases
with that mark, so beta users would never be offered one.

## The Windows install folder

The install folder stays writable by administrators only. The app keeps nothing there: its settings
and logs are in `C:\ProgramData\svgedit`, and Velopack keeps its working files in the user's
`%LocalAppData%\SvgEdit`.

The app has no in-app updater yet. A future one will need an administrator prompt to install an
update.

After it builds the MSI, `release.yml` runs `scripts/release/check-msi.ts`. That installs the MSI,
starts the app once, reads the permissions of the whole folder and uninstalls it again. The build
fails if any account other than SYSTEM, Administrators or TrustedInstaller can write there, or if
the app changed a file there. While the app runs, its data folder holds another `node.exe` that
cannot run, so the build also fails if the app does not use its own. Run it only on a machine you can
throw away.

## Dry run

A dry run builds the same files from any branch and publishes nothing:

```bash
gh workflow run release.yml --ref <branch>
gh run watch
gh run download --name release
```

GitHub offers this only once `release.yml` is on `master`. Do one before the first release, and
after any change to `scripts/release/`, `launcher/` or the workflow. CI builds no package, so a dry
run is the only check of the MSI and its install folder. Install the MSI on a clean Windows machine
and start the AppImage on a clean Linux one.

The Docker image has a dry run of its own. It builds, tests and scans both platforms, lists the tags
a release would publish, and says whether a registry already has the version:

```bash
gh workflow run docker-publish.yml --ref <branch>
```

Do one before the first release too. It logs in to GHCR for the lookup, as a release does, and logs
out again before the last step. Only that shows what GHCR answers while the image does not exist yet.
If the run stops there, fix it before you tag: a tag's run always uses the files of that tag.

## Build a package by hand

On the system the package is for, with Rust, the .NET SDK and, on Linux, `mksquashfs`:

```bash
npm ci
npm run build
npm run build:launcher -- --locked --target x86_64-unknown-linux-musl
node scripts/release/stage.ts
node scripts/release/pack.ts
```

On Windows the target is `x86_64-pc-windows-msvc`. The packages land in `out/packages/`. On Linux
without a musl linker, `--target x86_64-unknown-linux-gnu` on both commands makes a package that is
good enough to test, but it needs this machine's glibc or newer, so don't ship it.

## When a release fails

Nothing is published until every build has passed. `gh run list --workflow release.yml` and
`gh run list --workflow auto-release.yml` show what stopped.

- **The PR was merged without its label.** Add the label to the merged PR, then re-run the
  `Auto Release` run of its merge.
- **The secrets are missing.** Add them, then re-run the failed `Auto Release` run, or the
  `Docker image` run when it is a Docker secret.
- **The bump PR does not merge.** If CI failed, fix the cause on `master` first. Then re-run the
  `Auto Release` run that opened the PR. It moves the same PR to a fresh commit on the newest
  `master`, which also clears a changelog conflict. Do this only while the bump PR is open: after
  it has merged, a re-run releases the next version.
- **The tag job failed.** Re-run it. It makes the tag only if it is missing, and only if every
  file holds that version.
- **A build failed for a temporary reason,** such as a download that stopped. Re-run the failed jobs
  of the `Release` run. Finished builds are kept for 7 days. After that, re-run all jobs.
- **A build failed because of the code.** That version is used up. Fix it in a PR with a release
  label, and the next version goes out. The changelog section of the failed version stays.

An older release can still be published this way after a newer one. GitHub's "Latest" mark then stays
with the newer version, betas included.

The Docker image of an older release gets only its own version's tag. `stable` and `latest`, or
`beta`, stay where they are as soon as git has a newer tag of the same channel, even if that
version's image was never published. The log of the `Docker image` run says which names it left.

A published version keeps its Docker image. Re-running its run only copies that image to the tags and
the registry that miss it. New Debian fixes need a new version. The run stops when the two registries
hold different images of the version, or when one of them gives no clear answer. The log shows the
answer and says what to do.

A registry may answer "denied" while the repository does not exist yet. Only the first release goes
on after that, so a later one stops while a repository is missing. If the first version's
`Docker image` run never started its step "Publish every tag", re-run it, then the later one. GitHub
allows that for 30 days. If the step had started, or if a re-run cannot work, create the repository
by hand and re-run the later version:

- **Docker Hub:** open **My Hub** > **Repositories** > **Create repository**. The name is `svgedit`,
  the visibility **Public**.
- **GHCR:** the first push creates it. Log in with a classic token that has `write:packages`, and push
  any image as `svgedit`, with a tag that is no version, such as `setup`. In its **Package settings**,
  under "Manage Actions access", add this repository with the role **Write**.

Re-running only a failed publish job works for 7 days, the time GitHub keeps the built images. After
that, use "Re-run all jobs".

**A published release is bad.** GitHub locks a release once it is published: its files and its tag
can no longer be changed. Only the title, the notes, and the pre-release and "Latest" marks can.
Don't delete it, because some users already have it, and its tag name can never be used again.
Release a fix. To take the bad one out of the "Latest" spot until then:

```bash
gh release edit vX.Y.Z --prerelease
```

## Pinned versions

Dependabot does not see these. Each is written only where the table says:

| What | Where | How to update |
| --- | --- | --- |
| vpk, Velopack's packaging tool | `scripts/release/vpk.ts` | Match the `velopack` crate in `launcher/Cargo.lock`. A unit test fails when vpk is older than the crate. Take the hash as shown below |
| Node | `scripts/release/seed-node.ts` | Take both hashes from `SHASUMS256.txt.asc` in `https://nodejs.org/dist/<version>/`, after checking its signature against [the release keys](https://github.com/nodejs/release-keys) |
| AppImage runtime | `scripts/release/appimage-runtime.ts` | Use a dated release of [type2-runtime](https://github.com/AppImage/type2-runtime/releases), never `continuous`. Check `runtime-x86_64.sig` |
| Grype, which scans the Docker image | `.github/scripts/docker-scan.sh` and `docker-images.json` | Pick one of [its releases](https://github.com/anchore/grype/releases). `docker buildx imagetools inspect` prints the digest of its image. Then do a dry run of the Docker image |

A new vpk can change the MSI. Read its release notes, and do a dry run. To get its hash:

```bash
version=1.3.39-g8d2844f
curl -fsSO https://api.nuget.org/v3-flatcontainer/vpk/$version/vpk.$version.nupkg
dotnet nuget verify --all vpk.$version.nupkg
openssl dgst -sha512 -binary vpk.$version.nupkg | base64 -w0
curl -fsS --compressed https://api.nuget.org/v3/registration5-gz-semver2/vpk/$version.json
sha256sum vpk.$version.nupkg
```

The second `curl` prints a `catalogEntry` address. Open it: its `packageHash` must equal the SHA-512
above, and it must list no dependencies. A dependency would need a pin of its own. Then put the
SHA-256 in `vpk.ts`.

### What a build checks

The release scripts check every program they download against its pinned SHA-256 before it runs or
goes into a package. A cached copy is checked again each time. vpk is also installed again for each
build, from the checked package only, so an earlier install is never used.

The pinned AppImage runtime replaces the one inside that vpk before it packs, so the AppImage and the
copy of it in the Linux update package both start with it. The build fails if the two differ, or if
the feed has another size or hash for the package.

These are trusted without a pin of ours:

- the tools on GitHub's runners, and what they install: Rust through `rustup`, and apt packages
- the actions, which are pinned by commit, and the Node and .NET SDK that two of them install
- `moby/buildkit:buildx-stable-1`, which builds the Docker image, and
  `docker/buildkit-syft-scanner:stable-1`, which lists the packages in it: they come with Docker's own
  build tool and follow its version

npm and Cargo check their packages against the hashes in `package-lock.json` and
`launcher/Cargo.lock`.

## App icon

Both icons are drawn from `src/editor/images/logo.svg`. When the logo changes, draw them again:

```bash
bash scripts/release/make-icons.sh
```

It writes to a new temporary folder and prints the path on its last line. Look at the result, then
copy both files and commit them:

```bash
cp <printed folder>/svgedit.ico launcher/assets/svgedit.ico
cp <printed folder>/svgedit.png launcher/assets/svgedit.png
```
