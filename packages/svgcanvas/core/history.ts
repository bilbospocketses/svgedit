 
/**
 * For command history tracking and undo functionality.
 * @module history
 * @license MIT
 */

import { NS } from './namespaces.js'
import { getHref, setHref, getBBox, toOneLine } from './utilities.js'
import { getRotationCenter, getTransformList, transformListToTransform, transformPoint } from './math.js'

/** SVG attributes that affect an element's bounding box; only these move the center of a rotation on change. */
export const BBOX_AFFECTING_ATTRS: Set<string> = new Set([
  'x', 'y', 'x1', 'y1', 'x2', 'y2',
  'cx', 'cy', 'r', 'rx', 'ry',
  'width', 'height', 'd', 'points'
])

/**
* Takes the rotation of an element along with a change of its attributes. Call it before the change, and
* the function that it returns after it: that one moves the center of the rotation by as much as the
* middle of the element has moved, wherever the center is.
* @param elem - SVG element
* @param changedAttrs - names of the attributes that are about to change
*/
export function followMiddle (elem: Element, changedAttrs: string[]): () => void {
  const tlist = changedAttrs.some(attr => BBOX_AFFECTING_ATTRS.has(attr)) ? getTransformList(elem) : undefined
  let index = (tlist?.numberOfItems ?? 0) - 1
  while (tlist && index >= 0 && tlist.getItem(index).type !== 4) { index-- } // SVG_TRANSFORM_ROTATE
  /** The middle of the element as the rotation finds it, behind the transforms that come first. */
  const getMiddle = () => {
    const box = tlist && index >= 0 ? getBBox(elem) : null
    if (!tlist || !box) return null
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2]
    return index === tlist.numberOfItems - 1
      ? { x, y }
      : transformPoint(x, y, transformListToTransform(tlist, index + 1).matrix)
  }
  const before = getMiddle()
  return () => {
    const after = before && getMiddle()
    const svgElem = (elem as SVGElement).ownerSVGElement
    if (!tlist || !before || !after || !svgElem || (after.x === before.x && after.y === before.y)) return
    const { angle } = tlist.getItem(index)
    const center = getRotationCenter(tlist.getItem(index))
    const rotation = svgElem.createSVGTransform()
    rotation.setRotate(angle, center.x + after.x - before.x, center.y + after.y - before.y)
    tlist.removeItem(index)
    if (index < tlist.numberOfItems) {
      tlist.insertItemBefore(rotation, index)
    } else {
      tlist.appendItem(rotation)
    }
  }
}

/** Event type string constants fired before/after apply and unapply operations on history commands. */
export const HistoryEventTypes: {
  BEFORE_APPLY: string
  AFTER_APPLY: string
  BEFORE_UNAPPLY: string
  AFTER_UNAPPLY: string
} = {
  BEFORE_APPLY: 'before_apply',
  AFTER_APPLY: 'after_apply',
  BEFORE_UNAPPLY: 'before_unapply',
  AFTER_UNAPPLY: 'after_unapply'
}

/** Interface for history event handlers. */
export interface HistoryEventHandler {
  handleHistoryEvent(eventType: string, cmd: Command): void
  /**
   * Called with each new undo step before it is stored, so that it can still grow: what is added to `step` is
   * undone with it. That is `cmd` itself when it is a batch, and else a batch around it.
   */
  beforeUndoStep?(cmd: Command, step: BatchCommand): void
  /** Called when an edit ends as it began, and so without a step. */
  noUndoStep?(): void
  /** Hands over what was done before a new step, by opening a group, and has to be undone with it. */
  takeOpening?(): Command | null
  /** Called when the step that got it is dropped again. */
  returnOpening?(opening: Command): void
  /**
   * Called once before each undo and redo, whatever the step holds, to end what is still open. An undo calls
   * it when there is no step yet, too.
   * @returns Whether something without a step was thrown away. That is all that this undo does then.
   */
  beforeHistoryMove?(): boolean | void
  /** Called once each time a step was added or grew, and after each undo and redo. */
  handleHistoryChange?(): void
}

/**
* Base class for commands.
*/
export class Command {
  text: string = ''
  elem: Element = null as unknown as Element

  getText (): string {
    return this.text
  }

  /**
   * @param [applyFunction] - Subclass-supplied continuation that performs the actual apply.
   *   The base no-op apply on the abstract Command class is unused at runtime; subclasses
   *   override apply(handler) and call super.apply(handler, () => { ... }).
  */
  apply (handler: HistoryEventHandler | null, applyFunction?: (handler: HistoryEventHandler | null) => void): void {
    if (handler) handler.handleHistoryEvent(HistoryEventTypes.BEFORE_APPLY, this)
    applyFunction?.(handler)
    if (handler) handler.handleHistoryEvent(HistoryEventTypes.AFTER_APPLY, this)
  }

  /**
   * @param [unapplyFunction]
  */
  unapply (handler: HistoryEventHandler | null, unapplyFunction?: () => void): void {
    if (handler) handler.handleHistoryEvent(HistoryEventTypes.BEFORE_UNAPPLY, this)
    unapplyFunction?.()
    if (handler) handler.handleHistoryEvent(HistoryEventTypes.AFTER_UNAPPLY, this)
  }

  /**
   * @returns Array with element associated with this command
   * This function needs to be surcharged if multiple elements are returned.
  */
  elements (): Element[] {
    return [this.elem]
  }

  /**
    * The command's type. The undo handler (undo.ts) compares it, so each command names
    * its own: a bundler may rename classes, which makes `constructor.name` unusable.
  */
  type (): string {
    return 'Command'
  }
}

/**
 * History command for an element that had its DOM position changed.
*/
export class MoveElementCommand extends Command {
  override type (): string { return 'MoveElementCommand' }

  oldNextSibling: Node | null
  oldParent: Node
  newNextSibling: Node | null
  newParent: Node | null

  /**
  * @param elem - The DOM element that was moved
  * @param oldNextSibling - The element's next sibling before it was moved
  * @param oldParent - The element's parent before it was moved
  * @param [text] - An optional string visible to user related to this change
  */
  constructor (elem: Element, oldNextSibling: Node | null, oldParent: Node, text?: string) {
    super()
    this.elem = elem
    this.text = text ? `Move ${elem.tagName} to ${text}` : `Move ${elem.tagName}`
    this.oldNextSibling = oldNextSibling
    this.oldParent = oldParent
    this.newNextSibling = elem.nextSibling
    this.newParent = elem.parentNode
  }

  /**
   * Re-positions the element.
  */
  apply (handler: HistoryEventHandler | null): void {
    super.apply(handler, () => {
      const reference =
        this.newNextSibling && this.newNextSibling.parentNode === this.newParent
          ? this.newNextSibling
          : null
      if (this.newParent) {
        this.elem = this.newParent.insertBefore(this.elem, reference)
      }
    })
  }

  /**
   * Positions the element back to its original location.
  */
  unapply (handler: HistoryEventHandler | null): void {
    super.unapply(handler, () => {
      const reference =
        this.oldNextSibling && this.oldNextSibling.parentNode === this.oldParent
          ? this.oldNextSibling
          : null
      this.elem = this.oldParent.insertBefore(this.elem, reference)
    })
  }
}

/**
* History command for an element that was added to the DOM.
*/
export class InsertElementCommand extends Command {
  override type (): string { return 'InsertElementCommand' }

  parent: Node | null
  nextSibling: Node | null

  /**
   * @param elem - The newly added DOM element
   * @param [text] - An optional string visible to user related to this change
  */
  constructor (elem: Element, text?: string) {
    super()
    this.elem = elem
    this.text = text || `Create ${elem.tagName}`
    this.parent = elem.parentNode
    this.nextSibling = this.elem.nextSibling
  }

  /**
  * Re-inserts the new element.
  */
  apply (handler: HistoryEventHandler | null): void {
    super.apply(handler, () => {
      const reference =
        this.nextSibling && this.nextSibling.parentNode === this.parent
          ? this.nextSibling
          : null
      if (this.parent) {
        this.elem = this.parent.insertBefore(this.elem, reference)
      }
    })
  }

  /**
  * Removes the element.
  */
  unapply (handler: HistoryEventHandler | null): void {
    super.unapply(handler, () => {
      this.parent = this.elem.parentNode
      this.elem.remove()
    })
  }
}

/**
* History command for an element removed from the DOM.
*/
export class RemoveElementCommand extends Command {
  override type (): string { return 'RemoveElementCommand' }

  nextSibling: Node | null
  parent: Node

  /**
  * @param elem - The removed DOM element
  * @param oldNextSibling - The DOM element's nextSibling when it was in the DOM
  * @param oldParent - The DOM element's parent
  * @param [text] - An optional string visible to user related to this change
  */
  constructor (elem: Element, oldNextSibling: Node | null, oldParent: Node, text?: string) {
    super()
    this.elem = elem
    this.text = text || `Delete ${elem.tagName}`
    this.nextSibling = oldNextSibling
    this.parent = oldParent
  }

  /**
  * Re-removes the new element.
  */
  apply (handler: HistoryEventHandler | null): void {
    super.apply(handler, () => {
      this.parent = this.elem.parentNode ?? this.parent
      this.elem.remove()
    })
  }

  /**
  * Re-adds the new element.
  */
  unapply (handler: HistoryEventHandler | null): void {
    super.unapply(handler, () => {
      const reference =
        this.nextSibling && this.nextSibling.parentNode === this.parent
          ? this.nextSibling
          : null
      this.parent.insertBefore(this.elem, reference) // Don't use `before` or `prepend` as `reference` may be `null`
    })
  }
}

/** Attributes map: attribute name → old value (before change). */
export type CommandAttributes = Record<string, string | null>

/** The value of an attribute now, or of the text or the link that `#text` and `#href` stand for. */
const readValue = (elem: Element, attr: string): string | null => {
  if (attr === '#text') { return elem.textContent }
  return attr === '#href' ? getHref(elem) : elem.getAttribute(attr)
}

/**
* History command to make a change to an element.
* Usually an attribute change, but can also be textcontent.
*/
export class ChangeElementCommand extends Command {
  override type (): string { return 'ChangeElementCommand' }

  newValues: CommandAttributes
  oldValues: CommandAttributes
  /** What the element held before its `#text` was changed, when that was more than plain text. */
  oldNodes: Node[] | null

  /**
  * @param elem - The DOM element that was changed
  * @param attrs - Attributes to be changed with the values they had *before* the change
  * @param [text] - An optional string visible to user related to this change
  * @param [oldNodes] - The nodes that a change of `#text` took out, for undo to put back
   */
  constructor (elem: Element, attrs: CommandAttributes, text?: string, oldNodes: Node[] | null = null) {
    super()
    this.oldNodes = oldNodes
    this.elem = elem
    this.text = text ? `Change ${elem.tagName} ${text}` : `Change ${elem.tagName}`
    this.newValues = {}
    this.oldValues = attrs
    for (const attr in attrs) {
      this.newValues[attr] = readValue(elem, attr)
    }
  }

  /**
  * Performs the stored change action.
  */
  apply (handler: HistoryEventHandler | null): void {
    super.apply(handler, () => {
      let bChangedTransform = false
      const follow = followMiddle(this.elem, Object.keys(this.newValues))
      Object.entries(this.newValues).forEach(([attr, value]) => {
        const isNullishOrEmpty = value === null || value === undefined || value === ''
        if (attr === '#text') {
          this.elem.textContent = value === null || value === undefined ? '' : String(value)
        } else if (attr === '#href') {
          if (isNullishOrEmpty) {
            this.elem.removeAttribute('href')
            this.elem.removeAttributeNS(NS.XLINK, 'href')
          } else {
            setHref(this.elem, String(value))
          }
        } else if (isNullishOrEmpty) {
          this.elem.setAttribute(attr, '')
          this.elem.removeAttribute(attr)
        } else {
          this.elem.setAttribute(attr, value)
        }

        if (attr === 'transform') { bChangedTransform = true }
      })

      // relocate rotational transform, if necessary
      if (!bChangedTransform) {
        follow()
      }
    })
  }

  /**
  * Reverses the stored change action.
  */
  unapply (handler: HistoryEventHandler | null): void {
    super.unapply(handler, () => {
      let bChangedTransform = false
      const follow = followMiddle(this.elem, Object.keys(this.oldValues))
      Object.entries(this.oldValues).forEach(([attr, value]) => {
        const isNullishOrEmpty = value === null || value === undefined || value === ''
        if (attr === '#text') {
          this.restoreText()
        } else if (attr === '#href') {
          if (isNullishOrEmpty) {
            this.elem.removeAttribute('href')
            this.elem.removeAttributeNS(NS.XLINK, 'href')
          } else {
            setHref(this.elem, String(value))
          }
        } else if (isNullishOrEmpty) {
          this.elem.removeAttribute(attr)
        } else {
          this.elem.setAttribute(attr, value)
        }
        if (attr === 'transform') { bChangedTransform = true }
      })
      // relocate rotational transform, if necessary
      if (!bChangedTransform) {
        follow()
      }
    })
  }

  /** Puts the old text back, with the elements that were in it. */
  restoreText (): void {
    if (this.oldNodes) {
      this.elem.replaceChildren(...this.oldNodes)
    } else {
      this.elem.textContent = this.oldValues['#text'] ?? ''
    }
  }
}

/** What extensions have added to a step: the change of what goes along with it, as a line with its shape. */
const takenAlong = new WeakSet<Command>()

/** The one command in a batch, beside what it takes along, or the command itself. */
const unwrap = (cmd: Command): Command => {
  const [only, ...others] = cmd instanceof BatchCommand ? cmd.stack.filter(part => !takenAlong.has(part)) : []
  return only && !others.length ? unwrap(only) : cmd
}

const unwrapTextChange = (cmd: Command): ChangeElementCommand | null => {
  const only = unwrap(cmd)
  return only instanceof ChangeElementCommand && '#text' in only.oldValues ? only : null
}

/**
* History command that can contain/execute multiple other commands.
*/
export class BatchCommand extends Command {
  override type (): string { return 'BatchCommand' }

  stack: Command[]

  /**
  * @param [text] - An optional string visible to user related to this change
  */
  constructor (text?: string) {
    super()
    this.text = text || 'Batch Command'
    this.stack = []
  }

  /**
  * Runs "apply" on all subcommands.
  * @param handler
  */
  apply (handler: HistoryEventHandler | null): void {
    super.apply(handler, () => {
      this.stack.forEach((stackItem) => {
        console.assert(!!stackItem, 'stack item should not be null')
        if (stackItem) stackItem.apply(handler)
      })
    })
  }

  /**
  * Runs "unapply" on all subcommands.
  * @param handler
  */
  unapply (handler: HistoryEventHandler | null): void {
    super.unapply(handler, () => {
      // Iterate subcommands in reverse without cloning the stack (#74).
      for (let i = this.stack.length - 1; i >= 0; i--) {
        const stackItem = this.stack[i]
        console.assert(!!stackItem, 'stack item should not be null')
        if (stackItem) stackItem.unapply(handler)
      }
    })
  }

  /**
  * Iterate through all our subcommands.
  * @returns All the elements we are changing
  */
  elements (): Element[] {
    const elems: Element[] = []
    let cmd = this.stack.length
    while (cmd--) {
      const stackCmd = this.stack[cmd]
      if (!stackCmd) continue
      const thisElems = stackCmd.elements()
      let elem = thisElems.length
      while (elem--) {
        const thisElem = thisElems[elem]
        if (thisElem && !elems.includes(thisElem)) { elems.push(thisElem) }
      }
    }
    return elems
  }

  /**
  * Adds a given command to the history stack.
  * @param cmd - The undo command object to add
  */
  addSubCommand (cmd: Command): void {
    console.assert(cmd !== null, 'cmd should not be null')
    this.stack.push(cmd)
  }

  /**
  * Returns true when no subcommands have been added.
  */
  isEmpty (): boolean {
    return !this.stack.length
  }
}

/**
 * What else can change with this attribute: the center of a rotation, the points of an element
 * without an `x` and a `y` of its own, and the other corner radius.
 */
const getTakenAlong = (attrName: string): string[] => attrName === 'rx' ? ['ry'] : [
  ...(attrName === 'transform' ? [] : ['transform']),
  ...(['x', 'y'].includes(attrName) ? ['d', 'points'] : [])
]

/** A batch with the text of a command and that command in it. */
const batchOf = (cmd: Command): BatchCommand => {
  const batchCmd = new BatchCommand(cmd.getText())
  batchCmd.addSubCommand(cmd)
  return batchCmd
}

/** Whether the parts of a step cancel out: it only changes attributes, and each has the value from before it. */
const cancelsOut = (step: BatchCommand): boolean => {
  const first = new Map<Element, CommandAttributes>()
  const isAttributes = (cmd: Command): boolean => {
    if (cmd instanceof BatchCommand) { return cmd.stack.every(isAttributes) }
    if (!(cmd instanceof ChangeElementCommand) || '#text' in cmd.oldValues) { return false }
    first.set(cmd.elem, { ...cmd.oldValues, ...first.get(cmd.elem) })
    return true
  }
  return isAttributes(step) && [...first].every(([elem, values]) =>
    Object.entries(values).every(([name, value]) => (value || null) === (readValue(elem, name) || null)))
}

/** One step for a command and for what was done before it, if anything. */
const withOpening = (opening: Command | null, cmd: Command): Command => {
  if (!opening) { return cmd }
  const batchCmd = new BatchCommand(cmd.getText())
  batchCmd.addSubCommand(opening)
  batchCmd.addSubCommand(cmd)
  return batchCmd
}

/** Changeset entry used in beginUndoableChange / finishUndoableChange. */
interface UndoableChangeEntry {
  attrName: string
  /** For each element the old values of the attribute and of what it can take along. */
  oldValues: (CommandAttributes | null)[]
  /** For `#text`: what each element holds, when that is more than plain text. */
  oldNodes: (Node[] | null)[]
  elements: (Element | null)[]
}

/** Manages the undo/redo command stack, supporting beginUndoableChange/finishUndoableChange for batch attr edits. */
export class UndoManager {
  _handler: HistoryEventHandler | null
  maxHistory: number
  undoStackPointer: number
  undoStack: Command[]
  undoChangeStackPointer: number
  undoableChangeStack: (UndoableChangeEntry | null)[]
  /** The command that the letters typed next into the same text become part of. */
  #typing: Command | null = null
  /** What stands in front of that command in its step. */
  #typingOpening: Command | null = null

  /**
  * @param maxHistory - Maximum undo stack size (oldest entries trimmed when exceeded)
  */
  constructor (historyEventHandler: HistoryEventHandler | null, maxHistory: number = 100) {
    this._handler = historyEventHandler || null
    this.maxHistory = maxHistory
    this.undoStackPointer = 0
    this.undoStack = []

    this.undoChangeStackPointer = -1
    this.undoableChangeStack = []
  }

  /**
  * Resets the undo stack, effectively clearing the undo/redo history.
  */
  resetUndoStack (): void {
    this.undoStack = []
    this.undoStackPointer = 0
    this.endTyping()
  }

  /**
  * Ends the typing into a text. What is typed later is a step of its own.
  */
  endTyping (): void {
    this.#typing = null
    this.#typingOpening = null
  }

  /**
  * Returns the number of commands available to undo.
  */
  getUndoStackSize (): number {
    return this.undoStackPointer
  }

  /**
  * Returns the number of commands available to redo.
  */
  getRedoStackSize (): number {
    return this.undoStack.length - this.undoStackPointer
  }

  /**
  * Returns the display text of the next command that would be undone.
  */
  getNextUndoCommandText (): string {
    return this.undoStackPointer > 0 ? (this.undoStack[this.undoStackPointer - 1]?.getText() ?? '') : ''
  }

  /**
  * Returns the display text of the next command that would be redone.
  */
  getNextRedoCommandText (): string {
    return this.undoStackPointer < this.undoStack.length ? (this.undoStack[this.undoStackPointer]?.getText() ?? '') : ''
  }

  /**
  * Performs an undo step.
  */
  undo (): void {
    // First what is still open: it can become the step to undo. The typing ends after it, so that a new text
    // without letters goes together with its step.
    const isUsedUp = this._handler?.beforeHistoryMove?.()
    this.endTyping()
    if (isUsedUp || this.undoStackPointer === 0) { return }
    const cmd = this.undoStack[--this.undoStackPointer]
    cmd?.unapply(this._handler)
    this._handler?.handleHistoryChange?.()
  }

  /**
  * Performs a redo step.
  */
  redo (): void {
    if (this.undoStackPointer < this.undoStack.length && this.undoStack.length > 0) {
      this._handler?.beforeHistoryMove?.()
      this.endTyping()
      // What was still open can have become a step, and then nothing is left to redo.
      if (!this.getRedoStackSize()) { return }
      const cmd = this.undoStack[this.undoStackPointer++]
      cmd?.apply(this._handler)
      this._handler?.handleHistoryChange?.()
    }
  }

  /**
  * Adds a command object to the undo history stack.
  * @param cmd - The command object to add. An empty batch is no step, unless something is taken along. A
  *   batch that cancels out with what it takes along is emptied, and is no step either.
  */
  addCommandToHistory (cmd: Command): void {
    const step = cmd instanceof BatchCommand ? cmd : batchOf(cmd)
    const size = step.stack.length
    this._handler?.beforeUndoStep?.(cmd, step)
    const taken = step.stack.slice(size)
    if (taken.length && cancelsOut(step)) { step.stack.length = 0 }
    if (step.isEmpty()) {
      this._handler?.noUndoStep?.()
      return
    }
    taken.forEach(part => { takenAlong.add(part) })
    const isNewText = cmd instanceof InsertElementCommand && cmd.elem.tagName === 'text'
    // Letters typed next can take something along too, so a text always gets the batch.
    if (taken.length || isNewText || unwrapTextChange(cmd)) { cmd = step }

    if (this.undoStackPointer < this.undoStack.length && this.undoStack.length > 0) {
      // Discard the redo tail in place — `length =` truncates without allocating
      // the extra array the old `splice(0, pointer)` returned (#75).
      this.undoStack.length = this.undoStackPointer
    }

    if (!this.#joinTyping(cmd)) { this.#addStep(cmd, isNewText) }
    this._handler?.handleHistoryChange?.()
  }

  #addStep (cmd: Command, isNewText: boolean): void {
    const opening = this._handler?.takeOpening?.() ?? null
    this.#typing = isNewText || unwrapTextChange(cmd) ? cmd : null
    this.#typingOpening = this.#typing && opening
    this.undoStack.push(withOpening(opening, cmd))
    this.undoStackPointer = this.undoStack.length

    if (this.undoStack.length > this.maxHistory) {
      const excess = this.undoStack.length - this.maxHistory
      this.undoStack.splice(0, excess)
      this.undoStackPointer -= excess
      // A history without room has no step that letters could join.
      if (!this.undoStack.length) { this.endTyping() }
    }
  }

  /** Drops the step of the typing, as it changes nothing. */
  #dropTyping (): void {
    this.undoStack.length = this.undoStackPointer = this.undoStackPointer - 1
    if (this.#typingOpening) { this._handler?.returnOpening?.(this.#typingOpening) }
    this.endTyping()
  }

  /**
  * Makes what one more letter takes along part of the step of the typing. Each element keeps its first old values.
  * @returns All that the typing takes along
  */
  #joinTaken (typing: Command, letter: Command): Command[] {
    // A step that changes a text or adds one is always a batch.
    if (!(typing instanceof BatchCommand) || !(letter instanceof BatchCommand)) { return [] }
    const takenIn = ({ stack }: BatchCommand) => stack.filter(part => takenAlong.has(part))
    for (const part of takenIn(letter)) {
      const first = takenIn(typing).find(({ elem }) => elem === part.elem)
      if (first instanceof ChangeElementCommand && part instanceof ChangeElementCommand) {
        first.oldValues = { ...part.oldValues, ...first.oldValues }
        first.newValues = { ...first.newValues, ...part.newValues }
      } else {
        typing.addSubCommand(part)
      }
    }
    return takenIn(typing)
  }

  /**
  * Makes a command part of the typing that is going on, when it belongs to it.
  * @returns Whether it did
  */
  #joinTyping (cmd: Command): boolean {
    const typing = this.#typing
    if (!typing) { return false }
    const top = this.undoStackPointer - 1
    const typed = unwrapTextChange(typing)
    const next = unwrapTextChange(cmd)
    const { elem } = typed ?? unwrap(typing)

    if (next) {
      if (next.elem !== elem) { return false }
      const taken = this.#joinTaken(typing, cmd)
      // The step of a new text holds the text itself, whatever is typed into it.
      if (!typed) { return true }
      const value = next.newValues['#text'] ?? ''
      typed.newValues['#text'] = value
      // The old text is back, as after Ctrl+Z in the field the user types in.
      if (value === toOneLine(typed.oldValues['#text'] ?? '')) {
        typed.restoreText()
        taken.reverse().forEach(part => { part.unapply(null) })
        this.#dropTyping()
      }
      return true
    }

    const only = unwrap(cmd)
    if (typed && cmd instanceof BatchCommand && only instanceof InsertElementCommand && only.elem === elem) {
      // The first letters came before the new text was recorded. What they took along was so before them.
      cmd.stack = [only, ...this.#joinTaken(typing, cmd)]
      this.#typing = cmd
      this.undoStack[top] = withOpening(this.#typingOpening, cmd)
      return true
    }
    if (only instanceof RemoveElementCommand && only.elem.contains(elem) && !elem.textContent) {
      // A text that is left empty goes.
      if (!typed && only.elem === elem) {
        // It was new, so nothing has changed but what it took along.
        this.#joinTaken(typing, cmd).reverse().forEach(part => { part.unapply(null) })
        this.#dropTyping()
      } else {
        // Undo brings it back with its letters, or the link that went with a new one.
        const batchCmd = new BatchCommand(cmd.getText())
        batchCmd.addSubCommand(typing)
        batchCmd.addSubCommand(cmd)
        this.undoStack[top] = withOpening(this.#typingOpening, batchCmd)
      }
      this.endTyping()
      return true
    }
    return false
  }

  /**
  * This function tells the canvas to remember the old values of the
  * `attrName` attribute for each element sent in.  The elements and values
  * are stored on a stack, so the next call to `finishUndoableChange()` will
  * pop the elements and old values off the stack, gets the current values
  * from the DOM and uses all of these to construct the undo-able command.
  * @param attrName - The name of the attribute being changed
  * @param elems - Array of DOM elements being changed
  */
  beginUndoableChange (attrName: string, elems: (Element | null)[]): void {
    const p = ++this.undoChangeStackPointer
    let i = elems.length
    const names = [attrName, ...getTakenAlong(attrName)]
    const oldValues: (CommandAttributes | null)[] = new Array<CommandAttributes | null>(i)
    const oldNodes: (Node[] | null)[] = new Array<Node[] | null>(i)
    const elements: (Element | null)[] = new Array<Element | null>(i)
    while (i--) {
      const elem = elems[i]
      if (!elem) { continue }
      elements[i] = elem
      oldValues[i] = Object.fromEntries(names.map(name => [name, readValue(elem, name)]))
      if (attrName === '#text' && elem.firstElementChild) { oldNodes[i] = [...elem.childNodes] }
    }
    this.undoableChangeStack[p] = {
      attrName,
      oldValues,
      oldNodes,
      elements
    }
  }

  /**
  * Whether a change has begun and is not finished, such as a number that is being typed.
  */
  isChangeOpen (): boolean {
    return this.undoChangeStackPointer >= 0
  }

  /**
  * Gives the elements of the open change back what they had when it began, and leaves it open. So a value
  * that is typed letter by letter starts with each letter from the same place, and not from the letter before.
  * @returns The elements that had changed
  */
  restartUndoableChange (): Element[] {
    const changeset = this.undoableChangeStack[this.undoChangeStackPointer]
    const restored: Element[] = []
    for (const [i, elem] of (changeset?.elements ?? []).entries()) {
      if (!elem) { continue }
      const changed = Object.entries(changeset?.oldValues[i] ?? {})
        .filter(([name, value]) => !name.startsWith('#') && value !== elem.getAttribute(name))
      for (const [name, value] of changed) {
        if (value === null) {
          elem.removeAttribute(name)
        } else {
          elem.setAttribute(name, value)
        }
      }
      if (changed.length) { restored.push(elem) }
    }
    return restored
  }

  /**
  * This function returns a `BatchCommand` object which summarizes the
  * change since `beginUndoableChange` was called.  The command can then
  * be added to the command history.
  * @returns Batch command object with resulting changes
  */
  finishUndoableChange (): BatchCommand {
    const p = this.undoChangeStackPointer
    const changeset = this.undoableChangeStack[p]
    if (!changeset) {
      return new BatchCommand('Change (empty)')
    }
    this.undoChangeStackPointer--
    const { attrName } = changeset
    const batchCmd = new BatchCommand(`Change ${attrName}`)
    let i = changeset.elements.length
    while (i--) {
      const elem = changeset.elements[i]
      if (!elem) { continue }
      const changes: CommandAttributes = Object.fromEntries(
        Object.entries(changeset.oldValues[i] ?? {}).filter(([name, value]) => value !== readValue(elem, name))
      )
      if (Object.keys(changes).length) {
        batchCmd.addSubCommand(new ChangeElementCommand(elem, changes, attrName, changeset.oldNodes[i]))
      }
    }
    this.undoableChangeStack[p] = null
    if (batchCmd.isEmpty() && !this.isChangeOpen()) { this._handler?.noUndoStep?.() }
    return batchCmd
  }
}
