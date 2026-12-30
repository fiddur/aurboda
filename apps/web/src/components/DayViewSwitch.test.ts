// @vitest-environment jsdom
import { h, render } from 'preact'
import { LocationProvider } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { timelineDayHref } from '../pages/Timeline/viewHash'
import { DayViewSwitch } from './DayViewSwitch'

let root: HTMLElement

const open = async (url: string, current: 'timeline' | 'list') => {
  window.history.replaceState(null, '', url)
  await act(() => render(h(LocationProvider, {}, h(DayViewSwitch, { current, date: '2026-12-01' })), root))
}
const links = () => [...root.querySelectorAll('nav[aria-label="Day view"] > a')]
const hrefs = () => links().map((a) => a.getAttribute('href'))

beforeEach(() => {
  root = document.createElement('div')
  document.body.append(root)
})

afterEach(async () => {
  await act(() => render(null, root))
  root.remove()
})

describe('DayViewSwitch', () => {
  it('leads from the Timeline to the list of the day', async () => {
    await open('/timeline', 'timeline')
    expect(links().map((a) => a.textContent)).toEqual(['Timeline', 'List'])
    expect(hrefs()).toEqual(['/timeline', '/data?date=2026-12-01'])
    expect(links().map((a) => a.getAttribute('aria-current'))).toEqual(['page', null])
  })

  it('leads from the list to the whole day on the Timeline', async () => {
    await open('/data?date=2026-12-01', 'list')
    expect(hrefs()).toEqual([timelineDayHref('2026-12-01'), '/data?date=2026-12-01'])
    expect(links().map((a) => a.getAttribute('aria-current'))).toEqual([null, 'page'])
  })

  it('leaves the address alone when the view shown is pressed', async () => {
    await open('/data?date=2026-12-01&types=yoga', 'list')
    await act(() => links()[1]!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })))
    expect(window.location.search).toBe('?date=2026-12-01&types=yoga')
    await act(() => links()[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })))
    expect(window.location.pathname).toBe('/timeline')
  })

  it('stays embedded', async () => {
    await open('/data?date=2026-12-01&embed=1', 'list')
    expect(hrefs()).toEqual([
      timelineDayHref('2026-12-01').replace('#', '?embed=1#'),
      '/data?date=2026-12-01&embed=1',
    ])
  })
})
