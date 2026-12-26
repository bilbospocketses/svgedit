import { afterEach, describe, expect, it, vi } from 'vitest'
import { debug, error, info, LogLevel, setLogLevel, warn } from '../../packages/svgcanvas/common/logger.js'

const levels = { error, warn, info, debug }

describe('logger', () => {
  afterEach(() => {
    setLogLevel(LogLevel.WARN)
    vi.restoreAllMocks()
  })

  it.each(['error', 'warn', 'info', 'debug'] as const)('%s prints the start of a very long message and says how much is left out', (level) => {
    // A message may quote a whole drawing, 16 MB in one line; nobody reads that
    setLogLevel(LogLevel.DEBUG)
    const print = vi.spyOn(console, level).mockImplementation(() => {})
    levels[level](`start${'x'.repeat(1_000_000)}`, undefined, 'test')
    expect(print).toHaveBeenCalledTimes(1)
    expect(print.mock.calls[0]![0]).toBe(`[SVGCanvas] [test] start${'x'.repeat(1995)} ... (998005 more characters)`)
  })

  it('prints a message of 2000 characters whole', () => {
    const print = vi.spyOn(console, 'warn').mockImplementation(() => {})
    warn('x'.repeat(2000))
    expect(print.mock.calls).toEqual([[`[SVGCanvas] ${'x'.repeat(2000)}`]])
  })
})
