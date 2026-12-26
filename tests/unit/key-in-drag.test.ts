import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import Editor from '../../src/editor/Editor.js'

// The whole editor. A press on the canvas leaves the keyboard in the number field, so a key can come while
// the mouse drags. These rows send what Chromium and Firefox send for the keys. jsdom draws nothing and has
// no live transform list: `installTransformList` and the matrices below stand in for that.

const NS = 'http://www.w3.org/2000/svg'
const DRAWING = `<svg xmlns="${NS}" width="640" height="480"><g class="layer"><title>Layer 1</title>
  <rect id="rect" x="60" y="60" width="60" height="40"/></g></svg>`

type Transform = SVGTransform & { cx?: number, cy?: number }

/** Gives an element a transform list that is one with its attribute, as in browsers. */
const installTransformList = (element: Element): void => {
  const write = ({ type, angle, cx = 0, cy = 0, matrix: { a, b, c, d, e, f } }: Transform): string => {
    if (type === SVGTransform.SVG_TRANSFORM_TRANSLATE) { return `translate(${e} ${f})` }
    if (type === SVGTransform.SVG_TRANSFORM_ROTATE) { return `rotate(${angle} ${cx} ${cy})` }
    return `matrix(${[a, b, c, d, e, f].join(' ')})`
  }
  let items: Transform[] = []
  let written: string | null = null
  const read = (): Transform[] => {
    const attribute = element.getAttribute('transform')
    if (attribute !== written) {
      const parsed = document.createElementNS(NS, 'rect')
      if (attribute) { parsed.setAttribute('transform', attribute) }
      const { baseVal } = parsed.transform
      items = Array.from({ length: baseVal.numberOfItems }, (_, i) => baseVal.getItem(i))
      written = attribute
    }
    return items
  }
  const change = <T>(edit: (list: Transform[]) => T): T => {
    const result = edit(read())
    written = items.map(write).join(' ')
    element.setAttribute('transform', written)
    return result
  }
  const baseVal = {
    get numberOfItems () { return read().length },
    getItem: (i: number) => read()[i],
    appendItem: (item: Transform) => change((list) => { list.push(item); return item }),
    insertItemBefore: (item: Transform, i: number) => change((list) => { list.splice(i, 0, item); return item }),
    replaceItem: (item: Transform, i: number) => change((list) => { list[i] = item; return item }),
    removeItem: (i: number) => change(list => list.splice(i, 1)[0]),
    clear: () => { change((list) => { list.length = 0 }) }
  }
  Object.defineProperty(element, 'transform', { value: { baseVal } })
}

let editor: Editor

beforeAll(async () => {
  const proto = SVGElement.prototype as unknown as Record<string, unknown>
  proto.getScreenCTM = proto.getCTM = () => new SVGMatrix()
  Element.prototype.scroll ??= () => {}
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener () {}, removeEventListener () {} }))
  const container = document.createElement('div')
  document.body.append(container)
  editor = new Editor(container)
  editor.setConfig({ extensions: [], userExtensions: [], noDefaultExtensions: true, noStorageOnLoad: true })
  await editor.init()
})
afterAll(() => { vi.unstubAllGlobals() })

const byId = (id: string): Element => document.getElementById(id)!
const inputOf = (field: string): HTMLInputElement => byId(field).shadowRoot!.querySelector('input')!
/** The components draw themselves a moment later, and the selection box follows in a timer. */
const settle = () => new Promise((resolve) => { setTimeout(resolve) })
const steps = () => editor.svgCanvas.undoMgr.getUndoStackSize()
const shape = () => Object.fromEntries([...byId('rect').attributes].filter(({ name }) => name !== 'style').map(({ name, value }) => [name, value]))

const mouse = (type: string, at: Element, [clientX, clientY]: readonly [number, number], buttons = 1): void => {
  at.dispatchEvent(new MouseEvent(type, { bubbles: true, composed: true, cancelable: true, clientX, clientY, button: 0, buttons }))
}
const tell = (input: HTMLInputElement, type: string): void => {
  input.dispatchEvent(new Event(type, { bubbles: true, composed: type === 'input' }))
}

/** A digit tells `input`. An arrow key steps the number and tells `input` and `change`. */
const KEYS = {
  digit: async (input: HTMLInputElement) => {
    input.value += '7'
    tell(input, 'input')
    await settle()
  },
  'arrow key': async (input: HTMLInputElement) => {
    input.stepUp()
    tell(input, 'input')
    tell(input, 'change')
    await settle()
  }
}
type Key = keyof typeof KEYS

/** Tab. The field tells `change` when the last key was a digit, then `focusout`. */
const leave = async (input: HTMLInputElement, last: Key | null) => {
  if (last === 'digit') { tell(input, 'change') }
  input.dispatchEvent(new FocusEvent('focusout', { bubbles: true, composed: true }))
  input.blur()
  await settle()
}

/** What the mouse does to the shape: where it presses, how far it goes, and a field that shows something else. */
const ACTS = {
  drag: { press: 'rect', from: [70, 70], by: [50, 20], field: 'rect_width', mode: 'select' },
  resize: { press: 'selectorGrip_resize_e', from: [120, 80], by: [20, 0], field: 'selected_x', mode: 'resize' },
  turn: { press: 'selectorGrip_rotate', from: [90, 40], by: [30, 25], field: 'rect_width', mode: 'rotate' }
} as const
type Act = keyof typeof ACTS

const enter = async (field: string): Promise<HTMLInputElement> => {
  editor.leftPanel.clickSelect()
  if (!editor.svgCanvas.setSvgString(DRAWING)) { throw new Error('the drawing did not open') }
  editor.svgCanvas.undoMgr.resetUndoStack()
  installTransformList(byId('rect'))
  mouse('mousedown', byId('rect'), [70, 70])
  mouse('mouseup', byId('rect'), [70, 70], 0)
  await settle()
  const input = inputOf(field)
  input.focus()
  input.value = ''
  return input
}

/** Types a digit, takes the mouse to the shape, and types a key: after the release, or with the button down. */
const run = async (does: Act, key: Key | null, isReleasedFirst: boolean) => {
  const { press, from: [x, y], by: [dx, dy], field, mode } = ACTS[does]
  const input = await enter(field)
  const states = [shape()]
  await KEYS.digit(input)
  states.push(shape())

  const at = byId(press)
  mouse('mousedown', at, [x, y])
  mouse('mousemove', at, [x + dx / 2, y + dy / 2])
  mouse('mousemove', at, [x + dx, y + dy])
  await settle()
  expect(editor.svgCanvas.getCurrentMode(), 'the mouse does what is meant').toBe(mode)
  expect(document.activeElement?.id, 'the keyboard is in the field').toBe(field)
  const release = () => { mouse('mouseup', at, [x + dx, y + dy], 0) }
  if (isReleasedFirst) {
    release()
    states.push(shape())
  }
  if (key) {
    await KEYS[key](input)
    states.push(shape())
  }
  if (!isReleasedFirst) {
    mouse('mousemove', at, [x + 2 * dx, y + 2 * dy])
    release()
  }
  await settle()
  const released = shape()
  await leave(input, key ?? 'digit')
  return { states, released, end: shape() }
}

/** Every state on the way back, the last one first, and then every state on the way forth. */
const walk = () => {
  const { undoMgr } = editor.svgCanvas
  const [back, forth] = [[] as ReturnType<typeof shape>[], [] as ReturnType<typeof shape>[]]
  while (steps()) {
    undoMgr.undo()
    back.push(shape())
  }
  while (undoMgr.getRedoStackSize()) {
    undoMgr.redo()
    forth.push(shape())
  }
  return { back, forth }
}

describe('a key in a number field while the mouse drags the shape', () => {
  for (const does of ['drag', 'resize', 'turn'] as const) {
    for (const key of ['digit', 'arrow key'] as const) {
      it(`${does}, ${key}: the drag ends at the key, and the number comes on top`, async () => {
        const { states, end: wanted } = await run(does, key, true)
        const [start, typed, dragged] = states
        expect(wanted, 'the release first').toEqual(states[3])
        expect(new Set(states.map(state => JSON.stringify(state))).size, 'four different states').toBe(4)

        const { released, end } = await run(does, key, false)
        expect(released, 'after the release').toEqual(wanted)
        expect(end, 'after leaving the field').toEqual(wanted)
        expect(walk(), 'undo and redo').toEqual({ back: [dragged, typed, start], forth: [typed, dragged, wanted] })
      })
    }
  }

  it('without a key the drag goes on to its release, with the keyboard in the field', async () => {
    const { states: [start, typed], end } = await run('drag', null, false)
    expect(end).toEqual({ ...typed, transform: 'matrix(1 0 0 1 100 40)' })
    expect(walk()).toEqual({ back: [typed, start], forth: [typed, end] })
  })
})
