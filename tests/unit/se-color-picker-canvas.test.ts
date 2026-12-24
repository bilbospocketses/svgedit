// @vitest-environment jsdom
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const colors = vi.hoisted(() => ({ created: new Set<unknown>() }))

vi.mock('../../src/editor/components/jgraduate/ColorModel.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/editor/components/jgraduate/ColorModel.js')>()
  return {
    ...real,
    hsvToRgb: (...args: Parameters<typeof real.hsvToRgb>) => {
      const rgb = real.hsvToRgb(...args)
      colors.created.add(rgb)
      return rgb
    }
  }
})

await import('../../src/editor/components/jgraduate/se-color-picker.js')

type Mode = 'h' | 's' | 'v' | 'r' | 'g' | 'b' | 'a'
type Picker = HTMLElement & { _mode: Mode, updateComplete: Promise<boolean>, _renderMap: () => void, _renderBar: () => void }

describe('se-color-picker canvases', () => {
  let picker: Picker
  let drawn: Uint8ClampedArray

  beforeEach(async () => {
    // jsdom has no canvas, so record the pixels the picker writes.
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      createImageData: (width: number, height: number) => ({ data: new Uint8ClampedArray(width * height * 4) }),
      putImageData: ({ data }: ImageData) => { drawn = data }
    } as unknown as null)
    picker = document.createElement('se-color-picker') as unknown as Picker
    picker.setAttribute('color', '3366997f')
    document.body.append(picker)
    await picker.updateComplete
  })

  afterEach(() => {
    document.body.textContent = ''
    vi.restoreAllMocks()
  })

  const pixels = (draw: () => void): string => {
    draw()
    return createHash('sha256').update(drawn).digest('hex').slice(0, 12)
  }

  // Recorded from the picker before it reused its color array.
  it.each<[Mode, map: string, bar: string]>([
    ['h', 'bc8c9fcef3da', '5a90928c81f3'],
    ['s', 'cc3ccf7ff68b', '208c6424f821'],
    ['v', '8fc98f196259', 'b0cabfc699dc'],
    ['r', '7acfe6b42b13', '3d7b1d6306d4'],
    ['g', '3c2561e1f6bb', 'a8d4ca39048e'],
    ['b', '658204cb8b57', '5f0b61dae89f'],
    ['a', 'bc8c9fcef3da', '513a41f7ff07']
  ])('draws the same pixels in %s mode', (mode, map, bar) => {
    picker._mode = mode
    expect([mode, pixels(() => { picker._renderMap() }), pixels(() => { picker._renderBar() })]).toEqual([mode, map, bar])
  })

  it.each<Mode>(['h', 's', 'v', 'a'])('draws the map in %s mode with one color array, not one per pixel', (mode) => {
    picker._mode = mode
    colors.created.clear()
    picker._renderMap()
    expect(colors.created.size).toBe(1)
  })

  it.each<Mode>(['h', 's', 'v'])('draws the bar in %s mode with one color array, not one per row', (mode) => {
    picker._mode = mode
    colors.created.clear()
    picker._renderBar()
    expect(colors.created.size).toBe(1)
  })
})
