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

  /** The license text under each `### name` heading. Two versions of a library can have one each. */
  const texts = [...read('THIRD-PARTY-NOTICES.md').matchAll(/^### (\S+)\n[^#`]*```\n([\s\S]*?)\n```$/gm)]
    .map(([, name, text]): [name: string, text: string] => [name!, text!.trim()])
  const readLicenses = (folder: string): string[] =>
    readdirSync(folder).filter(file => /^licen[cs]e/i.test(file)).map(file => readFileSync(resolve(folder, file), 'utf8').trim())

  /** What is missing or different, for each package with neither a notice in the bundles nor its own license text in `texts`. */
  const findProblems = (
    packages: Array<[name: string, folder: string]>,
    texts: Array<[name: string, text: string]>,
    readLicenses: (folder: string) => string[]
  ): string[] => {
    // By folder, as two versions of one library can be installed and bundled.
    const byFolder = new Map(packages.map(([name, folder]) => [folder, name]))
    return [...byFolder].filter(([, name]) => !Object.hasOwn(NOTICES_IN_BUNDLES, name)).flatMap(([folder, name]) => {
      const own = texts.filter(([heading]) => heading === name).map(([, text]) => text)
      if (!own.length) return [`${name}: no notice in the bundles and no text in THIRD-PARTY-NOTICES.md`]
      const installed = readLicenses(folder)
      return own.some(text => installed.includes(text)) ? [] : [`${name} in ${folder}: the text differs from the installed license file`]
    })
  }

  it.each(Object.entries(sources))('every library in %s has its notice', (_file, find) => {
    const packages = find()
    expect(packages.length, 'libraries found').toBeGreaterThan(0)
    expect(findProblems(packages, texts, readLicenses)).toEqual([])
  })

  it('the libraries inside html2canvas have the installed license text', () => {
    // html2canvas ships them in its own file, so no build output names them.
    const packages = ['base64-arraybuffer', 'css-line-break', 'text-segmentation', 'utrie']
      .map((name): [string, string] => [name, resolve(root, 'node_modules', name)])
    expect(findProblems(packages, texts, readLicenses)).toEqual([])
  })

  describe('the comparison', () => {
    const licenses: Record<string, string[]> = { '/lib': ['new text'], '/other/lib': ['old text'], '/constructor': ['its text'] }
    const compare = (packages: Array<[string, string]>, texts: Array<[string, string]>) =>
      findProblems(packages, texts, folder => licenses[folder]!)
    const twoVersions: Array<[string, string]> = [['lib', '/other/lib'], ['lib', '/lib']]

    it('names the version of a library whose license text is missing', () => {
      expect(compare(twoVersions, [['lib', 'new text']]))
        .toEqual(['lib in /other/lib: the text differs from the installed license file'])
    })

    it('accepts two versions of a library with a text each', () => {
      expect(compare(twoVersions, [['lib', 'old text'], ['lib', 'new text']])).toEqual([])
    })

    it('wants a notice for a library named like something every object has', () => {
      expect(compare([['constructor', '/constructor']], []))
        .toEqual(['constructor: no notice in the bundles and no text in THIRD-PARTY-NOTICES.md'])
    })

    it('accepts such a library with its installed text', () => {
      expect(compare([['constructor', '/constructor']], [['constructor', 'its text']])).toEqual([])
    })
  })
})
