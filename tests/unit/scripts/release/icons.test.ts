// @vitest-environment node
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const REPO = fileURLToPath(new URL('../../../../', import.meta.url))

describe('app icons', () => {
  const ico = (): Buffer => readFileSync(join(REPO, 'launcher/assets/svgedit.ico'))

  it('has every size Windows asks for', () => {
    const bytes = ico()
    const sizes = Array.from({ length: bytes.readUInt16LE(4) }, (_, i) => bytes.readUInt8(6 + 16 * i) || 256)
    expect(sizes.sort((a, b) => a - b)).toEqual([16, 20, 24, 32, 40, 48, 64, 96, 128, 256])
  })

  it('has a 256 pixel PNG for Linux', () => {
    const file = join(REPO, 'launcher/assets/svgedit.png')
    const bytes = readFileSync(file)
    expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([256, 256])
  })
})
