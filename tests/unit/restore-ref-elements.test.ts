// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import type SvgCanvas from '../../packages/svgcanvas/svgcanvas.js'
import { ChangeElementCommand } from '../../packages/svgcanvas/core/history.js'
import { NS } from '../../packages/svgcanvas/core/namespaces.js'
import { createSvgCanvasFixture } from './helpers/createSvgCanvasFixture.js'

// Saving removes the defs nothing uses. Undoing a delete must bring back every one the shape needs.
describe('undoing a delete after a save', () => {
  let svgCanvas: SvgCanvas

  beforeEach(() => { svgCanvas = createSvgCanvasFixture() })

  const deleteSaveUndo = (defs: string, shape: string): Element => {
    svgCanvas.setSvgString(
      `<svg xmlns="${NS.SVG}" width="100" height="100"><defs>${defs}</defs><g class="layer"><title>Layer 1</title>${shape}</g></svg>`
    )
    svgCanvas.selectOnly([svgCanvas.getElement('r')!])
    svgCanvas.deleteSelectedElements()
    svgCanvas.getSvgString()
    svgCanvas.undoMgr.undo()
    expect(svgCanvas.getElement('r')).not.toBeNull()
    return svgCanvas.getSvgContent()
  }
  const STOP = '<stop offset="0" stop-color="#ff0000"/>'

  it('restores a gradient and the templates it builds on', () => {
    const content = deleteSaveUndo(
      `<linearGradient id="a">${STOP}</linearGradient><linearGradient id="b" href="#a"/><linearGradient id="c" href="#b"/>`,
      '<rect id="r" width="9" height="9" fill="url(#c)"/>'
    )
    expect(['a', 'b', 'c'].filter((id) => !content.querySelector(`[id="${id}"]`))).toEqual([])
  })

  it('restores the symbol a use draws, and what the symbol uses', () => {
    const content = deleteSaveUndo(
      `<linearGradient id="a">${STOP}</linearGradient><symbol id="s"><rect width="9" height="9" fill="url(#a)"/></symbol>`,
      '<use id="r" href="#s"/>'
    )
    expect(content.querySelector('symbol[id="s"]')).not.toBeNull()
    expect(content.querySelector('linearGradient[id="a"]')).not.toBeNull()
  })

  it('restores the symbol that holds the shape a use draws', () => {
    const content = deleteSaveUndo('<symbol id="s"><path id="p" d="M0,0L9,9"/></symbol>', '<use id="r" href="#p"/>')
    expect(content.querySelector('symbol[id="s"] path[id="p"]')).not.toBeNull()
  })

  it.each([['url(#a%20b)', 'a b'], ['url(#a\\:b)', 'a:b']])('restores a def named by %s', (fill, id) => {
    const content = deleteSaveUndo(
      `<linearGradient id="${id}">${STOP}</linearGradient>`, `<rect id="r" width="9" height="9" fill="${fill}"/>`
    )
    expect([...content.querySelectorAll('linearGradient')].map((grad) => grad.id)).toEqual([id])
  })

  it.each([
    ['fill', 'url(#d)', '#ff0000', 'linearGradient'],
    ['stroke', 'u\\72l(#d)', '#ff0000', 'linearGradient'],
    ['filter', 'url(#d)', '', 'filter'],
    ['marker-end', 'url(#d)', '', 'marker'],
    ['href', '#d', '#other', 'symbol']
  ])('restores the def when undoing, or redoing, a change of %s', (attr, reference, other, tag) => {
    svgCanvas.setSvgString(
      `<svg xmlns="${NS.SVG}" width="100" height="100"><defs><${tag} id="d"/><symbol id="other"/></defs>` +
      `<g class="layer"><title>Layer 1</title><use id="r" href="#other"/></g></svg>`
    )
    const shape = svgCanvas.getElement('r')!
    const change = (value: string): void => {
      const old = shape.getAttribute(attr)
      if (attr === 'href') svgCanvas.setHref(shape, value)
      else shape.setAttribute(attr, value)
      svgCanvas.addCommandToHistory(new ChangeElementCommand(shape, { [attr === 'href' ? '#href' : attr]: old }))
    }
    const isThere = (): boolean => svgCanvas.getSvgContent().querySelector(`${tag}[id="d"]`) !== null
    change(reference)
    svgCanvas.getSvgString()
    change(other)
    svgCanvas.getSvgString()
    expect(isThere()).toBe(false)
    svgCanvas.undoMgr.undo()
    expect(isThere(), 'after undo').toBe(true)

    svgCanvas.undoMgr.undo()
    svgCanvas.getSvgString()
    expect(isThere()).toBe(false)
    svgCanvas.undoMgr.redo()
    expect(isThere(), 'after redo').toBe(true)
  })

  it.each(['gone', 'constructor'])('adds nothing for a reference to a missing def named %s', (id) => {
    const content = deleteSaveUndo('', `<rect id="r" width="9" height="9" fill="url(#${id})"/>`)
    expect(content.querySelector('defs')?.textContent ?? '').toBe('')
  })

  it.each(['__proto__', 'constructor'])('restores a def named %s, and the next save keeps it', (id) => {
    const content = deleteSaveUndo(
      `<linearGradient id="${id}">${STOP}</linearGradient>`, `<rect id="r" width="9" height="9" fill="url(#${id})"/>`
    )
    const kept = (): string[] => [...content.querySelectorAll('linearGradient')].map((grad) => grad.id)
    expect(kept()).toEqual([id])
    expect(svgCanvas.getSvgString()).toContain(`<linearGradient id="${id}"`)
    expect(kept()).toEqual([id])
  })

  it.each(['__proto__', 'constructor'])('gives a new id to the second element named %s on opening', (id) => {
    svgCanvas.setSvgString(
      `<svg xmlns="${NS.SVG}" width="100" height="100"><g class="layer"><title>Layer 1</title><rect id="${id}" width="9" height="9"/><rect id="${id}" width="9" height="9"/></g></svg>`
    )
    const ids = [...svgCanvas.getSvgContent().querySelectorAll('rect')].map((rect) => rect.id)
    expect(ids[0]).toBe(id)
    expect(ids[1]).toMatch(/^svg_\d+$/)
  })

  it.each(['__proto__', 'constructor'])('gives the copy of an element named %s a new id, and points what uses it there', (id) => {
    sessionStorage.clear()
    svgCanvas.setSvgString(
      `<svg xmlns="${NS.SVG}" width="100" height="100"><g class="layer"><title>Layer 1</title><g id="r"><linearGradient id="${id}">${STOP}</linearGradient><rect width="9" height="9" fill="url(#${id})"/></g></g></svg>`
    )
    svgCanvas.selectOnly([svgCanvas.getElement('r')!])
    svgCanvas.copySelectedElements()
    svgCanvas.pasteElements('in_place')
    const [grad, rect] = [...svgCanvas.getSelectedElements()[0]!.children]
    expect(grad!.id).toMatch(/^svg_\d+$/)
    expect(rect!.getAttribute('fill')).toBe(`url(#${grad!.id})`)
  })

  it('looks inside each removed def once at most, however many ids are missing', () => {
    const NEEDED = 30
    const make = (tag: string, id: string): Element => Object.assign(document.createElementNS(NS.SVG, tag), { id })
    let searches = 0
    for (let i = 0; i < 10; i++) {
      const def = make('symbol', `def${i}`)
      def.append(make('path', `inner${i}`))
      const { querySelectorAll } = def
      def.querySelectorAll = ((selector: string) => {
        if (selector === '[id]') searches++
        return querySelectorAll.call(def, selector)
      }) as typeof def.querySelectorAll
      svgCanvas.setRemovedElements(def.id, def)
    }
    const group = document.createElementNS(NS.SVG, 'g')
    const use = (id: string): void => {
      const shape = document.createElementNS(NS.SVG, 'use')
      shape.setAttribute('href', `#${id}`)
      group.append(shape)
    }

    use('def0')
    svgCanvas.restoreRefElements(group)
    expect(searches, 'for the id of a def itself').toBe(0)

    for (let i = 0; i < NEEDED; i++) use(`gone${i}`)
    use('inner3')
    use('inner7')
    svgCanvas.restoreRefElements(group)
    expect(searches).toBe(9)
    const restored = [...svgCanvas.getSvgContent().querySelectorAll('symbol')].map((symbol) => symbol.id)
    expect(restored).toEqual(['def0', 'def3', 'def7'])
  })
})
