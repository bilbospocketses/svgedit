// @vitest-environment node
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { NOTICES_IN_BUNDLES } from '../license-notices.js'

// These read the output of `npm run build`, as CI does: it builds before the unit tests.
const root = fileURLToPath(new URL('../../', import.meta.url))
const read = (path: string): string => {
  const file = resolve(root, path)
  if (!existsSync(file)) throw new Error(`${path} is missing: run "npm run build" first`)
  return readFileSync(file, 'utf8')
}

describe('built files', () => {
  it('iife-Editor.js runs in strict mode, like Editor.js', () => {
    // A directive counts only as the first statement, and only in plain quotes.
    expect(read('dist/editor/iife-Editor.js').slice(0, 80)).toMatch(/^(['"])use strict\1;/)
  })
})

describe('license notices of the bundled libraries', () => {
  /** The installed folder of each package that one of `paths` lies in, by package name. */
  const findPackages = (paths: string[]): Array<[name: string, folder: string]> =>
    paths.flatMap(path => {
      const [, folder, name] = /^(.*\/node_modules\/((?:@[^/]+\/)?[^/]+))\//.exec(path.replaceAll('\\', '/')) ?? []
      return folder && name ? [[name, folder] as [string, string]] : []
    })

  // Editor.js bundles the built svgcanvas.js, whose own libraries only its source map names.
  const sources: Record<string, () => Array<[string, string]>> = {
    'svgcanvas.js': () => {
      const map = JSON.parse(read('packages/svgcanvas/dist/svgcanvas.js.map')) as { sources: string[] }
      return findPackages(map.sources.map(source => resolve(root, 'packages/svgcanvas/dist', source)))
    },
    'Editor.js': () => findPackages(
      [...read('dist/editor/Editor.js').matchAll(/^\/\/ (node_modules\/\S+)/gm)].map(([, path]) => resolve(root, path!))
    ),
    extensions: () => findPackages(
      readdirSync(resolve(root, 'dist/editor/extensions'), { recursive: true, encoding: 'utf8' })
        .filter(path => path.startsWith('node_modules') && path.endsWith('.js'))
        .map(path => resolve(root, path))
    )
  }

  /** The license text under each `### name` heading. */
  const texts = new Map(
    [...read('THIRD-PARTY-NOTICES.md').matchAll(/^### (\S+)\n[^#`]*```\n([\s\S]*?)\n```$/gm)]
      .map(([, name, text]) => [name!, text!.trim()])
  )
  const readLicenses = (folder: string): string[] =>
    readdirSync(folder).filter(file => /^licen[cs]e/i.test(file)).map(file => readFileSync(resolve(folder, file), 'utf8').trim())

  it.each(Object.entries(sources))('every library in %s has its notice', (_file, find) => {
    const packages = new Map(find())
    expect(packages.size, 'libraries found').toBeGreaterThan(0)
    const problems = [...packages].filter(([name]) => !(name in NOTICES_IN_BUNDLES)).flatMap(([name, folder]) => {
      const text = texts.get(name)
      if (text === undefined) return [`${name}: no notice in the bundles and no text in THIRD-PARTY-NOTICES.md`]
      return readLicenses(folder).includes(text) ? [] : [`${name}: the text differs from the installed license file`]
    })
    expect(problems).toEqual([])
  })

  it('the libraries inside html2canvas have the installed license text', () => {
    // html2canvas ships them in its own file, so no build output names them.
    for (const name of ['base64-arraybuffer', 'css-line-break', 'text-segmentation', 'utrie']) {
      expect(readLicenses(resolve(root, 'node_modules', name)), name).toContain(texts.get(name))
    }
  })
})
