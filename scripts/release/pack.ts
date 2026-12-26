// Turns the staged folder into this system's packages: an MSI on Windows, an AppImage on Linux.
//
//   node scripts/release/pack.ts [--out <folder>]
//
// Needs scripts/release/stage.ts first, the .NET SDK, and mksquashfs on Linux.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { parseArgs } from 'node:util'
import { RUNTIME, checkRuntime, setRuntime } from './appimage-runtime.ts'
import { fetchVerified } from './download.ts'
import { PRODUCT, ROOT, appVersion, exeName, feedChannel, outFolders, packageFiles, platformOf, runAsScript, type Platform } from './product.ts'
import { VPK_VERSION, checkVpkMatchesCrate, crateVersion, installVpk } from './vpk.ts'

export interface PackOptions {
  platform: Platform
  version: string
  stageDir: string
  packagesDir: string
  /** The folder with svgedit.ico and svgedit.png. */
  assetsDir: string
}

export function packArguments ({ platform, version, stageDir, packagesDir, assetsDir }: PackOptions): string[] {
  const forSystem = platform === 'win32'
    ? ['--icon', join(assetsDir, 'svgedit.ico'), '--msi', '--instLocation', 'PerMachine']
    : ['--icon', join(assetsDir, 'svgedit.png'), '--categories', 'Graphics;VectorGraphics']
  return [
    'pack',
    '--packId', PRODUCT.id,
    '--packTitle', PRODUCT.title,
    '--packAuthors', PRODUCT.authors,
    '--packVersion', version,
    '--packDir', stageDir,
    '--mainExe', exeName(platform),
    '--channel', feedChannel(platform, version),
    '--outputDir', packagesDir,
    ...forSystem
  ]
}

await runAsScript(import.meta.url, 'pack', async () => {
  const platform = platformOf(process.platform)
  const { values } = parseArgs({ options: { out: { type: 'string' } } })
  const { cache, stage, packages } = outFolders(values.out)
  const version = appVersion()
  checkVpkMatchesCrate(VPK_VERSION, crateVersion(readFileSync(join(ROOT, 'launcher', 'Cargo.lock'), 'utf8')))
  const vpk = await installVpk({ cacheDir: cache, platform })
  const runtimeFile = join(cache, `${basename(RUNTIME.url)}-${RUNTIME.sha256.slice(0, 12)}`)
  if (platform === 'linux') {
    await fetchVerified(RUNTIME.url, RUNTIME.sha256, runtimeFile)
    setRuntime(dirname(vpk), readFileSync(runtimeFile))
  }

  // vpk reads older packages it finds here, and would build an update from them.
  rmSync(packages, { recursive: true, force: true })
  mkdirSync(packages, { recursive: true })
  const assetsDir = join(ROOT, 'launcher', 'assets')
  execFileSync(vpk, packArguments({ platform, version, stageDir: stage, packagesDir: packages, assetsDir }), { stdio: 'inherit' })

  const [installer = ''] = packageFiles(platform, version)
  if (platform === 'win32') {
    const script = join(ROOT, 'scripts', 'release', 'msi-program-files.ps1')
    execFileSync('pwsh', ['-NoProfile', '-File', script, '-Msi', join(packages, installer), '-AppFolder', PRODUCT.id], { stdio: 'inherit' })
  } else {
    checkRuntime(join(packages, installer), readFileSync(runtimeFile))
  }
  console.log(`Packed ${join(packages, installer)}`)
})
