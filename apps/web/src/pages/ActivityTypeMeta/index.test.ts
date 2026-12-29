// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { LocationProvider, Route, Router } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type * as Api from '../../state/api'
import type { ActivityTypeDefinition } from '../../state/api'

const mocks = vi.hoisted(() => ({
  auth: { value: { token: 'token' } },
  fetchActivitySessions: vi.fn(),
  fetchActivityTypeCatalog: vi.fn(),
  fetchActivityTypeDefinitions: vi.fn(),
  fetchRunningActivities: vi.fn(),
  fetchTrend: vi.fn(),
  fetchUnmappedItemValues: vi.fn(),
  renameActivityType: vi.fn(),
  updateActivityTypeDefinition: vi.fn(),
}))
vi.mock('../../state/api', async (importOriginal) => ({ ...(await importOriginal<typeof Api>()), ...mocks }))
vi.mock('../../state/auth', () => mocks)
vi.mock('./ItemGroupsSection', () => ({ ItemGroupsSection: () => null }))
vi.mock('./MuscleGroupSection', () => ({ MuscleGroupSection: () => null }))
vi.mock('./MuscleRecoverySection', () => ({ MuscleRecoverySection: () => null }))
vi.mock('./StrengthScoreSection', () => ({ StrengthScoreSection: () => null }))

import { setLeaveGuard } from '../../leaveGuard'
import { ActivityTypeMeta } from './index'

const def = (name: string, extra: Partial<ActivityTypeDefinition> = {}): ActivityTypeDefinition => ({
  color: '#FF0000',
  display_category: 'wellness',
  display_name: name.replace(/^./, (c) => c.toUpperCase()),
  is_builtin: false,
  name,
  show_on_timeline: true,
  ...extra,
})
const timer: NonNullable<ActivityTypeDefinition['timers']>[number] = {
  at_length: 'stop',
  bells: [],
  count_in_s: 10,
  count_in_ticks: true,
  end_sound: { sound: 'bell', strikes: 1 },
  id: '7b0f7a51-7c43-4f9e-8c8e-1f2d3c4b5a69',
  length_s: 720,
  name: 'Long sit',
  start_sound: { sound: 'gong', strikes: 1 },
  vibrate: false,
}

const root = document.createElement('div')
const scrollIntoView = vi.fn()
const settle = async () => {
  for (let round = 0; round < 4; round++) {
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 5))))
  }
}
const open = async (address: string) => {
  history.replaceState(null, '', address)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const routes = h(Router, null, h(Route, { component: ActivityTypeMeta, path: '/activity-type/:name' }))
  act(() => render(h(QueryClientProvider, { client }, h(LocationProvider, null, routes)), root))
  await settle()
}
const headings = () => [...root.querySelectorAll('h2')].map((heading) => heading.textContent)
const tabs = () => [...root.querySelectorAll<HTMLAnchorElement>('nav a')]
const button = (text: string) => [...root.querySelectorAll('button')].find((b) => b.textContent === text)
const press = async (element: HTMLElement | undefined) => {
  await act(async () => element!.click())
  await settle()
}
const labelled = <T extends Element>(label: string, selector: string) =>
  [...root.querySelectorAll('label')]
    .find((element) => element.textContent?.startsWith(label))!
    .querySelector<T>(selector)!
const enter = (input: HTMLInputElement | HTMLSelectElement, value: string, type = 'input') =>
  act(async () => {
    input.value = value
    input.dispatchEvent(new Event(type, { bubbles: true }))
  })
const address = () => location.pathname + location.search

beforeEach(() => {
  document.body.append(root)
  Element.prototype.scrollIntoView = scrollIntoView
  vi.stubGlobal('scrollTo', vi.fn())
  vi.stubGlobal('alert', vi.fn())
  mocks.fetchActivitySessions.mockResolvedValue({ groups: [], sessions: [] })
  mocks.fetchActivityTypeCatalog.mockResolvedValue({ entries: [], groups: [], version: '1' })
  mocks.fetchActivityTypeDefinitions.mockResolvedValue([
    def('sauna', { parent_type: 'heat' }),
    def('heat'),
    def('steam', { parent_type: 'sauna' }),
    def('yoga'),
  ])
  mocks.fetchRunningActivities.mockResolvedValue([])
  mocks.fetchTrend.mockResolvedValue({ current_value: 1, display_unit: 'times', history: [] })
  mocks.fetchUnmappedItemValues.mockResolvedValue({ total: 0, values: [] })
  mocks.renameActivityType.mockResolvedValue({ success: true })
  mocks.updateActivityTypeDefinition.mockResolvedValue({})
})
afterEach(() => {
  render(null, root)
  root.remove()
  setLeaveGuard(undefined)
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

describe('the tabs', () => {
  it('opens on the history, without the editors', async () => {
    await open('/activity-type/sauna')
    expect(headings()).toEqual(['Trend', 'Sessions', 'Related'])
    expect(
      tabs().map((a) => [a.textContent, a.getAttribute('href'), a.getAttribute('aria-current')]),
    ).toEqual([
      ['Overview & sessions', '/activity-type/sauna', 'page'],
      ['Settings & fields', '/activity-type/sauna?tab=settings', null],
    ])
  })

  it('leads from the sessions to the fields to group them by', async () => {
    await open('/activity-type/sauna?embed=1')
    expect(root.querySelector('.sessions-hint a')?.getAttribute('href')).toBe(
      '/activity-type/sauna?tab=settings&embed=1',
    )
  })

  it('has the editors alone at ?tab=settings, and keeps embed', async () => {
    await open('/activity-type/sauna?tab=settings&embed=1')
    expect(headings()).toEqual(['Settings', 'Timers', 'Data Schema', 'Rename', 'Merge'])
    expect(tabs().map((a) => a.getAttribute('href'))).toEqual([
      '/activity-type/sauna?embed=1',
      '/activity-type/sauna?tab=settings&embed=1',
    ])
    expect(mocks.fetchTrend).not.toHaveBeenCalled()
  })

  it('opens the overview at an #unmapped link and scrolls there', async () => {
    mocks.fetchActivityTypeDefinitions.mockResolvedValue([
      def('sauna', {
        data_schema: {
          fields: [
            {
              item_fields: [{ catalog: 'exercises', is_categorical: true, name: 'exercise', type: 'string' }],
              name: 'sets',
              type: 'list',
            },
          ],
        },
      }),
    ])
    mocks.fetchUnmappedItemValues.mockResolvedValue({
      total: 1,
      values: [{ count: 2, suggestions: [], value: 'Odd lift' }],
    })
    await open('/activity-type/sauna#unmapped-sets.exercise')
    expect(headings()).toContain('Not in the catalogue')
    expect(scrollIntoView).toHaveBeenCalledOnce()
    expect(scrollIntoView.mock.contexts[0]).toBe(document.getElementById('unmapped-sets.exercise'))
  })

  it('starts timers on the overview and edits them in the settings', async () => {
    mocks.fetchActivityTypeDefinitions.mockResolvedValue([def('sauna', { timers: [timer] })])
    await open('/activity-type/sauna?embed=1')
    expect(headings()).toEqual(['Trend', 'Timers', 'Sessions', 'Related'])
    expect(button('Start')).toBeDefined()
    expect(button('+ Add a timer')).toBeUndefined()
    const edit = [...root.querySelectorAll('a')].find((a) => a.textContent === 'Edit timers')
    expect(edit?.getAttribute('href')).toBe('/activity-type/sauna?tab=settings&embed=1')

    await press(edit)
    expect(button('Start')).toBeUndefined()
    expect(button('+ Add a timer')).toBeDefined()
  })
})

describe('the settings', () => {
  it('saves the colour and the parent type', async () => {
    await open('/activity-type/sauna?tab=settings')
    const color = labelled<HTMLInputElement>('Color', 'input')
    expect(color.value).toBe('#ff0000')
    await enter(color, '#00ff00')

    const parent = labelled<HTMLSelectElement>('Parent type', 'select')
    expect(parent.value).toBe('heat')
    expect([...parent.options].map((o) => o.value)).toEqual(['', 'heat', 'yoga'])
    await enter(parent, 'yoga', 'change')

    await press(button('Save'))
    expect(mocks.updateActivityTypeDefinition).toHaveBeenCalledExactlyOnceWith('sauna', {
      color: '#00ff00',
      parent_type: 'yoga',
    })
  })

  it('clears the parent type with None', async () => {
    await open('/activity-type/sauna?tab=settings')
    await enter(labelled<HTMLSelectElement>('Parent type', 'select'), '', 'change')
    await press(button('Save'))
    expect(mocks.updateActivityTypeDefinition).toHaveBeenCalledExactlyOnceWith('sauna', { parent_type: null })
  })

  it('stays on the tab, embedded, after a rename', async () => {
    await open('/activity-type/sauna?tab=settings&embed=1')
    await press(button('Rename...'))
    await enter(root.querySelector<HTMLInputElement>('[placeholder=new_snake_name]')!, 'dry_sauna')
    await press(button('Rename'))
    expect(mocks.renameActivityType).toHaveBeenCalledExactlyOnceWith('sauna', 'dry_sauna')
    expect(address()).toBe('/activity-type/dry_sauna?tab=settings&embed=1')
  })

  it('asks before a rename drops unsaved edits', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    await open('/activity-type/sauna?tab=settings')
    await enter(labelled<HTMLInputElement>('Display Name', 'input'), 'Bastu')
    await press(button('Rename...'))
    await enter(root.querySelector<HTMLInputElement>('[placeholder=new_snake_name]')!, 'dry_sauna')
    await press(button('Rename'))
    expect(confirm).toHaveBeenCalledOnce()
    expect(mocks.renameActivityType).not.toHaveBeenCalled()

    confirm.mockReturnValue(true)
    await press(button('Rename'))
    expect(mocks.renameActivityType).toHaveBeenCalledOnce()
  })

  it.each([
    ['schema', () => press(button('+ Add Field'))],
    ['settings', () => enter(labelled<HTMLInputElement>('Display Name', 'input'), 'Bastu')],
    ['timer', () => press(button('+ Add a timer'))],
  ])('asks before a tab switch drops unsaved %s edits', async (_what, edit) => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    await open('/activity-type/sauna?tab=settings')
    await edit()

    await press(tabs()[1])
    expect(confirm).not.toHaveBeenCalled()
    await press(tabs()[0])
    expect(confirm).toHaveBeenCalledOnce()
    expect(address()).toBe('/activity-type/sauna?tab=settings')
    expect(button('Cancel')).toBeDefined()

    confirm.mockReturnValue(true)
    await press(tabs()[0])
    expect(headings()).toContain('Sessions')
    confirm.mockClear()
    await press(tabs()[1])
    await press(tabs()[0])
    expect(confirm).not.toHaveBeenCalled()
  })
})
