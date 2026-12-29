import { LitElement, html, css, nothing } from 'lit'
import { customElement, property } from 'lit/decorators.js'
import { ifDefined } from 'lit/directives/if-defined.js'
import { t } from '../locale.js'
import { getSvgEditor } from '../svgEditorInstance.js'
import { maskImageStyle, seIconMask } from './component-utils.js'

/**
 * SESpinInput — number-input custom element with optional icon or label.
 * Migrated from elix `<elix-number-spin-box>` wrapper to Lit-owned native
 * `<input type="number">` per PR-3a Task 1 (pilot). Reference shape B (seInput.ts)
 * adapted with `type="number"` plus min/max/step pass-through.
 *
 * External API preserved (verified via consumer grep across TopPanel.html,
 * BottomPanel.html, exportDialog.html, ext-polystar.ts + their *.ts callsites):
 *   - Custom element name: `se-spin-input` (registration tag unchanged)
 *   - Class name: `SESpinInput` (not in PR-2 class-renames list)
 *   - Attributes: `value`, `label`, `src`, `size`, `min`, `max`, `step`, `title`
 *   - Reads `shortcut` attribute at render-time for title display (not observed)
 *   - Dispatches `change` Event (bubbles + composed) on user input.
 *     Consumers attach `.addEventListener('change', ...)` on the host
 *     (TopPanel.ts:976-979, BottomPanel.ts:210-223, ext-polystar.ts:136-203)
 *     and read `e.target.value` / `e.target.getAttribute('data-attr')` —
 *     both work because Shadow DOM retargets `e.target` to the host on
 *     composed-bubbled events.
 *   - `.value` property setter+getter used by callers
 *     (Editor.ts, TopPanel.ts, ext-polystar.ts) — backed by
 *     the Lit `accessor` which mirrors to the inner `<input>`.
 *   - CSS variable `--global-se-spin-input-width` preserved verbatim
 *     (svgedit.css:12 → consumed here in `div.imginside` rule).
 *   - `::part(input)` exposed as styling hook (parity with seInput.ts).
 *
 * Substrate notes:
 *   - Drops `import '../dialogs/se-elix/define/NumberSpinBox.js'` — 1 of the
 *     12 elix-bound deps killed in PR-3a.
 *   - Native `<input type="number">` provides browser-native spin-button UX,
 *     replacing elix's custom spin-button shadow parts (no external consumer
 *     targeted `::part(spin-button)`, verified by repo-wide grep).
 *   - 3 shadowDOM-piercing sites (`this.$input.shadowRoot.getElementById('input')`
 *     at lines 115, 117; childNodes-iteration at lines 217-229 in the original)
 *     resolve naturally — the Lit version owns the input directly, so
 *     `size`, `style.width`, and the `keyup` listener bind declaratively.
 *   - A click dispatches nothing. The browser sends `input` and `change` for the
 *     arrows by itself, so a click that changes no number is no edit.
 *   - The original shared `CustomEvent('change')` allocated once at
 *     constructor is replaced with a fresh `new Event('change', …)` per
 *     dispatch (convention bullet 8).
 *   - `imgPath` read at render-time via `svgEditor.configObj.curConfig.imgPath`
 *     (matches the seButton.ts pattern, avoids constructor-time global access).
 */
@customElement('se-spin-input')
export class SESpinInput extends LitElement {
  static styles = css`
    div {
      height: 24px;
      margin: 5px 1px;
      padding: 3px;
    }
    div.imginside {
      width: var(--global-se-spin-input-width);
    }
    .se-icon {
      position: relative;
      right: -4px;
      top: 2px;
      width: 24px;
      height: 24px;
      ${seIconMask}
    }
    span#label {
      bottom: -0.5em;
      right: -4px;
      position: relative;
      margin-left: -4px;
      margin-right: 1px;
      color: var(--se-text);
    }
    input {
      background-color: var(--se-surface-2);
      border-radius: 3px;
      height: 20px;
      margin-top: 1px;
      vertical-align: top;
      width: 54px;
    }
  `

  @property() accessor value = ''
  @property() accessor label = ''
  @property() accessor title = ''
  @property() accessor src = ''
  @property() accessor size = ''
  @property() accessor min = ''
  @property() accessor max = ''
  @property() accessor step = ''

  render() {
    const shortcut = this.getAttribute('shortcut')
    const divTitle = `${t(this.title)} ${shortcut ? '[' + t(shortcut) + ']' : ''}`
    const imgSrc = this.src ? getSvgEditor().configObj.curConfig.imgPath + '/' + this.src : ''
    const showImg = !!this.src && !this.label
    const showLabel = !!this.label
    const divClass = showImg ? 'imginside' : ''

    return html`
      <div class=${divClass} title=${divTitle}>
        ${showImg
          ? html`<span class="se-icon" aria-hidden="true" style=${maskImageStyle(imgSrc)}></span>`
          : nothing}
        ${showLabel
          ? html`<span id="label" part="label">${t(this.label)}</span>`
          : nothing}
        <input
          type="number"
          part="input"
          .value=${this.value}
          size=${ifDefined(this.size || undefined)}
          min=${ifDefined(this.min || undefined)}
          max=${ifDefined(this.max || undefined)}
          step=${ifDefined(this.step || undefined)}
          @beforeinput=${this._onBeforeInput}
          @input=${this._onInput}
          @change=${this._onChange}
          @keyup=${this._onKeyup}
          @blur=${this._onBlur}
        />
      </div>
    `
  }

  /** Whether a number was typed, or picked by an arrow, that no `change` has told of yet. */
  private _isTyped = false

  // Class-field arrows auto-bind `this` (avoids @typescript-eslint/unbound-method
  // false-positive on Lit's `@event=${this._handler}` pattern, which Lit binds itself).

  // Many people type a comma before the decimals, or paste a number with one. A browser set to English drops it, and
  // 12,5 is 125, or it takes only the 12, or nothing. Every browser takes a dot, and only this command puts one in
  // where the cursor is. A text that has a dot already, such as 1,234.5, is left to the browser.
  private _onBeforeInput = (e: InputEvent) => {
    if (!e.data?.includes(',') || e.data.includes('.')) return
    e.preventDefault()
    document.execCommand('insertText', false, e.data.replaceAll(',', '.'))
  }

  // Live preview as the user types: a non-committing `input` (#4). The native `input`
  // is `composed`, so stop it and re-emit one host-level event. The NaN guard keeps
  // transient invalid input (empty / lone '-') from pushing garbage into consumers.
  private _onInput = (e: Event) => {
    e.stopPropagation()
    this._isTyped = true
    const input = e.target as HTMLInputElement
    // The browser gives no value for what is no number yet, such as `-` or `.`. Writing that back would
    // empty the field while the user types.
    if (input.validity.badInput) return
    const val = input.value
    this.value = val
    if (val === '' || isNaN(Number(val))) return
    this.dispatchEvent(new Event('input', { bubbles: true, composed: true }))
  }

  // Commit on blur, on Enter and by the arrows (native change) — one undoable `change`.
  private _onChange = (e: Event) => {
    e.stopPropagation()
    this._isTyped = false
    const val = (e.target as HTMLInputElement).value
    // An emptied field, or one with no number in it, names no value to change to.
    if (val === '') return
    this.value = val
    this.dispatchEvent(new Event('change', { bubbles: true, composed: true }))
  }

  // The browser tells of a new number at Enter, but not of the shown one typed again. That can be an edit
  // too: an attribute that the file does not have shows as 0.
  private _onKeyup = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || !this._isTyped) return
    const val = (e.target as HTMLInputElement).value
    if (val === '' || isNaN(Number(val))) return
    this._isTyped = false
    this.value = val
    this.dispatchEvent(new Event('change', { bubbles: true, composed: true }))
  }

  private _onBlur = () => { this._isTyped = false }
}
