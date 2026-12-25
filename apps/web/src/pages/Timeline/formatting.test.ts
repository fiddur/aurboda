import { describe, expect, it } from 'vitest'

import type { Activity } from '../../state/api'

import {
  escapeHtml,
  safeCssColor,
  formatDuration,
  formatExerciseType,
  formatTime,
  formatTimelineTick,
  getExerciseTypeName,
} from './formatting'

describe('formatTime', () => {
  it('formats date as HH:mm', () => {
    expect(formatTime(new Date('2026-01-01T08:05:00'))).toBe('08:05')
  })

  it('formats midnight', () => {
    expect(formatTime(new Date('2026-01-01T00:00:00'))).toBe('00:00')
  })
})

describe('formatTimelineTick', () => {
  it('uses a 24-hour clock for times of day', () => {
    expect(formatTimelineTick(new Date('2026-01-05T09:00:00'))).toBe('09:00')
    expect(formatTimelineTick(new Date('2026-01-05T21:30:00'))).toBe('21:30')
  })

  it('shows seconds only when the tick has them', () => {
    expect(formatTimelineTick(new Date('2026-01-05T09:00:30'))).toBe('09:00:30')
  })

  it('labels midnight with day and month', () => {
    expect(formatTimelineTick(new Date('2026-01-05T00:00:00'))).toBe('5 Jan')
  })

  it('labels month and year starts', () => {
    expect(formatTimelineTick(new Date('2026-03-01T00:00:00'))).toBe('Mar')
    expect(formatTimelineTick(new Date('2026-01-01T00:00:00'))).toBe('2026')
  })
})

describe('formatDuration', () => {
  const base = new Date('2026-01-01T08:00:00Z')

  it('formats minutes only for < 1 hour', () => {
    expect(formatDuration(base, new Date('2026-01-01T08:30:00Z'))).toBe('30m')
  })

  it('formats hours only for exact hours', () => {
    expect(formatDuration(base, new Date('2026-01-01T10:00:00Z'))).toBe('2h')
  })

  it('formats hours and minutes', () => {
    expect(formatDuration(base, new Date('2026-01-01T09:15:00Z'))).toBe('1h 15m')
  })

  it('handles zero duration', () => {
    expect(formatDuration(base, base)).toBe('0m')
  })
})

describe('formatExerciseType', () => {
  it('replaces underscores with spaces', () => {
    expect(formatExerciseType('indoor_cycling')).toBe('indoor cycling')
  })

  it('handles no underscores', () => {
    expect(formatExerciseType('Running')).toBe('Running')
  })
})

describe('getExerciseTypeName', () => {
  it('returns title when activity_type is generic exercise', () => {
    const activity = { activity_type: 'exercise', title: 'Morning Run' } as Activity
    expect(getExerciseTypeName(activity)).toBe('Morning Run')
  })

  it('returns Workout when activity_type is generic exercise and no title', () => {
    const activity = { activity_type: 'exercise' } as Activity
    expect(getExerciseTypeName(activity)).toBe('Workout')
  })

  it('formats specific activity_type', () => {
    const activity = { activity_type: 'indoor_cycling' } as Activity
    expect(getExerciseTypeName(activity)).toBe('indoor cycling')
  })
})

describe('escapeHtml', () => {
  it('escapes ampersands', () => {
    expect(escapeHtml('a & b')).toBe('a &amp; b')
  })

  it('escapes angle brackets', () => {
    expect(escapeHtml('<script>')).toBe('&lt;script&gt;')
  })

  it('escapes quotes', () => {
    expect(escapeHtml('"hello"')).toBe('&quot;hello&quot;')
    expect(escapeHtml("it's")).toBe('it&#39;s')
  })

  it('handles combined special characters', () => {
    expect(escapeHtml('<a href="x">&</a>')).toBe('&lt;a href=&quot;x&quot;&gt;&amp;&lt;/a&gt;')
  })

  it('returns plain strings unchanged', () => {
    expect(escapeHtml('hello world')).toBe('hello world')
  })
})

describe('safeCssColor', () => {
  it.each([
    '#abc',
    '#22c55e',
    '#aabbccdd',
    'rgb(1, 2, 3)',
    'rgba(1, 2, 3, 0.5)',
    'hsl(120 50% 50% / 0.5)',
    'var(--gray-400)',
    'red',
  ])('keeps the colour %s', (color) => {
    expect(safeCssColor(color)).toBe(color)
  })

  it.each(['', '#abcde', 'red;background:url(x)', '"><img>', 'expression(1)', 'url(x)', 'rgb(1,2,3);x:y'])(
    'turns %j into transparent',
    (color) => {
      expect(safeCssColor(color)).toBe('transparent')
    },
  )
})
