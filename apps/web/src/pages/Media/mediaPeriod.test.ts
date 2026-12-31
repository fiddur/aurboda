import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { describe, expect, test } from 'vitest'

import {
  keptMediaPeriod,
  type MediaPeriod,
  periodFromQuery,
  periodLabel,
  periodQuery,
  reachesToday,
  shiftPeriod,
  windowOf,
} from './mediaPeriod'

const now = new Date(2026, 11, 16, 15, 30)
const local = (y: number, m: number, d: number) => new Date(y, m - 1, d)

describe('windowOf', () => {
  test('a preset of N days is the last N local days including today', () => {
    expect(windowOf({ preset: '7d' }, now)).toEqual({ end: local(2026, 12, 17), start: local(2026, 12, 10) })
    expect(windowOf({ preset: '30d' }, now)).toEqual({ end: local(2026, 12, 17), start: local(2026, 11, 17) })
    expect(windowOf({ preset: '90d' }, now)).toEqual({ end: local(2026, 12, 17), start: local(2026, 9, 18) })
  })

  test('12 months starts on the same date a year ago', () => {
    expect(windowOf({ preset: '12m' }, now)).toEqual({ end: local(2026, 12, 17), start: local(2025, 12, 16) })
  })

  test('all time starts at the epoch', () => {
    expect(windowOf({ preset: 'all' }, now)).toEqual({
      end: local(2026, 12, 17),
      start: new Date('1970-01-01T00:00:00Z'),
    })
  })

  test('a custom range includes its last day', () => {
    expect(windowOf({ from: '2026-03-01', to: '2026-03-31' }, now)).toEqual({
      end: local(2026, 4, 1),
      start: local(2026, 3, 1),
    })
  })

  test('a custom range ending before it starts has no window', () => {
    expect(windowOf({ from: '2026-04-02', to: '2026-04-01' }, now)).toBeNull()
  })

  test('a one-day custom range is that day', () => {
    expect(windowOf({ from: '2026-04-01', to: '2026-04-01' }, now)).toEqual({
      end: local(2026, 4, 2),
      start: local(2026, 4, 1),
    })
  })
})

describe('query round trip', () => {
  test('reads the default when nothing is given', () => {
    expect(periodFromQuery({})).toEqual({ preset: '12m' })
  })

  test('reads a preset and ignores an unknown one', () => {
    expect(periodFromQuery({ period: '30d' })).toEqual({ preset: '30d' })
    expect(periodFromQuery({ period: '5y' })).toEqual({ preset: '12m' })
  })

  test('reads explicit dates over a preset, and only valid ones', () => {
    expect(periodFromQuery({ from: '2026-01-01', period: '7d', to: '2026-01-31' })).toEqual({
      from: '2026-01-01',
      to: '2026-01-31',
    })
    expect(periodFromQuery({ from: '2026-02-30', to: '2026-03-01' })).toEqual({ preset: '12m' })
    expect(periodFromQuery({ from: '2026-01-01' })).toEqual({ preset: '12m' })
  })

  test.each<MediaPeriod>([
    { preset: '7d' },
    { preset: '12m' },
    { preset: 'all' },
    { from: '2026-01-01', to: '2026-01-31' },
  ])('%o survives the URL', (period) => {
    const query = periodQuery(period)
    const defined = Object.fromEntries(Object.entries(query).filter(([, v]) => v !== undefined))
    expect(periodFromQuery(defined)).toEqual(period)
  })

  test('the default preset leaves the URL clean and clears dates', () => {
    expect(periodQuery({ preset: '12m' })).toEqual({ from: undefined, period: undefined, to: undefined })
  })
})

describe('shiftPeriod', () => {
  test('steps a preset back by its own length', () => {
    expect(shiftPeriod({ preset: '7d' }, -1, now)).toEqual({ from: '2026-12-03', to: '2026-12-09' })
    expect(shiftPeriod({ preset: '12m' }, -1, now)).toEqual({ from: '2024-12-15', to: '2025-12-15' })
  })

  test('steps a range forward by its own length', () => {
    expect(shiftPeriod({ from: '2026-03-01', to: '2026-03-10' }, 1, now)).toEqual({
      from: '2026-03-11',
      to: '2026-03-20',
    })
  })

  test('a later window is pulled back to end today', () => {
    expect(shiftPeriod({ from: '2026-12-01', to: '2026-12-10' }, 1, now)).toEqual({
      from: '2026-12-07',
      to: '2026-12-16',
    })
  })

  test('leaves all time and an invalid range alone', () => {
    expect(shiftPeriod({ preset: 'all' }, -1, now)).toEqual({ preset: 'all' })
    const invalid = { from: '2026-05-01', to: '2026-04-01' }
    expect(shiftPeriod(invalid, -1, now)).toBe(invalid)
  })
})

describe('reachesToday', () => {
  test('is true for presets and ranges ending today or later', () => {
    expect(reachesToday({ preset: '30d' }, now)).toBe(true)
    expect(reachesToday({ from: '2026-12-01', to: '2026-12-16' }, now)).toBe(true)
  })

  test('is false for a range ending before today', () => {
    expect(reachesToday({ from: '2026-12-01', to: '2026-12-15' }, now)).toBe(false)
  })
})

describe('periodLabel', () => {
  test('shows the window with its last day inclusive', () => {
    expect(periodLabel({ preset: '12m' }, now)).toBe('16 Dec 2025 – 16 Dec 2026')
    expect(periodLabel({ from: '2026-03-01', to: '2026-03-31' }, now)).toBe('1 Mar 2026 – 31 Mar 2026')
  })

  test('names all time and leaves an invalid range blank', () => {
    expect(periodLabel({ preset: 'all' }, now)).toBe('All time')
    expect(periodLabel({ from: '2026-05-01', to: '2026-04-01' }, now)).toBe('')
  })
})

// DST needs a non-UTC zone, and the worker-shared process.env.TZ is off limits (#1014), so the module
// runs in a child Node process with its own TZ.
describe('across daylight saving time', () => {
  test('presets and steps stay on local midnight', { timeout: 20_000 }, () => {
    const moduleUrl = new URL('./mediaPeriod.ts', import.meta.url).href
    const script = `
      const { shiftPeriod, windowOf } = await import(${JSON.stringify(moduleUrl)})
      const now = new Date('2026-03-31T12:00:00+02:00')
      const show = (w) => [w.start.toISOString(), w.end.toISOString()]
      console.log(JSON.stringify([
        show(windowOf({ preset: '7d' }, now)),
        shiftPeriod({ preset: '7d' }, -1, now),
        show(windowOf({ from: '2026-10-25', to: '2026-10-25' }, now)),
      ]))
    `
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: fileURLToPath(new URL('.', import.meta.url)),
      env: { PATH: process.env.PATH, TZ: 'Europe/Stockholm' },
    })
    expect(JSON.parse(out.toString())).toEqual([
      ['2026-03-24T23:00:00.000Z', '2026-03-31T22:00:00.000Z'],
      { from: '2026-03-18', to: '2026-03-24' },
      ['2026-10-24T22:00:00.000Z', '2026-10-25T23:00:00.000Z'],
    ])
  })
})

describe('keptMediaPeriod', () => {
  test('lets the last window of a preset stand in for today’s, with what else tells the queries apart', () => {
    expect(keptMediaPeriod({ preset: '12m' }, 'artist', 'Air')).toEqual({
      kept_as: ['media-summary', '12m', 'artist', 'Air'],
    })
  })

  test('keeps chosen dates as they are', () => {
    expect(keptMediaPeriod({ from: '2026-01-01', to: '2026-01-31' })).toEqual({})
  })
})
