/**
 * Finds the `<defs>` content a drawing does not use.
 * @module unused-defs
 * @license MIT
 */
import { NS } from './namespaces.js'
import { getHref } from './utilities.js'

const REMOVABLE = 'linearGradient, radialGradient, filter, marker, svg, symbol'

// Quotes, spaces and a missing `)` follow CSS; the `g` flag finds every value in a list.
const LOCAL_URL = /url\(\s*(?:"#([^"]*)|'#([^']*)|#([^)]*))/gi

/** A removable element inside `<defs>`. */
interface Def {
  elem: Element
  /** Removal order: the inner of two nested defs comes first. */
  order: number
  /** The removable element around this one, if any. */
  outer: Def | undefined
  inner: Def[]
  /** Ids used by this def's own content, leaving out what sits in an inner def. */
  uses: string[]
}

/** Every id the element itself uses: its `href`, each `url(#id)` in an attribute, and `<style>` text. */
export const getUsedIds = (el: Element): string[] => {
  const ids: string[] = []
  const addUrls = (text: string): void => {
    if (!/url\(/i.test(text)) return
    for (const [, double, single, bare] of text.matchAll(LOCAL_URL)) {
      ids.push(double ?? single ?? (bare ?? '').trim())
    }
  }
  for (const { value } of el.attributes) addUrls(value)
  if (el.localName === 'style') addUrls(el.textContent ?? '')
  if (el.namespaceURI === NS.SVG) {
    const href = getHref(el)
    if (href?.startsWith('#')) ids.push(href.slice(1))
  }
  return ids
}

const collectDefs = (root: Element): Map<Element, Def> => {
  const defs = new Map<Element, Def>()
  for (const container of root.getElementsByTagNameNS(NS.SVG, 'defs')) {
    for (const elem of [...container.querySelectorAll(REMOVABLE)].reverse()) {
      if (!defs.has(elem)) {
        defs.set(elem, { elem, order: defs.size, outer: undefined, inner: [], uses: [] })
      }
    }
  }
  return defs
}

/**
 * Returns the removable `<defs>` elements that nothing uses, in the order to remove them.
 *
 * A def is unused when nothing refers to its id, not counting what other unused defs refer to.
 * Defs that refer to each other in a cycle therefore count as used. A def also stays when
 * something outside it uses an element it holds.
 */
export const findUnusedDefs = (root: Element): Element[] => {
  const defs = collectDefs(root)
  if (!defs.size) return []

  const drawingUses: string[] = []
  const enclosing = new Map<Element, Def>()
  // An id resolves to the first element that carries it; the value is the def around that element.
  const holderOf = new Map<string, Def | undefined>()
  for (const el of [root, ...root.querySelectorAll('*')]) {
    const outer = el.parentElement ? enclosing.get(el.parentElement) : undefined
    const def = defs.get(el)
    if (def && outer) {
      def.outer = outer
      outer.inner.push(def)
    }
    const holder = def ?? outer
    if (holder) enclosing.set(el, holder)
    if (el.id && !holderOf.has(el.id)) holderOf.set(el.id, holder)
    const uses = holder?.uses ?? drawingUses
    uses.push(...getUsedIds(el))
  }

  const allDefs = [...defs.values()]
  const defsById = new Map<string, Def[]>()
  for (const def of allDefs) {
    const sameId = defsById.get(def.elem.id)
    if (sameId) sameId.push(def)
    else defsById.set(def.elem.id, [def])
  }

  const dropUnused = (needed: Set<Def>): { unused: Def[]; gone: Set<Def> } => {
    const useCount = new Map<string, number>()
    for (const id of [drawingUses, ...allDefs.map((def) => def.uses)].flat()) {
      useCount.set(id, (useCount.get(id) ?? 0) + 1)
    }
    const unused: Def[] = []
    const gone = new Set<Def>()
    let freed: Def[] = []
    const drop = (def: Def): void => {
      if (gone.has(def)) return
      gone.add(def)
      for (const id of def.uses) {
        const left = (useCount.get(id) ?? 0) - 1
        useCount.set(id, left)
        if (left === 0) freed.push(...(defsById.get(id) ?? []))
      }
      def.inner.forEach(drop)
    }
    let round = allDefs.filter((def) => !useCount.has(def.elem.id) && !needed.has(def))
    while (round.length) {
      freed = []
      for (const def of round) {
        unused.push(def)
        drop(def)
      }
      round = freed
        .filter((def) => !gone.has(def) && !needed.has(def))
        .sort((a, b) => a.order - b.order)
    }
    return { unused, gone }
  }

  // Dropping a def also drops what it holds, so keep the ones that hold something still in use.
  // Each one kept can keep inner defs with uses of their own, so repeat until none is added.
  const needed = new Set<Def>()
  for (;;) {
    const { unused, gone } = dropUnused(needed)
    const neededBefore = needed.size
    const liveUses = [drawingUses, ...allDefs.filter((def) => !gone.has(def)).map((def) => def.uses)]
    for (const uses of liveUses) {
      for (const id of uses) {
        let def = holderOf.get(id)
        while (def && gone.has(def) && !needed.has(def)) {
          needed.add(def)
          liveUses.push(def.uses)
          def = def.outer
        }
      }
    }
    if (needed.size === neededBefore) return unused.map((def) => def.elem)
  }
}
