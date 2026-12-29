import { html } from 'lit'
import { customElement, property, state } from 'lit/decorators.js'
import { styleMap } from 'lit/directives/style-map.js'
import SvgCanvas from '@svgedit/svgcanvas'
import { CMenuDialogBase } from './cmenuDialogBase.js'
import { contextMenuStyles } from './contextMenuStyles.js'

const { $id } = SvgCanvas

/** Context menu dialog for layer operations, mapping right-click actions to layer commands */
@customElement('se-cmenu-layers')
export class SeCMenuLayersDialog extends CMenuDialogBase {
  static styles = contextMenuStyles

  @property() accessor value = ''
  @property() accessor leftclick = ''
  @property({ attribute: 'layers-dupe' }) accessor layersDupe = ''
  @property({ attribute: 'layers-del' }) accessor layersDel = ''
  @property({ attribute: 'layers-merge_down' }) accessor layersMergeDown = ''
  @property({ attribute: 'layers-merge_all' }) accessor layersMergeAll = ''

  @state() private accessor menuOpen = false
  @state() private accessor menuTop = '0px'
  @state() private accessor menuLeft = '0px'

  source = ''
  private _sidePanels: Element | null = null

  init(i18next: { t: (key: string) => string }): void {
    this.setAttribute('layers-dupe', i18next.t('layers.dupe'))
    this.setAttribute('layers-del', i18next.t('layers.del'))
    this.setAttribute('layers-merge_down', i18next.t('layers.merge_down'))
    this.setAttribute('layers-merge_all', i18next.t('layers.merge_all'))
  }

  private _onMenuOpen = (e: MouseEvent): void => {
    e.preventDefault()
    this.menuTop = e.pageY + 'px'
    this.menuLeft = (e.pageX - 126) + 'px'
    this.menuOpen = true
  }

  private _onMenuClose = (e: MouseEvent): void => {
    if (e.button !== 2) {
      this.menuOpen = false
    }
  }

  // The focus stays where it was when this menu opens, so it hears the key before all others do. The key does its
  // work here: it is not also for what is being drawn, nor for the tool.
  private _onKeydown = (e: KeyboardEvent): void => {
    if (e.key !== 'Escape' || !this.menuOpen) return
    e.preventDefault()
    e.stopPropagation()
    this.menuOpen = false
  }

  private _dispatchMenuChange(action: string): void {
    const triggerEvent = new CustomEvent('change', {
      detail: {
        trigger: action,
        source: this.source
      }
    })
    this.dispatchEvent(triggerEvent)
    this.menuOpen = false
  }

  private _onDupe = (e: Event): void => {
    e.preventDefault()
    this._dispatchMenuChange('dupe')
  }

  private _onDelete = (e: Event): void => {
    e.preventDefault()
    this._dispatchMenuChange('delete')
  }

  private _onMergeDown = (e: Event): void => {
    e.preventDefault()
    this._dispatchMenuChange('merge_down')
  }

  private _onMergeAll = (e: Event): void => {
    e.preventDefault()
    this._dispatchMenuChange('merge_all')
  }

  render() {
    return html`
      <ul id="cmenu_layers" class="contextMenu" style=${styleMap({
        display: this.menuOpen ? 'block' : 'none',
        top: this.menuTop,
        left: this.menuLeft
      })}>
        <li><a href="#dupe" id="se-dupe" @click=${this._onDupe}>${this.layersDupe}</a></li>
        <li><a href="#delete" id="se-layer-delete" @click=${this._onDelete}>${this.layersDel}</a></li>
        <li><a href="#merge_down" id="se-merge-down" @click=${this._onMergeDown}>${this.layersMergeDown}</a></li>
        <li><a href="#merge_all" id="se-merge-all" @click=${this._onMergeAll}>${this.layersMergeAll}</a></li>
      </ul>
    `
  }

  override updated(changedProps: Map<string, unknown>): void {
    if (changedProps.has('value')) {
      const newValue = this.value
      this.source = newValue
      if (newValue !== '' && newValue !== undefined) {
        this._detachWorkareaListeners()
        this._workarea = $id(newValue)
        this._attachWorkareaListeners()
      }
    }
  }

  override connectedCallback(): void {
    super.connectedCallback()
    document.addEventListener('keydown', this._onKeydown, true)
    if (this.value !== '') {
      this.source = this.value
      this._workarea = $id(this.value)
    }
    this._attachWorkareaListeners()
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback()
    document.removeEventListener('keydown', this._onKeydown, true)
  }

  protected _bindWorkareaListeners(workarea: Element): void {
    workarea.addEventListener('contextmenu', this._onMenuOpen as EventListener)
    if (this.leftclick === 'true') {
      workarea.addEventListener('click', this._onMenuOpen as EventListener)
    }
    workarea.addEventListener('mousedown', this._onMenuClose as EventListener)
    this._sidePanels = $id('sidepanels')
    this._sidePanels?.addEventListener('mousedown', this._onMenuClose as EventListener)
  }

  protected _unbindWorkareaListeners(): void {
    this._workarea?.removeEventListener('contextmenu', this._onMenuOpen as EventListener)
    if (this.leftclick === 'true') {
      this._workarea?.removeEventListener('click', this._onMenuOpen as EventListener)
    }
    this._workarea?.removeEventListener('mousedown', this._onMenuClose as EventListener)
    this._sidePanels?.removeEventListener('mousedown', this._onMenuClose as EventListener)
    this._sidePanels = null
  }
}
