import type { Timer } from '@aurboda/api-spec'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { Activity, ActivityTypeDefinition } from '../../state/api'

const mocks = vi.hoisted(() => ({
  addActivity: vi.fn(),
  addActivityTypeDefinition: vi.fn(),
  softDeleteActivity: vi.fn(),
  startActivity: vi.fn(),
  stopActivity: vi.fn(),
}))
const timerRunner = vi.hoisted(() => ({
  cancel: vi.fn(),
  release: vi.fn(),
  run: { value: null as null | { activity_type: string; start_sound_at: number } },
  start: vi.fn(),
}))
vi.mock('../../state/api', () => mocks)
vi.mock('../TimerPlayer/runner', () => ({ timerRunner }))

import { logMoment, noticeLabel, startCardTimer } from './timerStart'

const NOW = new Date('2026-12-29T10:00:00Z')

const running = (id: string, activity_type: string, start: string): Activity => ({
  activity_type,
  data: { in_progress: true },
  id,
  start_time: new Date(start),
})

const sit = { id: 't1', length_s: 720 } as Timer
const defs = ['reading', 'yoga', 'meditation'].map((name) => ({
  display_name: name,
  name,
  ...(name === 'meditation' ? { timers: [sit] } : {}),
})) as ActivityTypeDefinition[]
const sources = (...activities: Activity[]) => ({ catalog: [], defs, running: activities })

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  timerRunner.start.mockReturnValue(true)
  mocks.addActivity.mockResolvedValue({ data: { id: 'new' } })
})
afterEach(() => {
  vi.useRealTimers()
  vi.resetAllMocks()
  timerRunner.run.value = null
})

describe('startCardTimer', () => {
  const card = { activity_types: ['reading', 'yoga', 'meditation'], timer_ids: { meditation: 't1' } }

  it("stops the card's other timers first and says what became of them", async () => {
    const notices = await startCardTimer(
      card,
      'yoga',
      sources(
        running('r', 'reading', '2026-12-29T09:25:00Z'),
        running('m', 'meditation', '2026-12-29T09:59:45Z'),
        running('w', 'walking', '2026-12-29T09:00:00Z'),
      ),
    )
    expect(mocks.stopActivity.mock.calls).toEqual([['r']])
    expect(mocks.softDeleteActivity.mock.calls).toEqual([['m']])
    expect(timerRunner.release.mock.calls).toEqual([['r'], ['m']])
    expect(mocks.startActivity).toHaveBeenCalledExactlyOnceWith({ activity_type: 'yoga' })
    expect(mocks.addActivityTypeDefinition).not.toHaveBeenCalled()
    expect(Object.entries(notices).map(([type, notice]) => [type, noticeLabel(notice)])).toEqual([
      ['reading', 'Saved · 35 min'],
      ['meditation', 'Under 30 s, not saved'],
    ])
  })

  it('plays the timer with sounds the card has for the type', async () => {
    await startCardTimer(card, 'meditation', sources())
    expect(timerRunner.start).toHaveBeenCalledExactlyOnceWith({ activity_type: 'meditation', timer: sit })
    expect(mocks.startActivity).not.toHaveBeenCalled()
  })

  it('refuses a second timer with sounds on the page', async () => {
    timerRunner.start.mockReturnValue(false)
    await expect(startCardTimer(card, 'meditation', sources())).rejects.toThrow('already playing')
  })

  it("cancels another type's count-in", async () => {
    timerRunner.run.value = { activity_type: 'meditation', start_sound_at: NOW.getTime() + 5000 }
    await startCardTimer(card, 'yoga', sources())
    expect(timerRunner.cancel).toHaveBeenCalledTimes(1)
  })

  it('adds a type nobody has yet before it starts', async () => {
    await startCardTimer({ activity_types: ['cold_bath'] }, 'cold_bath', sources())
    expect(mocks.addActivityTypeDefinition).toHaveBeenCalledExactlyOnceWith({
      display_category: 'other',
      display_name: 'Cold Bath',
      name: 'cold_bath',
      separate_type: true,
    })
    expect(mocks.startActivity).toHaveBeenCalledExactlyOnceWith({ activity_type: 'cold_bath' })
  })
})

describe('logMoment', () => {
  it('logs the type now and tells which activity it became', async () => {
    expect(await logMoment('yoga', sources())).toEqual({ at: NOW, id: 'new', kind: 'logged' })
    expect(mocks.addActivity).toHaveBeenCalledExactlyOnceWith({
      activity_type: 'yoga',
      start_time: NOW.toISOString(),
    })
  })
})
