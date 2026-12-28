// @vitest-environment jsdom
// The number that a person types, or that the page address gives as text. A comma counts as a dot.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as units from '../../packages/svgcanvas/core/units.js'
import ConfigObj from '../../src/editor/ConfigObj.js'

describe('a typed number', () => {
  it.each([
    ['2,5', 2.5], ['2.5', 2.5], [' 2,5 ', 2.5], ['-0,5', -0.5], [',5', 0.5], ['7', 7], ['0', 0], ['1e2', 100], [7, 7], [0, 0]
  ])('%j is %d', (typed, number) => { expect(units.readTyped(typed)).toBe(number) })

  it.each([
    '', ' ', 'abc', '2,5px', '80%', '1.000,5', '1,000.5', '1,2,3', '1.2.3', '1e400', '-1e400', 'Infinity', NaN, Infinity, null, undefined
  ])('%j is none', (typed) => { expect(units.readTyped(typed)).toBeNaN() })
})

describe('a typed length', () => {
  beforeEach(() => {
    units.init({
      getBaseUnit: () => 'px', getHeight: () => 600, getWidth: () => 800, getRoundDigits: () => 4, getElement: () => null
    } as unknown as Parameters<typeof units.init>[0])
    Object.assign(units.getTypeMap(), { in: 96, cm: 96 / 2.54, mm: 96 / 25.4 })
  })

  it.each([
    ['300', 300], ['300,5', 300.5], [300, 300], ['2.5in', 240], ['2,5in', 240], ['2,5IN', 240], ['300px', 300], ['50%', 400],
    ['12,75', 12.75], ['12,75in', 1224], ['1,0000', 1], ['1000', 1000], ['1.000', 1]
  ])('%j is %d', (typed, length) => { expect(units.readLength('width', typed)).toBe(length) })

  it('goes by the height for a height', () => { expect(units.readLength('height', '50%')).toBe(300) })

  it.each([
    '', ' ', '0', '0cm', '-5', '-5cm', '0%', 'abc', 'cm', '21 cm', '21foo', '1.2.3cm', '1.000,5cm', '1e400', '1e400cm', 'fit', null, undefined,
    '1,000', '1,000px', ' 1,000 ', '21,000CM', '1,200%', '12,345'
  ])('%j is none', (typed) => { expect(units.readLength('width', typed)).toBeNaN() })
})

describe('the step of the grid in the settings', () => {
  const opened = (query: string, ...calls: Parameters<ConfigObj['setConfig']>[]) => {
    history.replaceState(null, '', `/editor/index.html${query}`)
    const config = new ConfigObj({ storage: null } as unknown as ConstructorParameters<typeof ConfigObj>[0])
    for (const call of calls) config.setConfig(...call)
    config.load()
    return config
  }
  afterEach(() => { history.replaceState(null, '', '/') })

  it.each([['2,5', 2.5], ['7', 7], ['abc', 10], ['', 10], ['0', 10], ['-1', 10], ['1.000,5', 10]])('is %j in the address: %d', (given, step) => {
    expect(opened(`?snappingStep=${given}`).curConfig.snappingStep).toBe(step)
  })

  it('stays what the page around the editor has set, whatever the address says', () => {
    for (const given of ['2,5', 'abc']) expect(opened(`?snappingStep=${given}`, [{ snappingStep: 5 }]).curConfig.snappingStep).toBe(5)
  })

  it('can come from the address when that page lets it, and what is none leaves the step of the page', () => {
    const page: Parameters<ConfigObj['setConfig']> = [{ snappingStep: '5,5' }, { allowInitialUserOverride: true }]
    expect(opened('', page).curConfig.snappingStep).toBe(5.5)
    expect(opened('?snappingStep=2,5', page).curConfig.snappingStep).toBe(2.5)
    expect(opened('?snappingStep=abc', page).curConfig.snappingStep).toBe(5.5)
  })

  it('stays when a later call gives none, and the other settings of that call count', () => {
    const { curConfig } = opened('', [{ snappingStep: 5 }], [{ snappingStep: 'abc', gridColor: '#123456' }])
    expect(curConfig).toMatchObject({ snappingStep: 5, gridColor: '#123456' })
  })
})
