// @vitest-environment jsdom
import type {
  ActivityImpactData,
  HrvActivitiesData,
  HrvStatsWithDelta,
  WindowEffect,
} from '@aurboda/api-spec'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { h, render } from 'preact'
import { LocationProvider } from 'preact-iso'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  fetchActivityImpact: vi.fn(),
  fetchActivityTypeDefinitions: vi.fn(),
  fetchBaseline: vi.fn(),
  fetchCorrelationSelectors: vi.fn(),
  fetchHrvActivitiesCorrelation: vi.fn(),
  fetchImpactMetrics: vi.fn(),
}))
vi.mock('../../state/api', () => mocks)

import { NARROW_SHELL_QUERY } from '../../components/useMediaQuery'
import { Correlations } from './index'

const effect: WindowEffect = {
  after_mean: 50,
  before_mean: 45,
  change: 5,
  change_stddev: 2,
  p_value: 0.2,
  paired_occurrences: 4,
}
const stats: HrvStatsWithDelta = {
  hr_delta_from_baseline: 1,
  hr_effect: effect,
  hrv_delta_from_baseline: 2,
  hrv_effect: effect,
  mean_hr: 60,
  mean_hrv: 50,
  mean_stress: 20,
  sample_count: 24,
  sample_minutes: 120,
  stddev_hr: 1,
  stddev_hrv: 1,
  stddev_stress: 1,
  stress_delta_from_baseline: -1,
  stress_effect: effect,
}
const correlations: HrvActivitiesData = {
  baseline: {
    mean_hr: 59,
    mean_hrv: 48,
    mean_stress: 21,
    sample_count: 200,
    sample_minutes: 1000,
    stddev_hr: 1,
    stddev_hrv: 1,
    stddev_stress: 1,
  },
  comparisons: 6,
  context_metric: 'hrv_rmssd',
  correlations: {
    activities: [{ ...stats, activity_type: 'yoga', occurrences: 4 }],
    locations: [],
    meals: [{ ...stats, flag_id: 'flag-1', flag_name: 'gluten', occurrences: 4 }],
    productivity: [],
  },
  period: { days: 30, end: '2026-06-01', start: '2026-05-02' },
  window_minutes: 30,
}
const bucket = { mean: 50, occurrences: 4, sample_count: 12, stddev: 2 }
const timeline: ActivityImpactData['hrv_timeline'] = {
  after15min: bucket,
  after30min: bucket,
  before15min: bucket,
  before30min: bucket,
  during: bucket,
}
const impact: ActivityImpactData = {
  activity: 'yoga',
  activity_type: 'activity_type',
  avg_duration_min: 30,
  comparisons: 3,
  dimensions: [],
  hr_effect: effect,
  hr_timeline: timeline,
  hrv_effect: effect,
  hrv_timeline: timeline,
  occurrences: 4,
  stress_effect: effect,
  stress_timeline: timeline,
  timeline: [],
  total_occurrences: 4,
  window_minutes: 30,
}

const root = document.createElement('div')
const scrollIntoView = vi.fn()
let sectionTop = 0

const settle = async () => {
  for (let round = 0; round < 4; round++) {
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))))
  }
}
const setShell = (narrow: boolean) =>
  vi.stubGlobal('matchMedia', (query: string) => ({
    addEventListener: () => {},
    matches: narrow && query === NARROW_SHELL_QUERY,
    removeEventListener: () => {},
  }))
const open = async (address: string) => {
  history.replaceState(null, '', address)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  act(() =>
    render(h(QueryClientProvider, { client }, h(LocationProvider, null, h(Correlations, null))), root),
  )
  await settle()
}
const button = (text: string) => [...root.querySelectorAll('button')].find((b) => b.textContent === text)!
const press = async (element: HTMLElement) => {
  act(() => element.click())
  await settle()
}
const dialog = () => root.querySelector('dialog')
const section = () => root.querySelector('section.impact-section')
const selectedItem = () => new URLSearchParams(window.location.search).get('item')

beforeEach(() => {
  // jsdom has no modal dialogs.
  HTMLDialogElement.prototype.showModal = function showModal() {
    this.open = true
  }
  HTMLDialogElement.prototype.close = function close() {
    this.open = false
    setTimeout(() => this.dispatchEvent(new Event('close')))
  }
  Element.prototype.scrollIntoView = scrollIntoView
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, sectionTop))
  sectionTop = 0
  document.body.append(root)
  mocks.fetchActivityTypeDefinitions.mockResolvedValue([])
  mocks.fetchBaseline.mockResolvedValue(null)
  mocks.fetchCorrelationSelectors.mockReturnValue(new Promise(() => {}))
  mocks.fetchHrvActivitiesCorrelation.mockResolvedValue(correlations)
  mocks.fetchImpactMetrics.mockResolvedValue([])
  mocks.fetchActivityImpact.mockResolvedValue(impact)
})
afterEach(() => {
  render(null, root)
  root.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  scrollIntoView.mockReset()
})

describe('the impact detail in a narrow window', () => {
  beforeEach(() => setShell(true))

  it('opens in a sheet at once, and fills it when the answer comes', async () => {
    let answer: (data: ActivityImpactData) => void = () => {}
    mocks.fetchActivityImpact.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    await open('/correlations')
    expect(dialog()).toBeNull()

    act(() => button('Yoga').click())
    expect(dialog()?.open).toBe(true)
    expect(dialog()?.getAttribute('aria-label')).toBe('Yoga')
    expect(dialog()?.querySelector('[role=status]')?.textContent).toBe('Loading…')
    expect(section()).toBeNull()

    answer(impact)
    await settle()
    expect(dialog()?.querySelector('[role=status]')).toBeNull()
    expect(dialog()?.querySelector('.impact-slicer')).not.toBeNull()
    expect(scrollIntoView).not.toHaveBeenCalled()
  })

  it('clears the selection when the sheet closes, so that the row opens again', async () => {
    await open('/correlations')
    await press(button('Yoga'))
    expect(selectedItem()).toBe('yoga')

    await press(root.querySelector<HTMLElement>('button[aria-label=Close]')!)
    expect(dialog()).toBeNull()
    expect(selectedItem()).toBeNull()

    await press(button('Yoga'))
    expect(dialog()?.open).toBe(true)
  })

  it('opens the sheet for a selection in the URL, but not on the Explore tab', async () => {
    await open('/correlations?item=yoga&item_type=activity_type')
    expect(dialog()?.open).toBe(true)
    render(null, root)

    await open('/correlations?tab=explore&item=yoga&item_type=activity_type')
    expect(dialog()).toBeNull()
  })

  it('has the advice for a long window and the comparison it points to in the sheet', async () => {
    await open('/correlations?window=720&item=yoga&item_type=activity_type')
    const note = dialog()?.querySelector('.window-note')?.textContent
    expect(note).toContain('a few hours after an evening session is mostly sleep')
    expect(note).toContain('Compare with days without it')
    const compare = () => dialog()!.querySelector<HTMLInputElement>('.metric-toggle input')!
    expect(compare().checked).toBe(false)

    await press(compare())
    expect(compare().checked).toBe(true)
    expect(new URLSearchParams(window.location.search).get('control')).toBe('same_time')
  })

  it('names a meal by its sensitivity while the answer loads', async () => {
    mocks.fetchActivityImpact.mockReturnValue(new Promise(() => {}))
    await open('/correlations')
    await press(button('Meals with gluten'))
    expect(dialog()?.getAttribute('aria-label')).toBe('Meals with gluten')
    expect(dialog()?.querySelector('h2')?.textContent).toContain('Impact of meals with gluten on')
  })

  it('says that the request failed, and tries again', async () => {
    mocks.fetchActivityImpact.mockRejectedValueOnce(new Error('offline'))
    await open('/correlations')
    await press(button('Yoga'))
    expect(dialog()?.querySelector('[role=alert]')?.textContent).toBe('The impact could not be loaded.')

    await press(button('Try again'))
    expect(dialog()?.querySelector('[role=alert]')).toBeNull()
    expect(dialog()?.querySelector('.impact-slicer')).not.toBeNull()
  })
})

describe('the impact detail in a wide window', () => {
  beforeEach(() => setShell(false))

  it('opens above the tables, and is scrolled to when its top is out of sight', async () => {
    sectionTop = -500
    await open('/correlations')
    await press(button('Yoga'))
    expect(dialog()).toBeNull()
    expect(section()?.querySelector('.impact-slicer')).not.toBeNull()
    expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({ behavior: 'smooth', block: 'start' })
  })

  it('stays put when its top is in sight', async () => {
    sectionTop = 100
    await open('/correlations')
    await press(button('Yoga'))
    expect(section()).not.toBeNull()
    expect(scrollIntoView).not.toHaveBeenCalled()
  })

  it('does not scroll for a selection in the URL', async () => {
    sectionTop = -500
    await open('/correlations?item=yoga&item_type=activity_type')
    expect(section()).not.toBeNull()
    expect(scrollIntoView).not.toHaveBeenCalled()
  })

  it('leaves the comparison with days without it to the page header', async () => {
    await open('/correlations?window=720&item=yoga&item_type=activity_type')
    expect(section()?.querySelector('.window-note')?.textContent).toBe(
      'Part of the change is your daily rhythm. Use Filter sessions → Sleep in the window to leave out sessions with sleep in the window, or tick Compare with days without it.',
    )
    expect(root.textContent.match(/mostly sleep/g)).toHaveLength(1)
    expect(section()?.querySelector('.metric-toggle')).toBeNull()
  })

  it('toggles once when the name is pressed', async () => {
    await open('/correlations')
    await press(button('Yoga'))
    expect(button('Yoga').getAttribute('aria-pressed')).toBe('true')
    await press(button('Yoga'))
    expect(button('Yoga').getAttribute('aria-pressed')).toBe('false')
    expect(section()).toBeNull()
  })
})
