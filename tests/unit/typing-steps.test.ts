import { beforeEach, describe, expect, it } from 'vitest'
import { type BatchCommand, ChangeElementCommand, InsertElementCommand } from '../../packages/svgcanvas/core/history.js'
import { NS } from '../../packages/svgcanvas/core/namespaces.js'
import { createSvgCanvasFixture } from './helpers/createSvgCanvasFixture'

/** What the letters typed into a text leave in the undo history. */
describe('typing into a text', () => {
  let svgCanvas: ReturnType<typeof createSvgCanvasFixture>

  beforeEach(() => {
    svgCanvas = createSvgCanvasFixture()
  })

  const add = (markup: string): Element => {
    const parsed = new DOMParser().parseFromString(`<svg xmlns="${NS.SVG}">${markup}</svg>`, 'image/svg+xml')
    const element = document.importNode(parsed.documentElement.firstElementChild!, true)
    svgCanvas.getCurrentDrawing().getCurrentLayer()!.append(element)
    return element
  }

  /** Types into the field of the editor, which hands on all of its text after each letter. */
  const type = (...values: string[]) => {
    for (const value of values) { svgCanvas.setTextContent(value) }
  }

  const steps = () => svgCanvas.undoMgr.getUndoStackSize()

  it('is one step for each time', () => {
    const text = add('<text>a</text>')
    svgCanvas.selectOnly([text])
    type('ab', 'abc')
    expect(steps()).toBe(1)
    svgCanvas.undoMgr.endTyping()
    type('abcd', 'abcde')
    expect(steps()).toBe(2)

    svgCanvas.undoMgr.undo()
    expect(text.textContent).toBe('abc')
    svgCanvas.undoMgr.undo()
    expect(text.textContent).toBe('a')
    svgCanvas.undoMgr.redo()
    expect(text.textContent).toBe('abc')
  })

  it('does not become part of a step that undo has brought to the top', () => {
    const text = add('<text>a</text>')
    svgCanvas.selectOnly([text])
    type('ab')
    expect(steps()).toBe(1)
    svgCanvas.undoMgr.endTyping()
    type('abc')
    svgCanvas.undoMgr.undo()
    svgCanvas.selectOnly([text])
    type('abX')
    expect(steps()).toBe(2)
    svgCanvas.undoMgr.undo()
    expect(text.textContent).toBe('ab')
  })

  it('leaves no step when the old text is back', () => {
    const text = add('<text>a</text>')
    svgCanvas.selectOnly([text])
    type('ab', 'a')
    expect(steps()).toBe(0)
    type('ac')
    svgCanvas.undoMgr.undo()
    expect(text.textContent).toBe('a')
  })

  it('gives back the very elements that were in the text', () => {
    const text = add('<text><tspan x="1" y="2" fill="red">one\n</tspan><tspan x="1" y="9">two</tspan></text>')
    const before = text.outerHTML
    const lines = [...text.children]
    svgCanvas.selectOnly([text])
    type('onetwo!', 'onetwo!?')
    expect(text.innerHTML).toBe('onetwo!?')
    for (let round = 0; round < 2; round++) {
      svgCanvas.undoMgr.undo()
      expect(text.outerHTML).toBe(before)
      expect([...text.children]).toEqual(lines)
      svgCanvas.undoMgr.redo()
      expect(text.innerHTML).toBe('onetwo!?')
    }
  })

  it('gives them back when the old letters are typed again', () => {
    const text = add('<text><tspan x="1">one\n</tspan><tspan>two</tspan></text>')
    const before = text.outerHTML
    svgCanvas.selectOnly([text])
    type('onetwo!', 'onetwo')
    expect(text.outerHTML).toBe(before)
    expect(steps()).toBe(0)
  })

  it('writes nothing when the field holds the text without its line breaks', () => {
    const text = add('<text>one\r\n<tspan>two\n</tspan></text>')
    const before = text.outerHTML
    svgCanvas.selectOnly([text])
    type('onetwo')
    expect(text.outerHTML).toBe(before)
    expect(steps()).toBe(0)
  })

  describe('that takes something along', () => {
    /** An extension draws a line anew with each step, as long as the text has letters. */
    const addFollower = (text: Element): Element => {
      const line = add('<line x1="9" x2="80"/>')
      svgCanvas.extensions.test = {
        beforeUndoStep: ({ step }: { step: BatchCommand }) => {
          if (!step.elements().includes(text)) return
          const [x1, y1] = [line.getAttribute('x1'), line.getAttribute('y1')]
          line.setAttribute('x1', String(text.textContent!.length))
          line.setAttribute('y1', '5')
          step.addSubCommand(new ChangeElementCommand(line, { x1, y1 }))
        }
      }
      return line
    }

    it('is one step, from the first old values to the last new ones', () => {
      const text = add('<text>a</text>')
      const line = addFollower(text)
      const other = add('<rect width="5"/>')
      svgCanvas.changeSelectedAttribute('width', '7', [other])
      const before = line.outerHTML
      svgCanvas.selectOnly([text])
      type('ab', 'abc', 'abcd')
      expect(steps()).toBe(2)
      const after = line.outerHTML
      expect(line.getAttribute('x1')).toBe('4')
      for (let round = 0; round < 2; round++) {
        svgCanvas.undoMgr.undo()
        expect([text.textContent, line.outerHTML]).toEqual(['a', before])
        svgCanvas.undoMgr.redo()
        expect([text.textContent, line.outerHTML]).toEqual(['abcd', after])
      }
      svgCanvas.undoMgr.undo()
      svgCanvas.undoMgr.undo()
      expect(other.getAttribute('width')).toBe('5')
    })

    it('puts it back with the old text, and leaves no step', () => {
      const text = add('<text>a</text>')
      const line = addFollower(text)
      const before = line.outerHTML
      svgCanvas.selectOnly([text])
      type('ab', 'abc', 'a')
      expect([steps(), line.outerHTML]).toEqual([0, before])
    })

    describe('for a new text', () => {
      /** The follower of a new text that is in the drawing and has no step yet. */
      const addWaiting = () => {
        const text = add('<text/>')
        const line = addFollower(text)
        svgCanvas.selectOnly([text])
        return { text, line, before: line.outerHTML, record: () => { svgCanvas.addCommandToHistory(new InsertElementCommand(text)) } }
      }

      it.each([
        ['after its step', []],
        ['before its step', ['a']]
      ])('is one step with its letters, when the first comes %s', (_name, early) => {
        const { text, line, before, record } = addWaiting()
        type(...early)
        record()
        type('ab', 'abc')
        expect([steps(), line.getAttribute('x1')]).toEqual([1, '3'])
        const after = line.outerHTML
        for (let round = 0; round < 2; round++) {
          svgCanvas.undoMgr.undo()
          expect([text.isConnected, line.outerHTML]).toEqual([false, before])
          svgCanvas.undoMgr.redo()
          expect([text.isConnected, text.textContent, line.outerHTML]).toEqual([true, 'abc', after])
        }
      })

      it('takes along what only a letter moves', () => {
        const { line, before, record } = addWaiting()
        const { extensions } = svgCanvas
        svgCanvas.extensions = {}
        record()
        svgCanvas.extensions = extensions
        type('a')
        expect([steps(), line.getAttribute('x1')]).toEqual([1, '1'])
        svgCanvas.undoMgr.undo()
        expect(line.outerHTML).toBe(before)
      })

      it.each([['nothing typed', []], ['all of it deleted again', ['a', '']]])('is put back when it is left empty: %s', (_name, letters) => {
        const { text, line, before, record } = addWaiting()
        record()
        expect(line.outerHTML).not.toBe(before)
        type(...letters)
        svgCanvas.deleteSelectedElements()
        expect([text.isConnected, steps(), svgCanvas.undoMgr.getRedoStackSize(), line.outerHTML]).toEqual([false, 0, 0, before])
      })
    })

    it('goes on when only a later letter takes something along', () => {
      const text = add('<text>a</text>')
      svgCanvas.selectOnly([text])
      type('ab')
      const line = addFollower(text)
      const before = line.outerHTML
      type('abc')
      expect([steps(), line.getAttribute('x1')]).toEqual([1, '3'])
      svgCanvas.undoMgr.undo()
      expect([text.textContent, line.outerHTML]).toEqual(['a', before])
    })
  })

  it('writes only to the texts that differ', () => {
    const [same, other] = [add('<text><tspan>one</tspan></text>'), add('<text>two</text>')]
    svgCanvas.selectOnly([same, other])
    type('one')
    expect(same.innerHTML).toContain('<tspan')
    expect(other.textContent).toBe('one')
    svgCanvas.undoMgr.undo()
    expect(other.textContent).toBe('two')
  })

  it('is part of the step of a new text', () => {
    const text = add('<text/>')
    svgCanvas.addCommandToHistory(new InsertElementCommand(text))
    svgCanvas.selectOnly([text])
    type('a', 'ab')
    expect(steps()).toBe(1)
    svgCanvas.undoMgr.undo()
    expect(text.isConnected).toBe(false)
    svgCanvas.undoMgr.redo()
    expect(text.isConnected).toBe(true)
    expect(text.textContent).toBe('ab')
  })

  it('is part of the step of a new text also when its first letter was faster', () => {
    const text = add('<text/>')
    svgCanvas.selectOnly([text])
    type('a')
    svgCanvas.addCommandToHistory(new InsertElementCommand(text))
    type('ab')
    expect(steps()).toBe(1)
    svgCanvas.undoMgr.undo()
    expect(text.isConnected).toBe(false)
  })

  it.each([
    ['<text>a</text>', 'a text'],
    ['<a><text>a</text></a>', 'the only text of a link']
  ])('that empties a text is one step with its removal: %s', (markup) => {
    const added = add(markup)
    const layer = added.parentElement!
    const before = layer.innerHTML
    svgCanvas.selectOnly([added.tagName === 'a' ? added.firstElementChild! : added])
    type('')
    svgCanvas.deleteSelectedElements()
    expect(added.isConnected).toBe(false)
    expect(steps()).toBe(1)
    svgCanvas.undoMgr.undo()
    expect(layer.innerHTML).toBe(before)
    svgCanvas.undoMgr.redo()
    expect(added.isConnected).toBe(false)
  })

  describe('into a new text that is left empty', () => {
    const addNew = (parent = svgCanvas.getCurrentDrawing().getCurrentLayer()!): Element => {
      const text = document.createElementNS(NS.SVG, 'text')
      parent.append(text)
      svgCanvas.addCommandToHistory(new InsertElementCommand(text))
      svgCanvas.selectOnly([text])
      return text
    }
    const redoSteps = () => svgCanvas.undoMgr.getRedoStackSize()

    it.each([['nothing typed', []], ['all of it deleted again', ['a', 'ab', 'a', '']]])('leaves no step: %s', (_name, letters) => {
      const other = add('<text>a</text>')
      svgCanvas.selectOnly([other])
      type('b')
      svgCanvas.undoMgr.endTyping()
      const text = addNew()
      type(...letters)
      svgCanvas.deleteSelectedElements()
      expect([text.isConnected, steps(), redoSteps()]).toEqual([false, 1, 0])
      svgCanvas.undoMgr.undo()
      expect([text.isConnected, other.textContent]).toEqual([false, 'a'])
      svgCanvas.undoMgr.redo()
      expect([text.isConnected, other.textContent]).toEqual([false, 'b'])
    })

    it('leaves no step beside another text in a link', () => {
      const link = add('<a><text>a</text></a>')
      const text = addNew(link as SVGGElement)
      svgCanvas.deleteSelectedElements()
      expect([text.isConnected, link.children.length, steps()]).toEqual([false, 1, 0])
    })

    it('leaves one step when its link goes with it, and undo brings the link back without a text', () => {
      const link = add('<a/>')
      const text = addNew(link as SVGGElement)
      svgCanvas.deleteSelectedElements()
      expect([link.isConnected, steps()]).toEqual([false, 1])
      svgCanvas.undoMgr.undo()
      expect([link.isConnected, text.isConnected]).toEqual([true, false])
      svgCanvas.undoMgr.redo()
      expect(link.isConnected).toBe(false)
    })

    it('keeps both steps when it has letters', () => {
      addNew()
      type('a')
      svgCanvas.deleteSelectedElements()
      expect(steps()).toBe(2)
    })
  })

  it('leaves no step and no error when the history holds none', () => {
    svgCanvas.undoMgr.maxHistory = 0
    const text = add('<text>a</text>')
    svgCanvas.selectOnly([text])
    type('ab', 'a', 'ab', '')
    svgCanvas.deleteSelectedElements()
    const other = add('<text/>')
    svgCanvas.addCommandToHistory(new InsertElementCommand(other))
    svgCanvas.selectOnly([other])
    type('a', '')
    svgCanvas.deleteSelectedElements()
    expect([steps(), svgCanvas.undoMgr.getRedoStackSize()]).toEqual([0, 0])
    svgCanvas.undoMgr.undo()
    svgCanvas.undoMgr.redo()
    expect([text.isConnected, other.isConnected]).toEqual([false, false])
  })

  it('stays a step of its own when the text is deleted with its letters', () => {
    const text = add('<text>a</text>')
    svgCanvas.selectOnly([text])
    type('ab')
    svgCanvas.deleteSelectedElements()
    expect(steps()).toBe(2)
  })
})

it('a change of #href can be undone', () => {
  const svgCanvas = createSvgCanvasFixture()
  const image = document.createElementNS(NS.SVG, 'image')
  image.setAttribute('href', 'old.png')
  svgCanvas.getCurrentDrawing().getCurrentLayer()!.append(image)
  svgCanvas.changeSelectedAttribute('#href', 'new.png', [image])
  expect(svgCanvas.getHref(image)).toBe('new.png')
  expect(svgCanvas.undoMgr.getUndoStackSize()).toBe(1)
  svgCanvas.undoMgr.undo()
  expect(svgCanvas.getHref(image)).toBe('old.png')
})
