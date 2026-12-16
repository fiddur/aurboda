import type { GoalHistoryDay, GoalProgress, GoalStreakEntry } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import {
  dueStreakSlot,
  nudgeGoals,
  previousBestStreak,
  type StreakNudgeGoal,
  streakAmountText,
  streakMilestoneDedupeKey,
  streakMilestoneText,
  streakNudgeDedupeKey,
  streakNudgeText,
} from './goal-streak-nudges.ts'

const times = { last_call: '18:00', morning: '07:00' }

describe('dueStreakSlot', () => {
  test('none before the morning time', () => {
    expect(dueStreakSlot(times, 'UTC', new Date('2026-05-04T06:55:00Z'))).toBeNull()
  })

  test('the morning slot from its time for three hours', () => {
    expect(dueStreakSlot(times, 'UTC', new Date('2026-05-04T07:00:00Z'))).toEqual({
      day: '2026-05-04',
      slot: 'morning',
    })
    expect(dueStreakSlot(times, 'UTC', new Date('2026-05-04T09:59:00Z'))?.slot).toBe('morning')
    expect(dueStreakSlot(times, 'UTC', new Date('2026-05-04T10:00:00Z'))).toBeNull()
  })

  test('the last call in its window', () => {
    expect(dueStreakSlot(times, 'UTC', new Date('2026-05-04T19:30:00Z'))).toEqual({
      day: '2026-05-04',
      slot: 'last_call',
    })
    expect(dueStreakSlot(times, 'UTC', new Date('2026-05-04T21:00:00Z'))).toBeNull()
  })

  test('the later slot when both times passed inside the window', () => {
    const close = { last_call: '08:00', morning: '07:00' }
    expect(dueStreakSlot(close, 'UTC', new Date('2026-05-04T07:30:00Z'))?.slot).toBe('morning')
    expect(dueStreakSlot(close, 'UTC', new Date('2026-05-04T08:30:00Z'))?.slot).toBe('last_call')
  })

  test('a null time never comes', () => {
    const noMorning = { last_call: '18:00', morning: null }
    expect(dueStreakSlot(noMorning, 'UTC', new Date('2026-05-04T07:30:00Z'))).toBeNull()
    expect(
      dueStreakSlot({ last_call: null, morning: null }, 'UTC', new Date('2026-05-04T18:30:00Z')),
    ).toBeNull()
  })

  test('reads the time and the day in the user’s zone', () => {
    expect(dueStreakSlot(times, 'Europe/Stockholm', new Date('2026-05-04T05:10:00Z'))).toEqual({
      day: '2026-05-04',
      slot: 'morning',
    })
    expect(dueStreakSlot(times, 'America/New_York', new Date('2026-05-05T00:30:00Z'))).toEqual({
      day: '2026-05-04',
      slot: 'last_call',
    })
  })
})

const zoneGoal: GoalProgress = {
  current: 4500,
  goal_type: 'metric',
  id: 'a0000003-0000-4000-8000-000000000003',
  losing_tomorrow: 540,
  metric: 'hr_zone_2_sec',
  min: 6480,
  unit: 'sec',
  window: '1w',
}

const stepsGoal: GoalProgress = {
  current: 60000,
  goal_type: 'metric',
  id: 'a0000001-0000-4000-8000-000000000001',
  losing_tomorrow: 9000,
  metric: 'steps',
  min: 70000,
  unit: 'count',
  window: '1w',
}

describe('nudgeGoals', () => {
  const entry = (id: string, completed_days: number, state: 'open' | 'locked' | 'on_target') =>
    ({ completed_days, id, streak: { days: completed_days + 1, state } }) as GoalStreakEntry

  test('open streaks with at least three finished days, in goal order', () => {
    const streaks = [entry(zoneGoal.id, 3, 'open'), entry(stepsGoal.id, 10, 'open')]
    expect(nudgeGoals([stepsGoal, zoneGoal], streaks).map((g) => g.progress.id)).toEqual([
      stepsGoal.id,
      zoneGoal.id,
    ])
  })

  test('leaves out short runs, other states and goals without a streak', () => {
    const streaks: GoalStreakEntry[] = [entry(zoneGoal.id, 2, 'open'), entry(stepsGoal.id, 10, 'locked')]
    expect(nudgeGoals([stepsGoal, zoneGoal], streaks)).toEqual([])
    expect(nudgeGoals([zoneGoal], [{ completed_days: 5, id: zoneGoal.id }])).toEqual([])
    expect(nudgeGoals([zoneGoal], [entry(zoneGoal.id, 5, 'on_target')])).toEqual([])
  })
})

describe('streakAmountText', () => {
  test('minutes, rounded up', () => {
    expect(streakAmountText(zoneGoal, 1961)).toBe('33 more minutes')
    expect(streakAmountText(zoneGoal, 30)).toBe('1 more minute')
    expect(streakAmountText(zoneGoal, 3900)).toBe('1h 5m more')
  })

  test('counts with thousands separators, steps named', () => {
    expect(streakAmountText(stepsGoal, 4141.2)).toBe('4,142 more steps')
    expect(streakAmountText({ ...stepsGoal, metric: 'floors_climbed' }, 3)).toBe('3 more')
  })

  test('metres as kilometres, rounded up to a tenth', () => {
    expect(streakAmountText({ ...stepsGoal, metric: 'distance', unit: 'm' }, 2310)).toBe('2.4 km more')
  })

  test('another unit is named after the number', () => {
    expect(streakAmountText({ ...stepsGoal, metric: 'calories_active', unit: 'kcal' }, 1200.5)).toBe(
      '1,201 kcal more',
    )
  })

  test('a measure goal by its measure', () => {
    const volume: GoalProgress = {
      activity_type: 'strength',
      activity_type_name: 'Strength',
      aggregation: 'sum',
      current: 1000,
      goal_type: 'measure',
      id: 'a0000004-0000-4000-8000-000000000004',
      losing_tomorrow: 0,
      measure: 'volume',
      min: 5000,
      unit: 'kg',
      window: '1w',
    }
    expect(streakAmountText(volume, 639.2)).toBe('640 kg more')
  })
})

const nudge = (
  progress: GoalProgress,
  completed_days: number,
  needed_today?: number,
  best?: number,
): StreakNudgeGoal => ({
  completed_days,
  progress,
  streak: {
    days: completed_days + 1,
    ...(needed_today !== undefined ? { needed_today } : {}),
    state: 'open',
  },
  ...(best !== undefined ? { best } : {}),
})

describe('streakNudgeText', () => {
  test('morning, one goal with an amount', () => {
    expect(streakNudgeText([nudge(zoneGoal, 10, 1961)], 'morning')).toEqual({
      body: 'On target 10 days in a row.',
      title: 'Zone 2: 33 more minutes today for an 11-day streak',
    })
  })

  test('morning, one goal without an amount', () => {
    expect(streakNudgeText([nudge(zoneGoal, 10)], 'morning').title).toBe(
      'Zone 2: back on target today for an 11-day streak',
    )
    expect(streakNudgeText([nudge(zoneGoal, 4)], 'morning').title).toBe(
      'Zone 2: back on target today for a 5-day streak',
    )
  })

  test('morning body with the best', () => {
    const body = (best: number) => streakNudgeText([nudge(zoneGoal, 10, 1961, best)], 'morning').body
    expect(body(15)).toBe('On target 10 days in a row. Best: 15.')
    expect(body(11)).toBe('On target 10 days in a row. Today ties your best of 11.')
    expect(body(10)).toBe('On target 10 days in a row. Today makes it your longest.')
  })

  test('the longest only on the first morning past the best, not every morning after', () => {
    const body = (best: number) => streakNudgeText([nudge(zoneGoal, 10, 1961, best)], 'morning').body
    expect(body(9)).toBe('On target 10 days in a row.')
    expect(body(3)).toBe('On target 10 days in a row.')
  })

  test('morning, several goals', () => {
    expect(streakNudgeText([nudge(zoneGoal, 10, 1961), nudge(stepsGoal, 4)], 'morning')).toEqual({
      body: 'Zone 2: 33 more minutes for day 11\nSteps: back on target for day 5',
      title: '2 streaks to keep today',
    })
  })

  test('last call, one goal', () => {
    expect(streakNudgeText([nudge(zoneGoal, 10, 1260, 15)], 'last_call')).toEqual({
      body: 'On target 10 days in a row.',
      title: 'Zone 2: 21 more minutes before midnight for day 11',
    })
    expect(streakNudgeText([nudge(zoneGoal, 10)], 'last_call').title).toBe(
      'Zone 2: back on target before midnight for day 11',
    )
  })

  test('a muscle-group goal is titled by the group and rounds the fractional sets up', () => {
    const chest: GoalProgress = {
      activity_type: 'strength_training',
      activity_type_name: 'Strength Training',
      aggregation: 'sum',
      current: 7.5,
      filter_field: 'sets.exercise.muscle_group',
      filter_value: 'chest',
      goal_type: 'measure',
      id: 'a0000006-0000-4000-8000-000000000006',
      losing_tomorrow: 0,
      measure: 'set_count',
      min: 10,
      unit: '',
      window: '7d',
    }
    expect(streakNudgeText([nudge(chest, 3, 2.5)], 'morning').title).toBe(
      'Chest · Sets: 3 more today for a 4-day streak',
    )
  })

  test('a milestone reached yesterday is told in the nudge', () => {
    const atSeven = (milestone: StreakNudgeGoal['milestone'], best?: number): StreakNudgeGoal => ({
      ...nudge(zoneGoal, 7, 660, best),
      milestone,
    })
    expect(streakNudgeText([atSeven({ new_best: false, previous_best: 15 }, 15)], 'morning')).toEqual({
      body: '11 more minutes today for an 8-day streak. Best: 15.',
      title: 'Zone 2: 7 days on target in a row',
    })
    expect(streakNudgeText([atSeven({ new_best: true, previous_best: 6 }, 6)], 'morning')).toEqual({
      body: '11 more minutes today for an 8-day streak. Your previous best was 6.',
      title: 'Zone 2: 7 days on target in a row, a new best',
    })
    expect(streakNudgeText([atSeven({ new_best: false })], 'last_call')).toEqual({
      body: '11 more minutes before midnight for day 8.',
      title: 'Zone 2: 7 days on target in a row',
    })
    expect(streakNudgeText([{ ...nudge(zoneGoal, 7), milestone: { new_best: false } }], 'morning').body).toBe(
      'Back on target today for an 8-day streak.',
    )
  })

  test('several goals, one at a milestone', () => {
    const atSeven: StreakNudgeGoal = {
      ...nudge(zoneGoal, 7, 660),
      milestone: { new_best: true, previous_best: 6 },
    }
    expect(streakNudgeText([atSeven, nudge(stepsGoal, 4)], 'morning').body).toBe(
      'Zone 2: 7 days in a row, a new best. 11 more minutes for day 8\nSteps: back on target for day 5',
    )
  })

  test('last call, several goals', () => {
    expect(streakNudgeText([nudge(zoneGoal, 10, 1260), nudge(stepsGoal, 4, 4141)], 'last_call')).toEqual({
      body: 'Zone 2: 21 more minutes for day 11\nSteps: 4,141 more steps for day 5',
      title: '2 streaks still open today',
    })
  })
})

describe('streakMilestoneText', () => {
  test('a milestone, with the best ahead or none', () => {
    expect(streakMilestoneText('Zone 2', 14, 15, false)).toEqual({
      body: 'One more day ties your best of 15.',
      title: 'Zone 2: 14 days on target in a row',
    })
    expect(streakMilestoneText('Zone 2', 14, 30, false)).toEqual({
      body: 'Best: 30.',
      title: 'Zone 2: 14 days on target in a row',
    })
    expect(streakMilestoneText('Zone 2', 14, 10, false)).toEqual({
      title: 'Zone 2: 14 days on target in a row',
    })
    expect(streakMilestoneText('Zone 2', 14, undefined, false)).toEqual({
      title: 'Zone 2: 14 days on target in a row',
    })
  })

  test('a new best', () => {
    expect(streakMilestoneText('Zone 2', 16, 15, true)).toEqual({
      body: 'Your previous best was 15.',
      title: 'Zone 2: 16 days on target in a row, a new best',
    })
  })
})

const history = (statuses: string, partialToday = true): GoalHistoryDay[] => {
  const days: GoalHistoryDay[] = [...statuses].map((c, i) => ({
    date: `2026-04-${String(i + 1).padStart(2, '0')}`,
    partial: false,
    status: c === 'm' ? 'met' : 'below',
    value: 0,
  }))
  if (partialToday) days.push({ date: '2026-04-30', partial: true, status: 'met', value: 0 })
  return days
}

describe('previousBestStreak', () => {
  test('the longest run before the current one', () => {
    expect(previousBestStreak(history('mmmbmmmmmbmmm'), 3)).toBe(5)
  })

  test('the current run is left out even when it is the longest', () => {
    expect(previousBestStreak(history('mmbmmmmmm'), 6)).toBe(2)
  })

  test('a partial today is ignored', () => {
    expect(previousBestStreak(history('mmmmb', true), 0)).toBe(4)
    expect(previousBestStreak(history('mmmmb', false), 0)).toBe(4)
  })

  test('no earlier run is 0', () => {
    expect(previousBestStreak(history('bmmm'), 3)).toBe(0)
    expect(previousBestStreak(history('mmm'), 3)).toBe(0)
    expect(previousBestStreak([], 0)).toBe(0)
  })
})

describe('dedupe keys', () => {
  test('one per day and slot, one per goal and day for a milestone', () => {
    expect(streakNudgeDedupeKey('2026-05-04', 'morning')).toBe('goal_streak:2026-05-04:morning')
    expect(streakNudgeDedupeKey('2026-05-04', 'last_call')).toBe('goal_streak:2026-05-04:last_call')
    expect(streakMilestoneDedupeKey('g1', '2026-05-03')).toBe('goal_streak:milestone:g1:2026-05-03')
  })
})
