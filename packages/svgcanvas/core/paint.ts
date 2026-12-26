import { findById, readHrefIds, readUrlIds } from './used-ids.js'

/** Options accepted by the Paint constructor. */
interface PaintOptions {
  alpha?: unknown
  copy?: Paint
  linearGradient?: SVGLinearGradientElement | null
  radialGradient?: SVGRadialGradientElement | null
  solidColor?: unknown
}

/** Represents a fill or stroke paint value: none, solid color, or gradient. */
export default class Paint {
  type: 'none' | 'solidColor' | 'linearGradient' | 'radialGradient'
  /**
   * Represents opacity (0-100).
   */
  alpha: number
  /**
   * Represents RRGGBB hex of color (without leading '#'), or null.
   */
  solidColor: string | null
  linearGradient: SVGLinearGradientElement | null
  radialGradient: SVGRadialGradientElement | null

  static #normalizeAlpha (alpha: unknown): number {
    const numeric = Number(alpha)
    if (!Number.isFinite(numeric)) return 100
    return Math.min(100, Math.max(0, numeric))
  }

  static #normalizeSolidColor (color: unknown): string | null {
    if (color === null || color === undefined) return null
    if (typeof color !== 'string' && typeof color !== 'number') return null
    const str = String(color).trim()
    if (!str) return null
    if (str === 'none') return 'none'
    return str.startsWith('#') ? str.slice(1) : str
  }

  static #findTemplate (gradient: Element, doc: Document): Element | null {
    const href = gradient.getAttribute('href') ?? gradient.getAttribute('xlink:href') ?? ''
    const ids = [readHrefIds(href), readUrlIds(href)[0] ?? [], readHrefIds(href.slice(href.lastIndexOf('#')))]
    return findById(ids.flat(), (id) => doc.getElementById(id))
  }

  static #resolveGradient (gradient: Element | null | undefined): SVGLinearGradientElement | SVGRadialGradientElement | null {
    if (!gradient?.cloneNode) return null
    const doc = (gradient as Element & { ownerDocument?: Document }).ownerDocument ?? document
    const visited = new Set<Element>()
    const clone = gradient.cloneNode(true) as Element

    let referenced = Paint.#findTemplate(clone, doc)

    while (referenced && !visited.has(referenced)) {
      visited.add(referenced)

      const cloneTag = String(clone.tagName ?? '').toLowerCase()
      const referencedTag = String(referenced.tagName ?? '').toLowerCase()
      if (!(['lineargradient', 'radialgradient'] as string[]).includes(referencedTag)) {
        break
      }

      // Copy missing attributes from referenced gradient (matches SVG href inheritance).
      // Between a linear and a radial gradient, only the attributes both have carry over.
      const shared = ['gradientTransform', 'gradientUnits', 'spreadMethod']
      for (const attr of Array.from(referenced.attributes)) {
        const name = attr.name
        if (name === 'id' || name === 'href' || name === 'xlink:href') continue
        if (referencedTag !== cloneTag && !shared.includes(name)) continue
        const current = clone.getAttribute(name)
        if (current === null || current === '') {
          clone.setAttribute(name, attr.value)
        }
      }

      // If the referencing gradient has no stops, inherit stops from the referenced gradient.
      if (clone.querySelectorAll('stop').length === 0) {
        for (const stop of Array.from(referenced.querySelectorAll('stop'))) {
          clone.append(stop.cloneNode(true))
        }
      }

      // Prepare to continue resolving deeper links if present.
      referenced = Paint.#findTemplate(referenced, doc)
    }

    // The clone is now self-contained; remove any href.
    clone.removeAttribute('href')
    clone.removeAttribute('xlink:href')

    return clone as SVGLinearGradientElement | SVGRadialGradientElement
  }

  constructor (opt?: PaintOptions) {
    const options = opt ?? {}
    // Initialise all fields; branches below will overwrite as appropriate.
    this.type = 'none'
    this.solidColor = null
    this.linearGradient = null
    this.radialGradient = null
    this.alpha = Paint.#normalizeAlpha(options.alpha)

    // copy paint object
    if (options.copy) {
      this.type = options.copy.type
      this.alpha = Paint.#normalizeAlpha(options.copy.alpha)
      this.solidColor = null
      this.linearGradient = null
      this.radialGradient = null

      switch (this.type) {
        case 'none':
          break
        case 'solidColor':
          this.solidColor = Paint.#normalizeSolidColor(options.copy.solidColor)
          break
        case 'linearGradient':
          this.linearGradient = options.copy.linearGradient?.cloneNode
            ? (options.copy.linearGradient.cloneNode(true) as SVGLinearGradientElement)
            : null
          break
        case 'radialGradient':
          this.radialGradient = options.copy.radialGradient?.cloneNode
            ? (options.copy.radialGradient.cloneNode(true) as SVGRadialGradientElement)
            : null
          break
      }
      // create linear gradient paint
    } else if (options.linearGradient) {
      this.type = 'linearGradient'
      this.solidColor = null
      this.radialGradient = null
      this.linearGradient = Paint.#resolveGradient(options.linearGradient) as SVGLinearGradientElement | null
      // create radial gradient paint
    } else if (options.radialGradient) {
      this.type = 'radialGradient'
      this.solidColor = null
      this.linearGradient = null
      this.radialGradient = Paint.#resolveGradient(options.radialGradient) as SVGRadialGradientElement | null
      // create solid color paint
    } else if (options.solidColor) {
      this.type = 'solidColor'
      this.solidColor = Paint.#normalizeSolidColor(options.solidColor)
      // create empty paint — fields already initialised above
    }
  }
}
