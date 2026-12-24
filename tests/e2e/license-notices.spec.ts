import { test, expect } from './fixtures.js'

// The bundled libraries' licenses require their notices to ship, and a bundler option decides
// whether a minified build keeps them. Add a library here when its notice joins the bundle.
const NOTICES = {
  Lit: /Copyright 2017 Google LLC/,
  DOMPurify: /DOMPurify .* Cure53/,
  'regenerator-runtime': /regenerator-runtime .* Facebook/,
  jsPDF: /jsPDF - PDF Document creation from JavaScript/,
  "jsPDF's plugins": /jsPDF filters PlugIn/,
  "jsPDF's bidi engine": /Unicode Bidi Engine/,
  "Steven Spungin's jsPDF plugins": /Steven Spungin/,
  "jsPDF's WebP decoder": /Dominik Homberger/,
  pako: /pako .* https:\/\/github\.com\/nodeca\/pako/,
  html2canvas: /html2canvas .* Niklas von Hertzen/,
  cssesc: /https:\/\/mths\.be\/cssesc/
}

for (const file of ['Editor.js', 'iife-Editor.js']) {
  test(`${file} carries the license notices of the libraries in it`, async ({ request }) => {
    const response = await request.get(`/${file}`)
    expect(response.ok()).toBe(true)
    const legalComments = ((await response.text()).match(/\/\*[\s\S]*?\*\//g) ?? [])
      .filter(comment => comment.startsWith('/*!') || comment.includes('@license'))
      .map(comment => comment.replace(/[\s*]+/g, ' '))
    const missing = Object.entries(NOTICES)
      .filter(([, notice]) => !legalComments.some(comment => notice.test(comment)))
      .map(([library]) => library)
    expect(missing).toEqual([])
  })
}
