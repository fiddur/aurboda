// @vitest-environment jsdom
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('../AddToDashboardModal', () => ({ AddToDashboardModal: () => null }))

import { ChartMenu } from './ChartMenu'

const root = document.createElement('div')

const openAt = (left: number) => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left } as DOMRect)
  act(() => render(h(ChartMenu, { extraLinks: [{ href: '/challenges', label: 'Challenge friends' }] }), root))
  act(() => root.querySelector('button')?.click())
  return root.querySelector<HTMLElement>('[role="menu"]')
}

afterEach(() => {
  act(() => render(null, root))
  vi.restoreAllMocks()
})

describe('ChartMenu', () => {
  it('stays under its button where there is room', () => {
    expect(openAt(40)?.style.right).toBe('')
  })

  it('moves in from the left edge of the screen', () => {
    expect(openAt(-12)?.style.right).toBe('-20px')
  })
})
