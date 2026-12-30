// @vitest-environment jsdom
import { formatISO } from 'date-fns'
import { h, render } from 'preact'
import { useState } from 'preact/hooks'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type * as Navigation from './useTimelineNavigation'

import { replaceViewHash, timelineDayHref, type ViewHash } from './viewHash'

let module: typeof Navigation
let root: HTMLElement
let nav: Navigation.TimelineNavigation
let opening: ViewHash
let firstLabel: string | undefined

const Page = () => {
  const [hash] = useState(module.openViewFromHash)
  opening = hash
  nav = module.useTimelineNavigation()
  firstLabel ??= nav.viewLabel
  return null
}

const visit = async (url: string, state: unknown = null) => {
  await act(() => render(null, root))
  firstLabel = undefined
  window.history.pushState(state, '', url)
  await act(() => render(h(Page, {}), root))
}

const iso = (date: Date) => formatISO(date, { representation: 'date' })

beforeEach(async () => {
  vi.resetModules()
  module = await import('./useTimelineNavigation')
  root = document.createElement('div')
})

afterEach(async () => {
  await act(() => render(null, root))
})

describe('opening the Timeline', () => {
  it('shows today without a range on the address', async () => {
    await visit('/timeline')
    expect(iso(nav.effectiveViewStart)).toBe(iso(new Date()))
    expect(nav.rangePreset).toBe('day')
  })

  it('shows the range of a link from the first draw on, also after another range was shown', async () => {
    await visit(timelineDayHref('2026-03-03'))
    await visit(timelineDayHref('2026-05-20'))
    expect(firstLabel).toBe('May 20, 2026')
    expect([nav.fromDate.value, nav.toDate.value]).toEqual(['2026-05-19', '2026-05-21'])
  })

  it('takes the hidden tracks and the layout from the same address', async () => {
    await visit('/timeline#hide=music&o=v')
    await visit(`${timelineDayHref('2026-05-20')}&hide=location&o=h`)
    expect(opening).toMatchObject({ hide: ['location'], orientation: 'horizontal' })
    await visit(timelineDayHref('2026-05-20'))
    expect(opening).toMatchObject({ hide: [], orientation: null })
  })

  it('keeps the last view when the menu link has no hash', async () => {
    await visit(`${timelineDayHref('2026-05-20')}&hide=music`)
    await visit('/timeline')
    expect(nav.viewLabel).toBe('May 20, 2026')
    expect(opening.hide).toEqual(['music'])
  })

  it('shows today again on going back to an entry that did', async () => {
    await visit('/timeline')
    replaceViewHash('/timeline', '')
    const { state } = window.history
    await visit(timelineDayHref('2026-05-20'))
    await visit('/timeline', state)
    expect(iso(nav.effectiveViewStart)).toBe(iso(new Date()))
    expect(nav.toDate.value).toBe(iso(new Date()))
  })
})

describe('following the address of an open Timeline', () => {
  const follow = async (url: string, shown: string, state: unknown = null) => {
    window.history.pushState(state, '', url)
    let asked: ViewHash | null = null
    await act(() => void (asked = module.followViewHash('/timeline', shown)))
    return asked
  }

  it('moves to the range of another link, with its hidden tracks', async () => {
    await visit(timelineDayHref('2026-03-03'))
    const seq = nav.navigationSeq
    const asked = await follow(`${timelineDayHref('2026-05-20')}&hide=music`, window.location.hash)
    expect(asked).toMatchObject({ hide: ['music'], orientation: null })
    expect(nav.viewLabel).toBe('May 20, 2026')
    expect(nav.navigationSeq).toBe(seq + 1)
  })

  it('stays on the view it shows, and on one without a hash', async () => {
    await visit(timelineDayHref('2026-03-03'))
    const seq = nav.navigationSeq
    expect(await follow(timelineDayHref('2026-03-03'), window.location.hash)).toBeNull()
    expect(await follow('/timeline', '#from=x')).toBeNull()
    expect(nav.viewLabel).toBe('Mar 3, 2026')
    expect(nav.navigationSeq).toBe(seq)
  })

  it('goes back to today on an entry that showed it', async () => {
    await visit(timelineDayHref('2026-03-03'))
    const shown = window.location.hash
    replaceViewHash('/timeline', '')
    const { state } = window.history
    await follow('/timeline', shown, state)
    expect(iso(nav.effectiveViewStart)).toBe(iso(new Date()))
  })

  it('leaves the hash of another page alone', async () => {
    await visit(timelineDayHref('2026-03-03'))
    expect(await follow('/settings#menu', '')).toBeNull()
    expect(nav.viewLabel).toBe('Mar 3, 2026')
  })
})

describe('keeping the view on the address', () => {
  let stop: () => void
  const press = async (link: string | null) => {
    if (link) window.history.pushState(null, '', link)
    window.dispatchEvent(new MouseEvent('click'))
    await new Promise((resolve) => setTimeout(resolve, 5))
    return `${window.location.pathname}${window.location.hash}`
  }
  const shown = timelineDayHref('2026-03-03').replace('/timeline', '')

  beforeEach(() => {
    stop = module.keepViewHash('/timeline', () => shown)
  })
  afterEach(() => stop())

  it('puts it back after a link that took it off', async () => {
    await visit(timelineDayHref('2026-03-03'))
    expect(await press('/timeline')).toBe(`/timeline${shown}`)
  })

  it('leaves another view, today and another page as they are', async () => {
    await visit(timelineDayHref('2026-05-20'))
    expect(await press(null)).toBe(timelineDayHref('2026-05-20'))
    replaceViewHash('/timeline', '')
    expect(await press(null)).toBe('/timeline')
    expect(await press('/meals')).toBe('/meals')
  })

  it('stops with the page', async () => {
    stop()
    expect(await press('/timeline')).toBe('/timeline')
  })
})
