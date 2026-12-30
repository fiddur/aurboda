// @vitest-environment jsdom
import { h, render } from 'preact'
import { LocationProvider } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { useScrollToHash } from './useScrollToHash'

let root: HTMLElement
let scrolls: string[]

const Section = ({ id, loaded }: { id: string; loaded: boolean }) => {
  useScrollToHash(id, loaded)
  return h('section', { id })
}

const show = (loaded: boolean) =>
  act(() =>
    render(
      h(LocationProvider, {}, [
        h('a', { href: '/settings#menu' }, 'Customize menu'),
        h('a', { href: '/meals#menu' }, 'Another page'),
        h(Section, { id: 'notifications', loaded }),
        h(Section, { id: 'menu', loaded }),
      ]),
      root,
    ),
  )
const press = (href: string) => act(() => root.querySelector<HTMLAnchorElement>(`a[href="${href}"]`)?.click())

beforeEach(() => {
  scrolls = []
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolls.push(this.id)
  }
  root = document.createElement('div')
  document.body.append(root)
})

afterEach(async () => {
  await act(() => render(null, root))
  root.remove()
  Reflect.deleteProperty(Element.prototype, 'scrollIntoView')
})

describe('useScrollToHash', () => {
  it('scrolls once to the section of the address, when it has loaded', async () => {
    window.history.replaceState(null, '', '/settings#menu')
    await show(false)
    expect(scrolls).toEqual([])
    await show(true)
    await show(true)
    expect(scrolls).toEqual(['menu'])
  })

  it('scrolls on each press of a link to it, from no hash, another one and its own', async () => {
    window.history.replaceState(null, '', '/settings')
    await show(true)
    expect(scrolls).toEqual([])
    await press('/settings#menu')
    await press('/settings#menu')
    expect(scrolls).toEqual(['menu', 'menu'])
    window.history.replaceState(null, '', '/settings#notifications')
    await press('/settings#menu')
    expect(scrolls).toEqual(['menu', 'menu', 'menu'])
  })
})
