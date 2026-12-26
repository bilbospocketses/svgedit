/**
 * The bundled packages whose own comments in the bundles hold their license notice, and what those
 * comments must say. Every other bundled package has its license text in THIRD-PARTY-NOTICES.md.
 */
export const NOTICES_IN_BUNDLES: Record<string, RegExp[]> = {
  '@lit/reactive-element': [/Copyright 2017 Google LLC/],
  lit: [/Copyright 2017 Google LLC/],
  'lit-element': [/Copyright 2017 Google LLC/],
  'lit-html': [/Copyright 2017 Google LLC/],
  dompurify: [/DOMPurify .* Cure53/, /regenerator-runtime .* Facebook/],
  html2canvas: [/html2canvas .* Niklas von Hertzen/],
  jspdf: [
    /jsPDF - PDF Document creation from JavaScript/,
    /jsPDF filters PlugIn/,
    /Unicode Bidi Engine/,
    /Steven Spungin/,
    /Dominik Homberger/
  ],
  pako: [/pako .* https:\/\/github\.com\/nodeca\/pako/]
}
