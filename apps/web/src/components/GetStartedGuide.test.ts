// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  auth: { value: { token: 'token' } },
  fetchActivityTypeDefinitions: vi.fn(),
  fetchArchiveImports: vi.fn(),
  fetchDataSourcesOverview: vi.fn(),
  fetchFollowing: vi.fn(),
  fetchMeals: vi.fn(),
  fetchNextcloudFilesFolder: vi.fn(),
  fetchRecentActivities: vi.fn(),
  fetchUserSettings: vi.fn(),
  listMyChallengeParticipations: vi.fn(),
  requestErrorMessage: (_error: unknown, fallback: string) => fallback,
  updateUserSettings: vi.fn(),
}))
vi.mock('../state/api', () => mocks)
vi.mock('../state/auth', () => mocks)
vi.mock('./ActivityWatchInstall', () => ({ ActivityWatchInstall: () => null }))

import { GetStartedGuide } from './GetStartedGuide'

const NEW_ACCOUNT = {
  hidden_pages: [] as string[],
  onboarding_dismissed_at: null as string | null,
  onboarding_manual_done: [] as string[],
  pinned_pages: [] as string[],
}

/** As in `state/queryClient.ts`. */
const APP_STALE_MS = 5 * 60 * 1000

let root: HTMLElement
let client: QueryClient

/** An answer can start the next request, so it is over once a few rounds in a row have none under way. */
const savedPatches = () => mocks.updateUserSettings.mock.calls.map(([patch]) => patch)
const settle = async () => {
  for (let idle = 0; idle < 3; idle = client.isFetching() + client.isMutating() > 0 ? 0 : idle + 1) {
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))))
  }
}

const show = async () => {
  await act(() => render(h(QueryClientProvider, { client }, h(GetStartedGuide, {})), root))
  await settle()
}

const open = async (settings: Partial<typeof NEW_ACCOUNT> = {}, activeSources: string[] = []) => {
  let stored = { ...NEW_ACCOUNT, ...settings }
  mocks.fetchUserSettings.mockImplementation(async () => stored)
  mocks.updateUserSettings.mockImplementation(
    async (patch: Partial<typeof stored>) => (stored = { ...stored, ...patch }),
  )
  mocks.fetchDataSourcesOverview.mockResolvedValue({
    groups: [],
    kinds: [],
    sources: ['aurboda', ...activeSources].map((id) => ({ id, status: 'active' })),
  })
  client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: APP_STALE_MS } } })
  await show()
}

const steps = () =>
  [...root.querySelectorAll('.get-started-step')].map(
    (li) =>
      `${li.classList.contains('done') ? '✓' : '○'} ${li.querySelector('.get-started-title')?.textContent}`,
  )
const count = () => root.querySelector('.get-started-count')?.textContent
const button = (label: string) => [...root.querySelectorAll('button')].find((b) => b.textContent === label)

beforeEach(() => {
  for (const mock of Object.values(mocks)) if (vi.isMockFunction(mock)) mock.mockReset()
  mocks.fetchActivityTypeDefinitions.mockResolvedValue([
    { name: 'exercise' },
    { name: 'running', parent_type: 'exercise' },
    { name: 'caffeine' },
  ])
  mocks.fetchArchiveImports.mockResolvedValue([])
  mocks.fetchFollowing.mockResolvedValue([])
  mocks.fetchMeals.mockResolvedValue({ meals: [] })
  mocks.fetchNextcloudFilesFolder.mockResolvedValue({ folder_path: null })
  mocks.fetchRecentActivities.mockResolvedValue({ activities: [] })
  mocks.listMyChallengeParticipations.mockResolvedValue([])
  root = document.createElement('div')
  document.body.append(root)
})

afterEach(async () => {
  await act(() => render(null, root))
  root.remove()
})

describe('GetStartedGuide', () => {
  it('asks a new account first what it tracks, and tailors the menu in one request', async () => {
    await open()
    expect(steps()).toEqual([
      '○ What are you tracking?',
      '○ Install the Android app',
      '○ Connect your watch or ring',
      '○ Log your first activity or meal',
      '○ Track time at your computer',
      '○ Follow a friend or join a challenge',
      '○ Ask your data questions',
    ])
    expect(root.querySelector('[aria-pressed="true"]')).toBeNull()
    expect(button('Tailor my menu')?.disabled).toBe(true)

    await act(() => button('Nutrition')?.click())
    await act(() => button('Tailor my menu')?.click())
    await settle()

    expect(mocks.updateUserSettings).toHaveBeenCalledTimes(1)
    const [patch] = mocks.updateUserSettings.mock.calls[0]
    expect(patch).toEqual({
      hidden_pages: expect.arrayContaining(['/strength', '/feed', '/screentime-categories']),
      onboarding_manual_done: ['focus'],
      pinned_pages: ['/meals'],
    })
    expect(steps()).toEqual([
      '✓ Your menu is tailored',
      '○ Install the Android app',
      '○ Connect your watch or ring',
      '○ Log your first activity or meal',
      '○ Ask your data questions',
    ])
    expect(count()).toBe('1 of 5 done')
    expect(root.querySelector('a[href="/settings#menu"]')?.textContent).toBe('Change')
    expect(root.querySelector('a[href="/meals"]')?.textContent).toBe('Add')
  })

  it('takes Everything as an answer, and keeps the steps marked done before', async () => {
    await open({ onboarding_manual_done: ['ask_ai'] })
    await act(() => button('Everything')?.click())
    await act(() => button('Tailor my menu')?.click())
    await settle()
    expect(savedPatches()).toEqual([{ hidden_pages: [], onboarding_manual_done: ['ask_ai', 'focus'] }])
    expect(steps()[0]).toBe('✓ Your menu is tailored')
    expect(steps()).toHaveLength(7)
  })

  it('keeps the question with the choice and the error when the save fails', async () => {
    await open()
    mocks.updateUserSettings.mockRejectedValueOnce(new Error('offline'))
    await act(() => button('Nutrition')?.click())
    await act(() => button('Tailor my menu')?.click())
    expect(steps()[0]).toBe('○ What are you tracking?')
    await settle()
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('Could not save. Try again.')
    expect(button('Nutrition')?.getAttribute('aria-pressed')).toBe('true')
    expect(steps()).toHaveLength(7)
  })

  it('sends the same change again after a failed save', async () => {
    await open()
    mocks.updateUserSettings.mockRejectedValue(new Error('offline'))
    mocks.fetchUserSettings.mockRejectedValue(new Error('offline'))
    await act(() => button('Nutrition')?.click())
    for (let press = 0; press < 3; press++) {
      await act(() => button('Tailor my menu')?.click())
      await settle()
    }
    const [first, ...again] = mocks.updateUserSettings.mock.calls.map(([patch]) => patch)
    expect(first.pinned_pages).toEqual(['/meals'])
    expect(again).toEqual([first, first])
  })

  it('counts an account that already hides pages as tailored, and asks nothing for the steps left out', async () => {
    await open({ hidden_pages: ['/feed', '/challenges', '/dashboards', '/screentime-categories'] })
    expect(steps()).toEqual([
      '✓ Your menu is tailored',
      '○ Install the Android app',
      '○ Connect your watch or ring',
      '○ Log your first activity or meal',
      '○ Ask your data questions',
    ])
    expect(mocks.fetchFollowing).not.toHaveBeenCalled()
    expect(mocks.listMyChallengeParticipations).not.toHaveBeenCalled()
  })

  it.each(['garmin', 'oura', 'strava', 'gravl', 'withings', 'wahoo', 'health_bridge', 'dropbox'])(
    'an active %s settles the wearable step without asking for more',
    async (source) => {
      await open({}, [source, 'nextcloud'])
      expect(steps()).toContain('✓ Connect your watch or ring')
      expect(steps()).not.toContain('○ Log your first activity or meal')
      expect(mocks.fetchArchiveImports).not.toHaveBeenCalled()
      expect(mocks.fetchNextcloudFilesFolder).not.toHaveBeenCalled()
    },
  )

  it('counts Nextcloud only with a folder of activity files', async () => {
    await open({}, ['nextcloud'])
    expect(steps()).toContain('○ Connect your watch or ring')
    await act(() => render(null, root))
    mocks.fetchNextcloudFilesFolder.mockResolvedValue({ folder_path: '/Rides' })
    await open({}, ['nextcloud'])
    expect(steps()).toContain('✓ Connect your watch or ring')
  })

  it('counts a completed import, not one under way', async () => {
    mocks.fetchArchiveImports.mockResolvedValue([{ status: 'open' }])
    await open()
    expect(steps()).toContain('○ Connect your watch or ring')
    await act(() => render(null, root))
    mocks.fetchArchiveImports.mockResolvedValue([{ status: 'open' }, { status: 'completed' }])
    await open()
    expect(steps()).toContain('✓ Connect your watch or ring')
  })

  it('reads the phone and the computer from the same overview', async () => {
    await open({}, ['android_app', 'activitywatch_desktop'])
    expect(steps()).toContain('✓ Install the Android app')
    expect(steps()).toContain('✓ Track time at your computer')
  })

  it.each([
    ['an activity', { activities: [{ id: 'a' }] }, []],
    ['a meal', { activities: [] }, [{ source: 'manual' }]],
  ])('sees %s logged by hand', async (_name, recent, meals) => {
    mocks.fetchRecentActivities.mockResolvedValue(recent)
    mocks.fetchMeals.mockResolvedValue({ meals })
    await open()
    expect(steps()).toContain('✓ Log your first activity or meal')
  })

  it('looks for a log of any type', async () => {
    await open()
    expect(mocks.fetchRecentActivities).toHaveBeenCalledWith({
      limit: 1,
      lookback_days: 30,
      manual_only: true,
      types: 'exercise,caffeine',
      window: 'latest',
    })
  })

  it('ticks the first log on the way back from it, and from a sheet over the page', async () => {
    await open()
    expect(steps()).toContain('○ Log your first activity or meal')
    await act(() => render(null, root))
    mocks.fetchMeals.mockResolvedValue({ meals: [{ source: 'manual' }] })
    await show()
    expect(steps()).toContain('✓ Log your first activity or meal')

    mocks.fetchMeals.mockResolvedValue({ meals: [] })
    await open()
    mocks.fetchRecentActivities.mockResolvedValue({ activities: [{ id: 'a' }] })
    await act(() => client.invalidateQueries({ queryKey: ['recent-activities'] }))
    await settle()
    expect(steps()).toContain('✓ Log your first activity or meal')
  })

  it('ticks a first log of a type that is new to the account while the page stays open', async () => {
    await open()
    mocks.fetchActivityTypeDefinitions.mockResolvedValue([{ name: 'exercise' }, { name: 'sauna' }])
    mocks.fetchRecentActivities.mockImplementation(async ({ types }: { types: string }) => ({
      activities: types.includes('sauna') ? [{ id: 'a' }] : [],
    }))
    await act(() => client.invalidateQueries({ queryKey: ['recent-activities'] }))
    await act(() => client.invalidateQueries({ queryKey: ['activityTypeDefinitions'] }))
    await settle()
    expect(steps()).toContain('✓ Log your first activity or meal')
  })

  it('shows before it knows whether something was logged', async () => {
    mocks.fetchRecentActivities.mockReturnValue(new Promise(() => {}))
    const opened = open()
    await vi.waitFor(() => expect(steps()).toContain('○ Log your first activity or meal'))
    await act(() => client.cancelQueries())
    await opened
  })

  it('looks for a log only while nothing else brings data', async () => {
    await open({}, ['garmin'])
    expect(steps()).toContain('✓ Connect your watch or ring')
    expect(mocks.fetchRecentActivities).not.toHaveBeenCalled()
    expect(mocks.fetchMeals).not.toHaveBeenCalled()
  })

  it('does not count a synced meal as logged by hand', async () => {
    mocks.fetchMeals.mockResolvedValue({ meals: [{ source: 'cronometer' }] })
    await open()
    expect(steps()).toContain('○ Log your first activity or meal')
  })

  it('stays away from an account that finished it, and asks nothing once it is hidden', async () => {
    mocks.fetchFollowing.mockResolvedValue([{ id: 'f' }])
    const sources = ['android_app', 'garmin', 'activitywatch_desktop']
    await open({ onboarding_manual_done: ['ask_ai'] }, sources)
    expect(root.textContent).toBe('')
    expect(mocks.fetchRecentActivities).not.toHaveBeenCalled()
    expect(mocks.fetchMeals).not.toHaveBeenCalled()
    await act(() => render(null, root))
    mocks.fetchDataSourcesOverview.mockClear()
    await open({ onboarding_dismissed_at: '2026-11-01T10:00:00.000Z' })
    expect(root.textContent).toBe('')
    expect(mocks.fetchDataSourcesOverview).not.toHaveBeenCalled()
  })

  it('marks the AI step done and hides itself on request', async () => {
    await open()
    await act(() => button('Mark as done')?.click())
    await settle()
    expect(steps()).toContain('✓ Ask your data questions')
    await act(() => button('Hide this guide')?.click())
    expect(root.textContent).toBe('')
    await settle()
    expect(savedPatches()).toEqual([
      { onboarding_manual_done: ['ask_ai'] },
      { onboarding_dismissed_at: expect.any(String) },
    ])
  })
})
