/** The field the user is typing in, if any. */
export const getFocusedField = (): HTMLElement | null => {
  let el = document.activeElement
  while (el?.shadowRoot?.activeElement) { el = el.shadowRoot.activeElement }
  return el instanceof HTMLElement && el.matches('input, select, textarea') ? el : null
}
