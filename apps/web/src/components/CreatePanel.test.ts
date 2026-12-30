// @vitest-environment jsdom
import { type ComponentChildren, h, render } from 'preact'
import { useState } from 'preact/hooks'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { CreatePanel } from './CreatePanel'

const root = document.createElement('div')
const Page = ({ fields, startOpen = false }: { fields?: ComponentChildren; startOpen?: boolean }) => {
  const [open, setOpen] = useState(startOpen)
  const children = [
    fields,
    h('input', { id: 'name' }),
    h('button', { onClick: () => setOpen(false) }, 'Cancel'),
  ]
  return h(CreatePanel, { action: 'New goal', children, onOpenChange: setOpen, open, title: 'Goals' })
}
const show = (props: Parameters<typeof Page>[0] = {}) => act(() => render(h(Page, props), root))
const opener = () => root.querySelector<HTMLButtonElement>('.create-panel-header button')!
const panel = () => root.querySelector<HTMLElement>('section')!
const click = (element: HTMLElement) => act(() => element.click())
const press = (key: string) =>
  act(() => void document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key })))

beforeEach(() => document.body.append(root))
afterEach(() => {
  render(null, root)
  root.remove()
})

describe('CreatePanel', () => {
  it('has the page heading and a button that opens and closes the panel', () => {
    show()
    expect(root.querySelector('h1')!.textContent).toBe('Goals')
    expect(opener().textContent).toBe('+ New goal')
    expect(opener().getAttribute('aria-controls')).toBe(panel().id)
    expect(opener().getAttribute('aria-expanded')).toBe('false')
    expect(panel().hidden).toBe(true)

    click(opener())
    expect(opener().getAttribute('aria-expanded')).toBe('true')
    expect(panel().hidden).toBe(false)

    click(opener())
    expect(opener().getAttribute('aria-expanded')).toBe('false')
    expect(panel().hidden).toBe(true)
  })

  it('moves focus to the first field, also when it starts open', () => {
    show()
    expect(document.activeElement).toBe(document.body)
    click(opener())
    expect(document.activeElement!.id).toBe('name')
    render(null, root)
    show({ startOpen: true })
    expect(document.activeElement!.id).toBe('name')
  })

  it('focuses the chosen one of a group of choices', () => {
    show({
      fields: [
        h('input', { id: 'a', name: 'kind', type: 'radio' }),
        h('input', { checked: true, id: 'b', name: 'kind', type: 'radio' }),
      ],
      startOpen: true,
    })
    expect(document.activeElement!.id).toBe('b')
  })

  it('closes with Escape or Cancel and gives focus back to the button', () => {
    show()
    click(opener())
    press('Escape')
    expect(panel().hidden).toBe(true)
    expect(document.activeElement).toBe(opener())

    click(opener())
    click([...panel().querySelectorAll('button')].find((b) => b.textContent === 'Cancel')!)
    expect(panel().hidden).toBe(true)
    expect(document.activeElement).toBe(opener())
  })
})
