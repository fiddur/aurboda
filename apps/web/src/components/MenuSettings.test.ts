// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: { value: { is_admin: false, token: 'token' } },
  fetchUserSettings: vi.fn(),
  requestErrorMessage: (_error: unknown, fallback: string) => fallback,
  updateUserSettings: vi.fn(),
}))
vi.mock('../state/api', () => mocks)
vi.mock('../state/auth', () => mocks)

import { MenuSettings } from './MenuSettings'

let root: HTMLElement

const settle = async () => {
  for (let round = 0; round < 3; round++) {
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))))
  }
}

const open = async (settings: { hidden_pages: string[]; pinned_pages: string[] }) => {
  let stored = settings
  mocks.fetchUserSettings.mockReset().mockImplementation(async () => stored)
  mocks.updateUserSettings
    .mockReset()
    .mockImplementation(async (patch: Partial<typeof stored>) => (stored = { ...stored, ...patch }))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  await act(() => render(h(QueryClientProvider, { client }, h(MenuSettings, {})), root))
  await settle()
}

const star = (name: string) => root.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)
const showSwitch = (label: string) =>
  root.querySelector<HTMLInputElement>(`input[aria-label="Show ${label} in the menu"]`)
const chip = (label: string) =>
  [...root.querySelectorAll<HTMLButtonElement>('[role="group"] button')].find((b) => b.textContent === label)
const chosen = () =>
  [...root.querySelectorAll('[role="group"] button[aria-pressed="true"]')].map((b) => b.textContent)
const tailor = () => root.querySelector<HTMLButtonElement>('.focus-picker-save')
const count = () => root.querySelector('.menu-pinned-count')?.textContent

beforeEach(() => {
  mocks.auth.value.is_admin = false
  root = document.createElement('div')
  document.body.append(root)
})

afterEach(async () => {
  await act(() => render(null, root))
  root.remove()
})

describe('MenuSettings', () => {
  it('pins and unpins with the star, leaving the switch alone', async () => {
    await open({ hidden_pages: [], pinned_pages: ['/feed'] })
    expect(count()).toBe('Pinned: 1 of 6. Pinned pages show at the top of the menu.')
    await act(() => star('Pin Meals to the top of the menu')?.click())
    await settle()
    expect(count()).toBe('Pinned: 2 of 6. Pinned pages show at the top of the menu.')
    expect(showSwitch('Meals')?.checked).toBe(true)
    await act(() => star('Unpin Feed')?.click())
    await settle()
    expect(mocks.updateUserSettings.mock.calls).toEqual([
      [{ pinned_pages: ['/feed', '/meals'] }],
      [{ pinned_pages: ['/meals'] }],
    ])
  })

  it('hides a pinned page without touching its pin, which still counts and can be taken off', async () => {
    await open({ hidden_pages: [], pinned_pages: ['/meals'] })
    await act(() => showSwitch('Meals')?.click())
    await settle()
    expect(mocks.updateUserSettings.mock.calls).toEqual([[{ hidden_pages: ['/meals'] }]])
    expect(count()).toContain('1 of 6')
    expect(star('Unpin Meals')?.disabled).toBe(false)
  })

  it('lets an admin take off the pin of Admin, which has no switch', async () => {
    await open({ hidden_pages: [], pinned_pages: ['/admin'] })
    expect(star('Unpin Admin')).toBeNull()
    mocks.auth.value.is_admin = true
    await act(() => render(null, root))
    await open({ hidden_pages: [], pinned_pages: ['/admin'] })
    expect(showSwitch('Admin')).toBeNull()
    await act(() => star('Unpin Admin')?.click())
    await settle()
    expect(mocks.updateUserSettings.mock.calls).toEqual([[{ pinned_pages: [] }]])
  })

  it('has no star for Add and the app-only page, and none to press for a seventh page', async () => {
    await open({
      hidden_pages: [],
      pinned_pages: ['/strength', '/meals', '/feed', '/goals', '/chart', '/data'],
    })
    expect(showSwitch('Add')).not.toBeNull()
    expect(star('Pin Add to the top of the menu')).toBeNull()
    expect(star('Pin Audit log to the top of the menu')).toBeNull()
    expect(star('Pin Places to the top of the menu')?.disabled).toBe(true)
  })

  it('tailors the menu to the chosen areas in one request, and the switches follow at once', async () => {
    await open({ hidden_pages: ['/fitness', '/deduction-rules'], pinned_pages: [] })
    await act(() => chip('Strength and fitness')?.click())
    expect(chosen()).not.toContain('Everything')
    for (const label of chosen().filter((l) => !['Nutrition', 'Strength and fitness'].includes(l ?? ''))) {
      await act(() => chip(label ?? '')?.click())
    }
    expect(chosen()).toEqual(['Strength and fitness', 'Nutrition'])
    let answer = () => {}
    const store = mocks.updateUserSettings.getMockImplementation()
    mocks.updateUserSettings.mockImplementation(async (patch: unknown) => {
      await new Promise<void>((resolve) => (answer = resolve))
      return store?.(patch)
    })
    await act(() => tailor()?.click())
    expect(showSwitch('Fitness')?.checked).toBe(true)
    expect(showSwitch('Journal')?.checked).toBe(false)
    expect(tailor()?.getAttribute('aria-busy')).toBe('true')
    expect(tailor()?.disabled).toBe(true)
    await settle()
    await act(() => answer())
    await settle()
    expect(mocks.updateUserSettings.mock.calls).toEqual([
      [
        {
          hidden_pages: [
            '/deduction-rules',
            '/reports',
            '/tests',
            '/routes',
            '/segments',
            '/places',
            '/journal',
            '/check-ins',
            '/people',
            '/reminders',
            '/screentime-categories',
            '/media',
            '/feed',
            '/dashboards',
            '/challenges',
          ],
          pinned_pages: ['/strength', '/meals'],
        },
      ],
    ])
    expect(chosen()).toEqual(['Strength and fitness', 'Nutrition'])
    expect(tailor()?.textContent).toBe('Tailor my menu')
    expect(tailor()?.disabled).toBe(true)
  })

  it('starts from what the switches say, and follows them', async () => {
    await open({ hidden_pages: [], pinned_pages: [] })
    expect(chosen()).toEqual(['Everything'])
    expect(tailor()?.disabled).toBe(true)
    await act(() => showSwitch('Meals')?.click())
    await settle()
    expect(chosen()).not.toContain('Everything')
    expect(chosen()).not.toContain('Nutrition')
    expect(chosen()).toContain('Journal and habits')
  })

  it('shows every page again for Everything, and leaves the pins alone', async () => {
    await open({ hidden_pages: ['/meals', '/deduction-rules'], pinned_pages: ['/data'] })
    await act(() => chip('Everything')?.click())
    expect(chosen()).toEqual(['Everything'])
    await act(() => tailor()?.click())
    await settle()
    expect(mocks.updateUserSettings.mock.calls).toEqual([[{ hidden_pages: [] }]])
  })

  it('says when tailoring failed, keeps the choice and can try again', async () => {
    await open({ hidden_pages: [], pinned_pages: ['/data'] })
    await act(() => chip('Nutrition')?.click())
    mocks.updateUserSettings.mockRejectedValueOnce(new Error('offline'))
    await act(() => tailor()?.click())
    await settle()
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('Could not save. Try again.')
    expect(showSwitch('Feed')?.checked).toBe(true)
    expect(chosen()).toEqual(['Nutrition'])
    await act(() => tailor()?.click())
    await settle()
    expect(root.querySelector('[role="alert"]')).toBeNull()
    expect(showSwitch('Feed')?.checked).toBe(false)
  })

  it('waits for the stored list before it takes a choice', async () => {
    mocks.fetchUserSettings.mockReset().mockReturnValue(new Promise(() => {}))
    mocks.updateUserSettings.mockReset()
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    await act(() => render(h(QueryClientProvider, { client }, h(MenuSettings, {})), root))
    expect(chosen()).toEqual([])
    expect(chip('Nutrition')?.disabled).toBe(true)
    expect(tailor()?.disabled).toBe(true)
  })
})
