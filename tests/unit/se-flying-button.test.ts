// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../src/editor/svgEditorInstance.js', () => ({
  getSvgEditor: () => ({ configObj: { curConfig: { imgPath: './images' } } })
}))

await import('../../src/editor/components/seFlyingButton.js')

type FlyingButton = HTMLElement & { updateComplete: Promise<boolean>, render: () => unknown }

describe('se-flyingbutton icon', () => {
  afterEach(() => { document.body.textContent = '' })

  /** Every image address the button puts in its icon, from the first render on. */
  const mount = async (src?: string): Promise<string[]> => {
    const button = document.createElement('se-flyingbutton') as FlyingButton
    if (src) {
      const tool = document.createElement('se-button')
      tool.setAttribute('src', src)
      button.append(tool)
    }
    const urls: string[] = []
    const { performUpdate } = button as unknown as { performUpdate: () => void }
    Object.assign(button, {
      performUpdate () {
        performUpdate.call(button)
        const style = button.shadowRoot!.querySelector('.menu-button .se-icon')?.getAttribute('style') ?? ''
        urls.push(...[...style.matchAll(/url\("([^"]*)"\)/g)].map(([, url]) => url ?? ''))
      }
    })
    document.body.append(button)
    await button.updateComplete
    await button.updateComplete
    return [...new Set(urls)]
  }

  it('shows the first tool and never asks for a nameless image', async () => {
    expect(await mount('square.svg')).toEqual(['./images/square.svg'])
  })

  it('asks for no image when it holds no tool', async () => {
    expect(await mount()).toEqual([])
  })
})
