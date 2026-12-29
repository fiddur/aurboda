// @vitest-environment jsdom
import type { SharedDashboard } from '@aurboda/api-spec'

import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  apiErrorMessage: (_error: unknown, fallback: string) => fallback,
  updateSharedDashboard: vi.fn(),
}))
vi.mock('../state/api', () => mocks)

import { DashboardShareControl } from './DashboardShareControl'

const share: SharedDashboard = {
  config: { sections: [], version: 1 },
  created_at: '2026-12-01T08:00:00.000Z',
  id: 'one',
  name: 'Training',
  period_fixed: null,
  period_from: null,
  period_lock: 'latest',
  share_url: 'https://aurboda.test/u/maja/abc',
  slug: 'abc',
  updated_at: '2026-12-01T08:00:00.000Z',
  visibility: 'private',
}
const other: SharedDashboard = { ...share, id: 'two', slug: 'def' }

const root = document.createElement('div')
let client: QueryClient
let stored: SharedDashboard[]

const Page = () => {
  const { data } = useQuery({ queryFn: () => stored, queryKey: ['sharedDashboards'], staleTime: Infinity })
  const shown = data?.find((d) => d.id === 'one')
  return shown ? h(DashboardShareControl, { share: shown, username: 'maja' }) : null
}
const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 10))))
const open = async (dashboard: Partial<SharedDashboard> = {}) => {
  stored = [{ ...share, ...dashboard }, other]
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(['sharedDashboards'], stored)
  act(() => render(h(QueryClientProvider, { client }, h(Page, null)), root))
  await settle()
}
const button = () => root.querySelector<HTMLButtonElement>('.dashboard-share-button')!
const panel = () => root.querySelector('.dashboard-share-panel')
const copy = () => root.querySelector('[aria-label="Copy link"]')
const radios = () => [...root.querySelectorAll<HTMLInputElement>('input[type=radio]')]
const chosen = () => radios().findIndex((r) => r.checked)
const openPanel = () => act(() => button().click())
const pick = (index: number) => act(async () => radios()[index].click())
const cached = () => client.getQueryData<SharedDashboard[]>(['sharedDashboards'])!

beforeEach(() => document.body.append(root))
afterEach(() => {
  render(null, root)
  root.remove()
  vi.clearAllMocks()
})

describe('DashboardShareControl', () => {
  it.each([
    ['private', 'Only me', false],
    ['unlisted', 'Anyone with the link', true],
    ['public', 'On my profile', true],
  ] as const)('names a %s dashboard "%s"', async (visibility, label, copies) => {
    await open({ visibility })
    expect(button().textContent).toBe(label)
    expect(copy() !== null).toBe(copies)
  })

  it('saves a choice at once and refreshes what shows it', async () => {
    let answer = (_: SharedDashboard) => {}
    mocks.updateSharedDashboard.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    await open()
    client.setQueryData(['publicResource', 'maja', 'abc'], {})
    client.setQueryData(['publicProfile', 'maja'], {})
    openPanel()
    expect(chosen()).toBe(0)

    await pick(1)
    await settle()
    expect(mocks.updateSharedDashboard).toHaveBeenCalledExactlyOnceWith('one', { visibility: 'unlisted' })
    expect(chosen()).toBe(1)
    expect(button().textContent).toBe('Only me')

    // The config is a later save's, answered before this one.
    const config: SharedDashboard['config'] = { description: 'Later', sections: [], version: 1 }
    client.setQueryData(['sharedDashboards'], [{ ...share, config }, other])
    stored = [{ ...share, config, visibility: 'unlisted' }, other]
    answer({ ...share, visibility: 'unlisted' })
    await settle()

    expect(cached()).toEqual([{ ...share, config, visibility: 'unlisted' }, other])
    expect(button().textContent).toBe('Anyone with the link')
    expect(copy()).not.toBeNull()
    expect(client.getQueryState(['publicResource', 'maja', 'abc'])?.isInvalidated).toBe(true)
    expect(client.getQueryState(['publicProfile', 'maja'])?.isInvalidated).toBe(true)
  })

  it('saves choices made in a row one at a time, and ends at the last', async () => {
    const answers: (() => void)[] = []
    mocks.updateSharedDashboard.mockImplementation((_id: string, body: Partial<SharedDashboard>) => {
      return new Promise((resolve) => answers.push(() => resolve({ ...share, ...body })))
    })
    await open()
    openPanel()
    await pick(1)
    await pick(2)
    await settle()
    expect(answers).toHaveLength(1)
    expect(chosen()).toBe(2)

    stored = [{ ...share, visibility: 'unlisted' }, other]
    answers[0]()
    await settle()
    expect(answers).toHaveLength(2)
    expect(chosen()).toBe(2)

    stored = [{ ...share, visibility: 'public' }, other]
    answers[1]()
    await settle()
    expect(mocks.updateSharedDashboard.mock.calls.map(([, body]) => body.visibility)).toEqual([
      'unlisted',
      'public',
    ])
    expect(button().textContent).toBe('On my profile')
  })

  it('keeps the old value and says so in the panel when a save fails', async () => {
    mocks.updateSharedDashboard.mockRejectedValue(new Error('nope'))
    await open()
    openPanel()
    await pick(2)
    await settle()
    expect(chosen()).toBe(0)
    expect(button().textContent).toBe('Only me')
    expect(panel()!.querySelector('[role=alert]')?.textContent).toBe(
      'Could not change who can see it. Please try again.',
    )
  })

  it('shows a save that went through with only its answer lost', async () => {
    mocks.updateSharedDashboard.mockImplementation(() => {
      stored = [{ ...share, visibility: 'public' }, other]
      return Promise.reject(new Error('timeout'))
    })
    await open()
    openPanel()
    await pick(2)
    await settle()
    expect(button().textContent).toBe('On my profile')
    expect(copy()).not.toBeNull()
  })

  it('closes on Escape and on a press outside, not on one inside', async () => {
    await open()
    openPanel()
    expect(button().getAttribute('aria-expanded')).toBe('true')
    act(() => void panel()!.dispatchEvent(new Event('pointerdown', { bubbles: true })))
    expect(panel()).not.toBeNull()
    act(() => void document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
    expect(panel()).toBeNull()
    expect(document.activeElement).toBe(button())

    openPanel()
    act(() => void document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })))
    expect(panel()).toBeNull()
  })

  it('leads to the period choice on a published period dashboard only', async () => {
    const config: SharedDashboard['config'] = { period: { granularity: 'month' }, sections: [], version: 1 }
    await open({ config })
    openPanel()
    expect(panel()!.querySelector('a')).toBeNull()
    render(null, root)
    await open({ config, visibility: 'unlisted' })
    openPanel()
    expect(panel()!.querySelector('a')?.getAttribute('href')).toBe('/dashboards')
  })
})
