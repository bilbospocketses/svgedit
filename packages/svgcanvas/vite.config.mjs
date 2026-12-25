import { resolve } from 'node:path'
import { defineConfig } from 'vite'

export default defineConfig({
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: true,
    lib: {
      entry: resolve(import.meta.dirname, 'svgcanvas.js'),
      formats: ['es'],
      fileName: () => 'svgcanvas.js'
    },
    rolldownOptions: {
      output: {
        codeSplitting: false,
        // The editor bundles this file, so the license notices dropped here are missing there too.
        comments: { legal: true }
      }
    }
  }
})
