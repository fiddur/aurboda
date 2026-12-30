// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: { value: { is_admin: false, token: 'token' } },
  embedded: false,
  fetchUserSettings: vi.fn(),
  requestErrorMessage: (_error: unknown, fallback: string) => fallback,
  updateUserSettings: vi.fn(),
}))
vi.mock('../state/api', () => mocks)
vi.mock('../state/auth', () => mocks)
vi.mock('../embed', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isEmbedded: () => mocks.embedded,
}))

import { MenuSettings } from './MenuSettings'

let root: HTMLElement

const settle = async () => {
  for (let round = 0; round < 3; round++) {
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))))
  }
}

interface StoredSettings {
  app_tabs?: string[] | null
  hidden_pages: string[]
  pinned_pages: string[]
}

const open = async (settings: StoredSettings) => {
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
const tabs = () => [...root.querySelectorAll<HTMLSelectElement>('.app-tab select')]
const tabValues = () => tabs().map((select) => select.value)
const chooseTab = async (index: number, value: string) => {
  const select = tabs()[index]
  await act(() => {
    select.value = value
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
}
const usualTabs = () =>
  [...root.querySelectorAll<HTMLButtonElement>('.app-tabs button')].find(
    (b) => b.textContent === 'Use the usual tabs (Home, Add, Feed, Sync)',
  )
const count = () => root.querySelector('.menu-pinned-count')?.textContent

beforeEach(() => {
  mocks.auth.value.is_admin = false
  mocks.embedded = false
  root = document.createElement('div')
  document.body.append(root)
})

afterEach(async () => {
  await act(() => render(null, root))
  root.remove()
  delete window.AurbodaMenu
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

describe("the Android app's bottom bar in MenuSettings", () => {
  const none = { hidden_pages: [], pinned_pages: [] }

  it('shows the usual places and an empty one, numbered', async () => {
    await open(none)
    expect(tabValues()).toEqual(['/', '/add', '/feed', 'app:sync', ''])
    expect([...root.querySelectorAll('.app-tab-name')].map((name) => name.textContent)).toEqual([
      'Tab 1',
      'Tab 2',
      'Tab 3',
      'Tab 4',
      'Tab 5',
    ])
    expect(usualTabs()).toBeUndefined()
  })

  it('chooses, fills the last place, swaps and takes away, and shows each at once', async () => {
    await open(none)
    await chooseTab(0, '/timeline')
    expect(tabValues()).toEqual(['/timeline', '/add', '/feed', 'app:sync', ''])
    await settle()
    await chooseTab(4, '/')
    expect(tabValues()).toEqual(['/timeline', '/add', '/feed', 'app:sync', '/'])
    await settle()
    await chooseTab(1, '/')
    expect(tabValues()).toEqual(['/timeline', '/', '/feed', 'app:sync', '/add'])
    await settle()
    await chooseTab(2, '')
    expect(tabValues()).toEqual(['/timeline', '/', 'app:sync', '/add', ''])
    await settle()
    expect(mocks.updateUserSettings.mock.calls).toEqual([
      [{ app_tabs: ['/timeline', '/add', '/feed', 'app:sync'] }],
      [{ app_tabs: ['/timeline', '/add', '/feed', 'app:sync', '/'] }],
      [{ app_tabs: ['/timeline', '/', '/feed', 'app:sync', '/add'] }],
      [{ app_tabs: ['/timeline', '/', 'app:sync', '/add'] }],
    ])
  })

  it('moves a place last from the empty one, which stays empty', async () => {
    await open(none)
    await chooseTab(4, '/add')
    expect(tabValues()).toEqual(['/', '/feed', 'app:sync', '/add', ''])
  })

  it('goes back to the usual tabs', async () => {
    await open({ ...none, app_tabs: [] })
    expect(tabValues()).toEqual([''])
    await act(() => usualTabs()?.click())
    expect(tabValues()).toEqual(['/', '/add', '/feed', 'app:sync', ''])
    expect(usualTabs()).toBeUndefined()
    await settle()
    expect(mocks.updateUserSettings.mock.calls).toEqual([[{ app_tabs: null }]])
    expect(tabValues()).toEqual(['/', '/add', '/feed', 'app:sync', ''])
  })

  it('says that a chosen page is hidden', async () => {
    await open({ app_tabs: ['/meals'], hidden_pages: ['/meals', '/strength'], pinned_pages: [] })
    expect(tabs()[0].selectedOptions[0].textContent).toBe('Meals (hidden)')
    expect(tabs()[0].textContent).not.toContain('Strength')
  })

  it('cannot be changed until the settings are loaded', async () => {
    mocks.fetchUserSettings.mockReset().mockReturnValue(new Promise(() => {}))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    await act(() => render(h(QueryClientProvider, { client }, h(MenuSettings, {})), root))
    expect(tabs().length).toBeGreaterThan(0)
    expect(tabs().every((select) => select.disabled)).toBe(true)
    expect(usualTabs()).toBeUndefined()
  })

  it.each([
    ['last on the web', false],
    ['right after the areas in the app', true],
  ])('comes %s', async (_where, embedded) => {
    mocks.embedded = embedded
    await open(none)
    const block = root.querySelector('.app-tabs')
    const neighbour = embedded ? block?.previousElementSibling : block?.nextElementSibling
    expect(neighbour).toBe(embedded ? root.querySelector('.menu-focus') : null)
    expect(block).not.toBeNull()
  })

  it.each([
    ['says so in an app too old to follow the choice', true, false, true],
    ['says nothing of that in one that follows it', true, true, false],
    ['says nothing of that in a browser', false, false, false],
  ])('%s', async (_what, embedded, follows, said) => {
    mocks.embedded = embedded
    if (follows) window.AurbodaMenu = { changed: () => {} }
    await open(none)
    expect(root.querySelector('.app-tabs')?.textContent?.includes('Update it to use yours.')).toBe(said)
    expect(tabs().some((select) => select.disabled)).toBe(false)
  })

  it('tells the app once, after the last save', async () => {
    const saved = vi.fn()
    window.AurbodaMenu = { changed: () => saved(mocks.updateUserSettings.mock.settledResults.length) }
    await open(none)
    await chooseTab(1, '/strength')
    await chooseTab(1, '/meals')
    expect(saved).not.toHaveBeenCalled()
    await settle()
    expect(mocks.updateUserSettings).toHaveBeenCalledTimes(2)
    expect(saved.mock.calls).toEqual([[2]])
  })

  it('saves when the app cannot be told', async () => {
    window.AurbodaMenu = {
      changed: () => {
        throw new Error('gone')
      },
    }
    await open(none)
    await chooseTab(1, '/strength')
    await settle()
    expect(root.textContent).toContain('Saved')
    expect(tabValues()).toEqual(['/', '/strength', '/feed', 'app:sync', ''])
  })
})
