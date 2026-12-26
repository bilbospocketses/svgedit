import { NS } from '../../packages/svgcanvas/core/namespaces.js'
import * as utilities from '../../packages/svgcanvas/core/utilities.js'
import * as history from '../../packages/svgcanvas/core/history.js'

describe('history', function () {
  // TODO(codedread): Write tests for handling history events.

  utilities.mock({
    getHref () { return '#foo' },
    setHref () { /* empty fn */ },
    getRotationAngle () { return 0 }
  })

  // const svg = document.createElementNS(NS.SVG, 'svg');
  let undoMgr: history.UndoManager | null = null
  let divparent: HTMLDivElement
  let div1: HTMLDivElement
  let div2: HTMLDivElement
  let div3: HTMLDivElement
  let div4: HTMLDivElement
  let div5: HTMLDivElement
  let div: HTMLDivElement

  class MockCommand extends history.Command {
    constructor (optText?: string) {
      super()
      this.text = optText as string
    }

    apply (handler: history.HistoryEventHandler | null) {
      super.apply(handler, () => { /* empty fn */ })
    }

    unapply (handler: history.HistoryEventHandler | null) {
      super.unapply(handler, () => { /* empty fn */ })
    }

    elements () { return [] }
  }

  /*
  class MockHistoryEventHandler {
    handleHistoryEvent (eventType, command) {}
  }
  */

  /**
   * Set up tests (with undo manager).
   * @returns {void}
   */
  beforeEach(function () {
    undoMgr = new history.UndoManager(null)

    document.body.textContent = ''
    divparent = document.createElement('div')
    divparent.id = 'divparent'
    divparent.style.visibility = 'hidden'

    div1 = document.createElement('div'); div1.id = 'div1'
    div2 = document.createElement('div'); div2.id = 'div2'
    div3 = document.createElement('div'); div3.id = 'div3'
    div4 = document.createElement('div'); div4.id = 'div4'
    div5 = document.createElement('div'); div5.id = 'div5'
    div = document.createElement('div'); div.id = 'div'

    divparent.append(div1, div2, div3)

    div4.style.visibility = 'hidden'
    div4.append(div5)

    document.body.append(divparent, div)
  })
  /**
   * Tear down tests, destroying undo manager.
   * @returns {void}
   */
  afterEach(() => {
    undoMgr = null
  })

  it('Test svgedit.history package', function () {
    assert.ok(history)
    assert.ok(history.MoveElementCommand)
    assert.ok(history.InsertElementCommand)
    assert.ok(history.ChangeElementCommand)
    assert.ok(history.RemoveElementCommand)
    assert.ok(history.BatchCommand)
    assert.ok(history.UndoManager)
    assert.equal(typeof history.MoveElementCommand, typeof function () { /* empty fn */ })
    assert.equal(typeof history.InsertElementCommand, typeof function () { /* empty fn */ })
    assert.equal(typeof history.ChangeElementCommand, typeof function () { /* empty fn */ })
    assert.equal(typeof history.RemoveElementCommand, typeof function () { /* empty fn */ })
    assert.equal(typeof history.BatchCommand, typeof function () { /* empty fn */ })
    assert.equal(typeof history.UndoManager, typeof function () { /* empty fn */ })
  })

  it('Test UndoManager methods', function () {
    assert.ok(undoMgr)
    assert.ok(undoMgr!.addCommandToHistory)
    assert.ok(undoMgr!.getUndoStackSize)
    assert.ok(undoMgr!.getRedoStackSize)
    assert.ok(undoMgr!.resetUndoStack)
    assert.ok(undoMgr!.getNextUndoCommandText)
    assert.ok(undoMgr!.getNextRedoCommandText)

    assert.equal(typeof undoMgr, typeof {})
    assert.equal(typeof undoMgr!.addCommandToHistory, typeof function () { /* empty fn */ })
    assert.equal(typeof undoMgr!.getUndoStackSize, typeof function () { /* empty fn */ })
    assert.equal(typeof undoMgr!.getRedoStackSize, typeof function () { /* empty fn */ })
    assert.equal(typeof undoMgr!.resetUndoStack, typeof function () { /* empty fn */ })
    assert.equal(typeof undoMgr!.getNextUndoCommandText, typeof function () { /* empty fn */ })
    assert.equal(typeof undoMgr!.getNextRedoCommandText, typeof function () { /* empty fn */ })
  })

  it('Test UndoManager.addCommandToHistory() function', function () {
    assert.equal(undoMgr!.getUndoStackSize(), 0)
    undoMgr!.addCommandToHistory(new MockCommand())
    assert.equal(undoMgr!.getUndoStackSize(), 1)
    undoMgr!.addCommandToHistory(new MockCommand())
    assert.equal(undoMgr!.getUndoStackSize(), 2)
  })

  it('Test UndoManager.getUndoStackSize() and getRedoStackSize() functions', function () {
    undoMgr!.addCommandToHistory(new MockCommand())
    undoMgr!.addCommandToHistory(new MockCommand())
    undoMgr!.addCommandToHistory(new MockCommand())

    assert.equal(undoMgr!.getUndoStackSize(), 3)
    assert.equal(undoMgr!.getRedoStackSize(), 0)

    undoMgr!.undo()
    assert.equal(undoMgr!.getUndoStackSize(), 2)
    assert.equal(undoMgr!.getRedoStackSize(), 1)

    undoMgr!.undo()
    assert.equal(undoMgr!.getUndoStackSize(), 1)
    assert.equal(undoMgr!.getRedoStackSize(), 2)

    undoMgr!.undo()
    assert.equal(undoMgr!.getUndoStackSize(), 0)
    assert.equal(undoMgr!.getRedoStackSize(), 3)

    undoMgr!.undo()
    assert.equal(undoMgr!.getUndoStackSize(), 0)
    assert.equal(undoMgr!.getRedoStackSize(), 3)

    undoMgr!.redo()
    assert.equal(undoMgr!.getUndoStackSize(), 1)
    assert.equal(undoMgr!.getRedoStackSize(), 2)

    undoMgr!.redo()
    assert.equal(undoMgr!.getUndoStackSize(), 2)
    assert.equal(undoMgr!.getRedoStackSize(), 1)

    undoMgr!.redo()
    assert.equal(undoMgr!.getUndoStackSize(), 3)
    assert.equal(undoMgr!.getRedoStackSize(), 0)

    undoMgr!.redo()
    assert.equal(undoMgr!.getUndoStackSize(), 3)
    assert.equal(undoMgr!.getRedoStackSize(), 0)
  })

  it('Test UndoManager.resetUndoStackSize() function', function () {
    undoMgr!.addCommandToHistory(new MockCommand())
    undoMgr!.addCommandToHistory(new MockCommand())
    undoMgr!.addCommandToHistory(new MockCommand())
    undoMgr!.undo()

    assert.equal(undoMgr!.getUndoStackSize(), 2)
    assert.equal(undoMgr!.getRedoStackSize(), 1)

    undoMgr!.resetUndoStack()

    assert.equal(undoMgr!.getUndoStackSize(), 0)
    assert.equal(undoMgr!.getRedoStackSize(), 0)
  })

  it('Test UndoManager.getNextUndoCommandText() function', function () {
    assert.equal(undoMgr!.getNextUndoCommandText(), '')

    undoMgr!.addCommandToHistory(new MockCommand('First'))
    undoMgr!.addCommandToHistory(new MockCommand('Second'))
    undoMgr!.addCommandToHistory(new MockCommand('Third'))

    assert.equal(undoMgr!.getNextUndoCommandText(), 'Third')

    undoMgr!.undo()
    assert.equal(undoMgr!.getNextUndoCommandText(), 'Second')

    undoMgr!.undo()
    assert.equal(undoMgr!.getNextUndoCommandText(), 'First')

    undoMgr!.undo()
    assert.equal(undoMgr!.getNextUndoCommandText(), '')

    undoMgr!.redo()
    assert.equal(undoMgr!.getNextUndoCommandText(), 'First')

    undoMgr!.redo()
    assert.equal(undoMgr!.getNextUndoCommandText(), 'Second')

    undoMgr!.redo()
    assert.equal(undoMgr!.getNextUndoCommandText(), 'Third')

    undoMgr!.redo()
    assert.equal(undoMgr!.getNextUndoCommandText(), 'Third')
  })

  it('Test UndoManager.getNextRedoCommandText() function', function () {
    assert.equal(undoMgr!.getNextRedoCommandText(), '')

    undoMgr!.addCommandToHistory(new MockCommand('First'))
    undoMgr!.addCommandToHistory(new MockCommand('Second'))
    undoMgr!.addCommandToHistory(new MockCommand('Third'))

    assert.equal(undoMgr!.getNextRedoCommandText(), '')

    undoMgr!.undo()
    assert.equal(undoMgr!.getNextRedoCommandText(), 'Third')

    undoMgr!.undo()
    assert.equal(undoMgr!.getNextRedoCommandText(), 'Second')

    undoMgr!.undo()
    assert.equal(undoMgr!.getNextRedoCommandText(), 'First')

    undoMgr!.redo()
    assert.equal(undoMgr!.getNextRedoCommandText(), 'Second')

    undoMgr!.redo()
    assert.equal(undoMgr!.getNextRedoCommandText(), 'Third')

    undoMgr!.redo()
    assert.equal(undoMgr!.getNextRedoCommandText(), '')
  })

  it('Test UndoManager.undo() and redo() functions', function () {
    let lastCalled = null
    const cmd1 = new MockCommand()
    const cmd2 = new MockCommand()
    const cmd3 = new MockCommand()
    cmd1.apply = function () { lastCalled = 'cmd1.apply' }
    cmd2.apply = function () { lastCalled = 'cmd2.apply' }
    cmd3.apply = function () { lastCalled = 'cmd3.apply' }
    cmd1.unapply = function () { lastCalled = 'cmd1.unapply' }
    cmd2.unapply = function () { lastCalled = 'cmd2.unapply' }
    cmd3.unapply = function () { lastCalled = 'cmd3.unapply' }

    undoMgr!.addCommandToHistory(cmd1)
    undoMgr!.addCommandToHistory(cmd2)
    undoMgr!.addCommandToHistory(cmd3)

    assert.ok(!lastCalled)

    undoMgr!.undo()
    assert.equal(lastCalled, 'cmd3.unapply')

    undoMgr!.redo()
    assert.equal(lastCalled, 'cmd3.apply')

    undoMgr!.undo()
    undoMgr!.undo()
    assert.equal(lastCalled, 'cmd2.unapply')

    undoMgr!.undo()
    assert.equal(lastCalled, 'cmd1.unapply')
    lastCalled = null

    undoMgr!.undo()
    assert.ok(!lastCalled)

    undoMgr!.redo()
    assert.equal(lastCalled, 'cmd1.apply')

    undoMgr!.redo()
    assert.equal(lastCalled, 'cmd2.apply')

    undoMgr!.redo()
    assert.equal(lastCalled, 'cmd3.apply')
    lastCalled = null

    undoMgr!.redo()
    assert.ok(!lastCalled)
  })

  it('Test MoveElementCommand', function () {
    let move = new history.MoveElementCommand(div3, div1, divparent)
    assert.ok(move.unapply)
    assert.ok(move.apply)
    assert.equal(typeof move.unapply, typeof function () { /* empty fn */ })
    assert.equal(typeof move.apply, typeof function () { /* empty fn */ })

    move.unapply(null)
    assert.equal(divparent.firstElementChild, div3)
    assert.equal(divparent.firstElementChild!.nextElementSibling, div1)
    assert.equal(divparent.lastElementChild, div2)

    move.apply(null)
    assert.equal(divparent.firstElementChild, div1)
    assert.equal(divparent.firstElementChild!.nextElementSibling, div2)
    assert.equal(divparent.lastElementChild, div3)

    move = new history.MoveElementCommand(div1, null, divparent)

    move.unapply(null)
    assert.equal(divparent.firstElementChild, div2)
    assert.equal(divparent.firstElementChild!.nextElementSibling, div3)
    assert.equal(divparent.lastElementChild, div1)

    move.apply(null)
    assert.equal(divparent.firstElementChild, div1)
    assert.equal(divparent.firstElementChild!.nextElementSibling, div2)
    assert.equal(divparent.lastElementChild, div3)

    move = new history.MoveElementCommand(div2, div5, div4)

    move.unapply(null)
    assert.equal(divparent.firstElementChild, div1)
    assert.equal(divparent.firstElementChild!.nextElementSibling, div3)
    assert.equal(divparent.lastElementChild, div3)
    assert.equal(div4.firstElementChild, div2)
    assert.equal(div4.firstElementChild!.nextElementSibling, div5)

    move.apply(null)
    assert.equal(divparent.firstElementChild, div1)
    assert.equal(divparent.firstElementChild!.nextElementSibling, div2)
    assert.equal(divparent.lastElementChild, div3)
    assert.equal(div4.firstElementChild, div5)
    assert.equal(div4.lastElementChild, div5)
  })

  it('Test InsertElementCommand', function () {
    let insert = new history.InsertElementCommand(div3)
    assert.ok(insert.unapply)
    assert.ok(insert.apply)
    assert.equal(typeof insert.unapply, typeof function () { /* empty fn */ })
    assert.equal(typeof insert.apply, typeof function () { /* empty fn */ })

    insert.unapply(null)
    assert.equal(divparent.childElementCount, 2)
    assert.equal(divparent.firstElementChild, div1)
    assert.equal(div1.nextElementSibling, div2)
    assert.equal(divparent.lastElementChild, div2)

    insert.apply(null)
    assert.equal(divparent.childElementCount, 3)
    assert.equal(divparent.firstElementChild, div1)
    assert.equal(div1.nextElementSibling, div2)
    assert.equal(div2.nextElementSibling, div3)

    insert = new history.InsertElementCommand(div2)

    insert.unapply(null)
    assert.equal(divparent.childElementCount, 2)
    assert.equal(divparent.firstElementChild, div1)
    assert.equal(div1.nextElementSibling, div3)
    assert.equal(divparent.lastElementChild, div3)

    insert.apply(null)
    assert.equal(divparent.childElementCount, 3)
    assert.equal(divparent.firstElementChild, div1)
    assert.equal(div1.nextElementSibling, div2)
    assert.equal(div2.nextElementSibling, div3)
  })

  it('Test RemoveElementCommand', function () {
    const div6 = document.createElement('div')
    div6.id = 'div6'

    let remove = new history.RemoveElementCommand(div6, null, divparent)
    assert.ok(remove.unapply)
    assert.ok(remove.apply)
    assert.equal(typeof remove.unapply, typeof function () { /* empty fn */ })
    assert.equal(typeof remove.apply, typeof function () { /* empty fn */ })

    remove.unapply(null)
    assert.equal(divparent.childElementCount, 4)
    assert.equal(divparent.firstElementChild, div1)
    assert.equal(div1.nextElementSibling, div2)
    assert.equal(div2.nextElementSibling, div3)
    assert.equal(div3.nextElementSibling, div6)

    remove.apply(null)
    assert.equal(divparent.childElementCount, 3)
    assert.equal(divparent.firstElementChild, div1)
    assert.equal(div1.nextElementSibling, div2)
    assert.equal(div2.nextElementSibling, div3)

    remove = new history.RemoveElementCommand(div6, div2, divparent)

    remove.unapply(null)
    assert.equal(divparent.childElementCount, 4)
    assert.equal(divparent.firstElementChild, div1)
    assert.equal(div1.nextElementSibling, div6)
    assert.equal(div6.nextElementSibling, div2)
    assert.equal(div2.nextElementSibling, div3)

    remove.apply(null)
    assert.equal(divparent.childElementCount, 3)
    assert.equal(divparent.firstElementChild, div1)
    assert.equal(div1.nextElementSibling, div2)
    assert.equal(div2.nextElementSibling, div3)
  })

  it('Test ChangeElementCommand', function () {
    div1.setAttribute('title', 'new title')
    let change = new history.ChangeElementCommand(div1,
      { title: 'old title', class: 'foo' })
    assert.ok(change.unapply)
    assert.ok(change.apply)
    assert.equal(typeof change.unapply, typeof function () { /* empty fn */ })
    assert.equal(typeof change.apply, typeof function () { /* empty fn */ })

    change.unapply(null)
    assert.equal(div1.getAttribute('title'), 'old title')
    assert.equal(div1.getAttribute('class'), 'foo')

    change.apply(null)
    assert.equal(div1.getAttribute('title'), 'new title')
    assert.ok(!div1.getAttribute('class'))

    div1.textContent = 'inner text'
    change = new history.ChangeElementCommand(div1,
      { '#text': null })

    change.unapply(null)
    assert.ok(!div1.textContent)

    change.apply(null)
    assert.equal(div1.textContent, 'inner text')

    div1.textContent = ''
    change = new history.ChangeElementCommand(div1,
      { '#text': 'old text' })

    change.unapply(null)
    assert.equal(div1.textContent, 'old text')

    change.apply(null)
    assert.ok(!div1.textContent)

    // TODO(codedread): Refactor this #href stuff in history.js and svgcanvas.js
    const rect = document.createElementNS(NS.SVG, 'rect')
    let justCalled = null
    let gethrefvalue: string | null = null
    let sethrefvalue: string | null = null
    utilities.mock({
      getHref (elem) {
        assert.equal(elem, rect)
        justCalled = 'getHref'
        return gethrefvalue
      },
      setHref (elem, val) {
        assert.equal(elem, rect)
        assert.equal(val, sethrefvalue)
        justCalled = 'setHref'
      },
      getRotationAngle () { return 0 }
    })

    gethrefvalue = '#newhref'
    change = new history.ChangeElementCommand(rect,
      { '#href': '#oldhref' })
    assert.equal(justCalled, 'getHref')

    justCalled = null
    sethrefvalue = '#oldhref'
    change.unapply(null)
    assert.equal(justCalled, 'setHref')

    justCalled = null
    sethrefvalue = '#newhref'
    change.apply(null)
    assert.equal(justCalled, 'setHref')

    // Ensure numeric zero values are not treated like "remove attribute".
    const rectZero = document.createElementNS(NS.SVG, 'rect')
    rectZero.setAttribute('x', '5')
    change = new history.ChangeElementCommand(rectZero, { x: 0 } as unknown as history.CommandAttributes)
    change.unapply(null)
    assert.equal(rectZero.getAttribute('x'), '0')
    change.apply(null)
    assert.equal(rectZero.getAttribute('x'), '5')

    // Ensure "#href" can be removed when the previous value was null.
    const rectHref = document.createElementNS(NS.SVG, 'rect')
    rectHref.setAttribute('href', '#newhref')
    let calls: string[] = []
    utilities.mock({
      getHref (elem) {
        assert.equal(elem, rectHref)
        calls.push('getHref')
        return rectHref.getAttribute('href')
      },
      setHref (elem, val) {
        assert.equal(elem, rectHref)
        calls.push('setHref')
        rectHref.setAttribute('href', val)
      },
      getRotationAngle () { return 0 }
    })

    calls = []
    change = new history.ChangeElementCommand(rectHref, { '#href': null })
    assert.deepEqual(calls, ['getHref'])

    calls = []
    change.unapply(null)
    assert.equal(rectHref.hasAttribute('href'), false)
    assert.deepEqual(calls, [])

    calls = []
    change.apply(null)
    assert.equal(rectHref.getAttribute('href'), '#newhref')
    assert.deepEqual(calls, ['setHref'])

    const line = document.createElementNS(NS.SVG, 'line')
    line.setAttribute('class', 'newClass')
    change = new history.ChangeElementCommand(line, { class: 'oldClass' })

    assert.ok(change.unapply)
    assert.ok(change.apply)
    assert.equal(typeof change.unapply, typeof function () { /* empty fn */ })
    assert.equal(typeof change.apply, typeof function () { /* empty fn */ })

    change.unapply(null)
    assert.equal(line.getAttribute('class'), 'oldClass')

    change.apply(null)
    assert.equal(line.getAttribute('class'), 'newClass')
  })

  it('Test BatchCommand', function () {
    let concatResult = ''
    MockCommand.prototype.apply = function () { concatResult += this.text }

    const batch = new history.BatchCommand()
    assert.ok(batch.unapply)
    assert.ok(batch.apply)
    assert.ok(batch.addSubCommand)
    assert.ok(batch.isEmpty)
    assert.equal(typeof batch.unapply, 'function')
    assert.equal(typeof batch.apply, 'function')
    assert.equal(typeof batch.addSubCommand, 'function')
    assert.equal(typeof batch.isEmpty, 'function')

    assert.ok(batch.isEmpty())

    batch.addSubCommand(new MockCommand('a'))
    assert.ok(!batch.isEmpty())
    batch.addSubCommand(new MockCommand('b'))
    batch.addSubCommand(new MockCommand('c'))

    assert.ok(!concatResult)
    batch.apply(null)
    assert.equal(concatResult, 'abc')

    MockCommand.prototype.apply = function () { /* empty fn */ }
    MockCommand.prototype.unapply = function () { concatResult += this.text }
    concatResult = ''
    assert.ok(!concatResult)
    batch.unapply(null)
    assert.equal(concatResult, 'cba')

    MockCommand.prototype.unapply = function () { /* empty fn */ }
  })

  it('Test BatchCommand with elements() method', function () {
    const batch = new history.BatchCommand('test batch with elements')

    // Create some mock commands that reference elements
    class MockElementCommand {
      declare elem: Element
      constructor (elem: Element) { this.elem = elem }
      elements () { return [this.elem] }
      apply () { /* empty fn */ }
      unapply () { /* empty fn */ }
      getText () { return 'mock' }
    }

    const elem1 = document.createElementNS(NS.SVG, 'rect')
    const cmd1 = new MockElementCommand(elem1)
    batch.addSubCommand(cmd1 as unknown as history.Command)

    const elems = batch.elements()
    assert.ok(Array.isArray(elems))
    assert.equal(elems.length, 1)
    assert.equal(elems[0], elem1)
  })

  it('Test BatchCommand getText()', function () {
    const batch = new history.BatchCommand('my test batch')
    assert.equal(batch.getText(), 'my test batch')
  })

  it('compresses consecutive #text changes to the same element', function () {
    const svg = document.createElementNS(NS.SVG, 'svg')
    document.body.append(svg)
    const textEl = document.createElementNS(NS.SVG, 'text')
    svg.append(textEl)

    textEl.textContent = 'a'
    const cmd1 = new history.BatchCommand('Change #text')
    cmd1.addSubCommand(new history.ChangeElementCommand(textEl, { '#text': '' }))
    undoMgr!.addCommandToHistory(cmd1)

    textEl.textContent = 'ab'
    const cmd2 = new history.BatchCommand('Change #text')
    cmd2.addSubCommand(new history.ChangeElementCommand(textEl, { '#text': 'a' }))
    undoMgr!.addCommandToHistory(cmd2)

    textEl.textContent = 'abc'
    const cmd3 = new history.BatchCommand('Change #text')
    cmd3.addSubCommand(new history.ChangeElementCommand(textEl, { '#text': 'ab' }))
    undoMgr!.addCommandToHistory(cmd3)

    assert.equal(undoMgr!.getUndoStackSize(), 1)

    undoMgr!.undo()
    assert.equal(textEl.textContent, '')
    assert.equal(undoMgr!.getUndoStackSize(), 0)

    undoMgr!.redo()
    assert.equal(textEl.textContent, 'abc')

    svg.remove()
  })

  it('does not compress #text changes to different elements', function () {
    const svg = document.createElementNS(NS.SVG, 'svg')
    document.body.append(svg)
    const textEl1 = document.createElementNS(NS.SVG, 'text')
    const textEl2 = document.createElementNS(NS.SVG, 'text')
    svg.append(textEl1, textEl2)

    textEl1.textContent = 'a'
    const cmd1 = new history.BatchCommand('Change #text')
    cmd1.addSubCommand(new history.ChangeElementCommand(textEl1, { '#text': '' }))
    undoMgr!.addCommandToHistory(cmd1)

    textEl2.textContent = 'x'
    const cmd2 = new history.BatchCommand('Change #text')
    cmd2.addSubCommand(new history.ChangeElementCommand(textEl2, { '#text': '' }))
    undoMgr!.addCommandToHistory(cmd2)

    assert.equal(undoMgr!.getUndoStackSize(), 2)

    // The two commands target different elements, so undo unwinds each
    // independently rather than as one compressed change.
    undoMgr!.undo()
    assert.equal(textEl2.textContent, '')
    assert.equal(textEl1.textContent, 'a')
    undoMgr!.undo()
    assert.equal(textEl1.textContent, '')

    svg.remove()
  })

  it('breaks compression chain when non-text command intervenes', function () {
    const svg = document.createElementNS(NS.SVG, 'svg')
    document.body.append(svg)
    const textEl = document.createElementNS(NS.SVG, 'text')
    svg.append(textEl)

    textEl.textContent = 'a'
    const cmd1 = new history.BatchCommand('Change #text')
    cmd1.addSubCommand(new history.ChangeElementCommand(textEl, { '#text': '' }))
    undoMgr!.addCommandToHistory(cmd1)

    undoMgr!.addCommandToHistory(new MockCommand('move'))

    textEl.textContent = 'ab'
    const cmd3 = new history.BatchCommand('Change #text')
    cmd3.addSubCommand(new history.ChangeElementCommand(textEl, { '#text': 'a' }))
    undoMgr!.addCommandToHistory(cmd3)

    assert.equal(undoMgr!.getUndoStackSize(), 3)

    svg.remove()
  })

  it('enforces maxHistory stack size limit', function () {
    const mgr = new history.UndoManager(null, 5)

    for (let i = 0; i < 10; i++) {
      mgr.addCommandToHistory(new MockCommand(`cmd${i}`))
    }

    assert.equal(mgr.getUndoStackSize(), 5)
    assert.equal(mgr.getNextUndoCommandText(), 'cmd9')

    // Stack holds cmd5..cmd9. Undo all 5 to reach empty.
    mgr.undo()
    assert.equal(mgr.getNextUndoCommandText(), 'cmd8')
    mgr.undo()
    mgr.undo()
    mgr.undo()
    mgr.undo()
    assert.equal(mgr.getNextUndoCommandText(), '')
    assert.equal(mgr.getUndoStackSize(), 0)
    assert.equal(mgr.getRedoStackSize(), 5)
  })

  it('adjusts undo pointer correctly after stack trim', function () {
    const mgr = new history.UndoManager(null, 3)

    mgr.addCommandToHistory(new MockCommand('a'))
    mgr.addCommandToHistory(new MockCommand('b'))
    mgr.addCommandToHistory(new MockCommand('c'))
    assert.equal(mgr.getUndoStackSize(), 3)

    // Undo once, then push d — trims redo, stack is [a,b,d], at cap
    mgr.undo()
    mgr.addCommandToHistory(new MockCommand('d'))
    assert.equal(mgr.getUndoStackSize(), 3)
    assert.equal(mgr.getRedoStackSize(), 0)
    assert.equal(mgr.getNextUndoCommandText(), 'd')

    // Push e — exceeds cap, trims oldest → stack is [b,d,e]
    mgr.addCommandToHistory(new MockCommand('e'))
    assert.equal(mgr.getUndoStackSize(), 3)
    assert.equal(mgr.getNextUndoCommandText(), 'e')

    mgr.undo()
    mgr.undo()
    assert.equal(mgr.getNextUndoCommandText(), 'b')
  })

  it('defaults to 100 when no maxHistory is provided', function () {
    const mgr = new history.UndoManager(null)

    for (let i = 0; i < 110; i++) {
      mgr.addCommandToHistory(new MockCommand(`cmd${i}`))
    }

    assert.equal(mgr.getUndoStackSize(), 100)
    assert.equal(mgr.getNextUndoCommandText(), 'cmd109')
  })

  it('a change counts as open from its beginning to its end, and an end without a beginning leaves the next one alone', function () {
    div1.setAttribute('title', 'old')
    const before = undoMgr!.undoChangeStackPointer
    expect(undoMgr!.finishUndoableChange().isEmpty()).toBe(true)
    expect(undoMgr!.undoChangeStackPointer).toBe(before)
    expect(undoMgr!.isChangeOpen()).toBe(false)
    undoMgr!.beginUndoableChange('title', [div1])
    expect(undoMgr!.isChangeOpen()).toBe(true)
    div1.setAttribute('title', 'new')
    expect(undoMgr!.finishUndoableChange().elements()).toEqual([div1])
    expect(undoMgr!.isChangeOpen()).toBe(false)
  })

  it('redo looks again when what was still open has become a step, and the pointer stays at the last one', function () {
    const mgr: history.UndoManager = new history.UndoManager({
      handleHistoryEvent () { /* empty fn */ },
      beforeHistoryMove () { if (isOpen) { isOpen = false; mgr.addCommandToHistory(typed) } }
    })
    let isOpen = false
    const [first, second, typed] = [new MockCommand('first'), new MockCommand('second'), new MockCommand('typed')]
    mgr.addCommandToHistory(first)
    mgr.addCommandToHistory(second)
    mgr.undo()
    isOpen = true
    mgr.redo()
    expect(mgr.undoStack).toEqual([first, typed])
    expect(mgr.undoStackPointer).toBe(2)
    expect(mgr.getRedoStackSize()).toBe(0)
    mgr.undo()
    expect(mgr.getNextRedoCommandText()).toBe('typed')

    // With nothing open it goes on as ever.
    mgr.redo()
    expect(mgr.undoStackPointer).toBe(2)
  })
})
