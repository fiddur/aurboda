import { describe, expect, it } from 'vitest'

import {
  compositeBreakdown,
  compositeLevels,
  compositeReadings,
  improvementLevels,
  improvementSeries,
  type Reading,
} from './challenge-improvement.ts'

const start = new Date('2026-06-01T00:00:00Z')
const end = new Date('2026-06-15T00:00:00Z')

const reading = (time: string, value: number): Reading => ({ time: new Date(time), value })
const day = (time: Date): string => time.toISOString().slice(0, 10)

const series = (readings: Reading[], over: Partial<Parameters<typeof improvementSeries>[0]> = {}) =>
  improvementSeries({
    better: 'higher',
    bucketOf: (time) => `${day(time)}T00:00:00.000Z`,
    dayOf: day,
    end,
    level: 'latest',
    readings,
    start,
    ...over,
  })

const none = { baseline: null, buckets: [], current: null, total: 0 }

describe('improvementSeries', () => {
  it('measures from the latest reading before the start', () => {
    expect(
      series([
        reading('2026-04-01T08:00:00Z', 40),
        reading('2026-05-20T08:00:00Z', 50),
        reading('2026-06-02T08:00:00Z', 55),
        reading('2026-06-05T08:00:00Z', 60),
      ]),
    ).toEqual({
      baseline: 50,
      buckets: [
        { bucket_start: '2026-06-02T00:00:00.000Z', value: 10 },
        { bucket_start: '2026-06-05T00:00:00.000Z', value: 10 },
      ],
      current: 60,
      total: 20,
    })
  })

  it('measures a record from the best before the start, and never below it', () => {
    expect(
      series(
        [
          reading('2026-04-01T08:00:00Z', 20),
          reading('2026-05-20T08:00:00Z', 15),
          reading('2026-06-02T08:00:00Z', 18),
          reading('2026-06-05T08:00:00Z', 25),
          reading('2026-06-07T08:00:00Z', 22),
        ],
        { level: 'best' },
      ),
    ).toEqual({
      baseline: 20,
      buckets: [
        { bucket_start: '2026-06-02T00:00:00.000Z', value: 0 },
        { bucket_start: '2026-06-05T00:00:00.000Z', value: 25 },
        { bucket_start: '2026-06-07T00:00:00.000Z', value: 0 },
      ],
      current: 25,
      total: 25,
    })
  })

  it('leaves out a reading older than 90 days', () => {
    expect(series([reading('2026-03-02T00:00:00Z', 40)])).toEqual(none)
    expect(series([reading('2026-03-03T00:00:00Z', 40)])).toMatchObject({ baseline: 40, total: 0 })
  })

  it('has a baseline but no gain with nothing after the start', () => {
    expect(series([reading('2026-05-20T08:00:00Z', 50)])).toEqual({
      baseline: 50,
      buckets: [],
      current: 50,
      total: 0,
    })
  })

  it('without a reading before the start, takes the level at the end of the first day that has one', () => {
    expect(
      series([
        reading('2026-06-04T08:00:00Z', 50),
        reading('2026-06-04T18:00:00Z', 60),
        reading('2026-06-06T08:00:00Z', 66),
      ]),
    ).toEqual({
      baseline: 60,
      buckets: [{ bucket_start: '2026-06-06T00:00:00.000Z', value: 10 }],
      current: 66,
      total: 10,
    })
    expect(
      series([reading('2026-06-04T08:00:00Z', 12), reading('2026-06-04T09:00:00Z', 9)], { level: 'best' }),
    ).toEqual({ baseline: 12, buckets: [], current: 12, total: 0 })
  })

  it('counts a workout on the first day when there is a baseline before it', () => {
    expect(
      series([reading('2026-05-31T23:59:59.999Z', 50), reading('2026-06-01T00:00:00Z', 60)]),
    ).toMatchObject({ baseline: 50, total: 20 })
  })

  it('has no score without a reading above 0', () => {
    expect(series([])).toEqual(none)
    expect(series([reading('2026-05-20T08:00:00Z', 0)])).toEqual(none)
    expect(
      series([
        reading('2026-05-20T08:00:00Z', 0),
        reading('2026-06-02T08:00:00Z', 0),
        reading('2026-06-03T08:00:00Z', 10),
        reading('2026-06-04T08:00:00Z', 11),
      ]),
    ).toMatchObject({ baseline: 10, total: 10 })
  })

  it('goes below 0 with a level that falls', () => {
    expect(
      series([
        reading('2026-05-20T08:00:00Z', 50),
        reading('2026-06-02T08:00:00Z', 55),
        reading('2026-06-03T08:00:00Z', 48),
      ]),
    ).toEqual({
      baseline: 50,
      buckets: [
        { bucket_start: '2026-06-02T00:00:00.000Z', value: 10 },
        { bucket_start: '2026-06-03T00:00:00.000Z', value: -14 },
      ],
      current: 48,
      total: -4,
    })
  })

  it('counts lower as better when it is', () => {
    expect(
      series(
        [
          reading('2026-05-20T08:00:00Z', 1500),
          reading('2026-06-02T08:00:00Z', 1350),
          reading('2026-06-03T08:00:00Z', 1400),
        ],
        { better: 'lower', level: 'best' },
      ),
    ).toMatchObject({ baseline: 1500, current: 1350, total: 10 })
  })

  it('puts the readings of one bucket together, in a bucket that begins before the start too', () => {
    const week = () => '2026-05-25T00:00:00.000Z'
    expect(
      series(
        [
          reading('2026-05-20T08:00:00Z', 50),
          reading('2026-06-03T08:00:00Z', 60),
          reading('2026-06-02T08:00:00Z', 55),
        ],
        { bucketOf: week },
      ).buckets,
    ).toEqual([{ bucket_start: week(), value: 20 }])
  })

  it('includes the start and leaves out the end', () => {
    expect(
      series([
        reading('2026-05-20T08:00:00Z', 50),
        reading('2026-06-01T00:00:00Z', 55),
        reading('2026-06-15T00:00:00Z', 100),
      ]),
    ).toMatchObject({ baseline: 50, current: 55, total: 10 })
  })

  it('gives buckets that add up to the total, rounded to 2 decimals', () => {
    const { buckets, total } = series([
      reading('2026-05-20T08:00:00Z', 62),
      reading('2026-06-02T08:00:00Z', 63),
      reading('2026-06-03T08:00:00Z', 65),
      reading('2026-06-04T08:00:00Z', 71),
    ])
    expect(total).toBe(14.52)
    expect(buckets.map((b) => b.value)).toEqual([1.61, 3.23, 9.68])
  })
})

describe('compositeReadings', () => {
  const at = (d: string) => `${d}T23:59:59.999Z`

  it('means the groups scored on the last day before the start, and only them', () => {
    const chest = [
      reading(at('2026-05-30'), 60),
      reading(at('2026-05-31'), 62),
      reading(at('2026-06-02'), 70),
    ]
    const back = [reading(at('2026-05-30'), 50), reading(at('2026-05-31'), 58)]
    const biceps = [reading(at('2026-06-02'), 10)]
    expect(compositeReadings([chest, back, biceps, []], start)).toEqual([
      reading(at('2026-05-31'), 60),
      reading(at('2026-06-02'), 64),
    ])
  })

  it('without one before the start, takes the groups of the first day', () => {
    const chest = [reading(at('2026-06-03'), 60), reading(at('2026-06-04'), 66)]
    const biceps = [reading(at('2026-06-04'), 10)]
    expect(compositeReadings([chest, biceps], start)).toEqual([
      reading(at('2026-06-03'), 60),
      reading(at('2026-06-04'), 66),
    ])
  })

  it('is empty without a reading, one older than 90 days included', () => {
    expect(compositeReadings([[], []], start)).toEqual([])
    expect(compositeReadings([[reading(at('2026-02-01'), 60)]], start)).toEqual([])
  })
})

describe('compositeBreakdown', () => {
  const window = { end, start }

  it('has the start value of the groups in the mean, and what every group has now', () => {
    const parts = [
      { id: 'chest', readings: [reading('2026-05-30T12:00:00Z', 60), reading('2026-06-02T12:00:00Z', 70)] },
      { id: 'back', readings: [reading('2026-05-30T12:00:00Z', 50), reading('2026-06-20T12:00:00Z', 90)] },
      { id: 'biceps', readings: [reading('2026-06-02T12:00:00Z', 10)] },
      { id: 'glutes', readings: [] },
    ]
    expect(compositeBreakdown(parts, window)).toEqual([
      { baseline: 60, current: 70, id: 'chest' },
      { baseline: 50, current: 50, id: 'back' },
      { baseline: null, current: 10, id: 'biceps' },
      { baseline: null, current: null, id: 'glutes' },
    ])
  })

  it('is empty-handed without a reading', () => {
    expect(compositeBreakdown([{ id: 'chest', readings: [] }], window)).toEqual([
      { baseline: null, current: null, id: 'chest' },
    ])
  })
})

describe('improvementLevels', () => {
  const levels = (readings: Reading[], level: 'best' | 'latest' = 'best') =>
    improvementLevels({ better: 'higher', dayOf: day, end, level, readings, start })

  it('is the start value and each value after it that differs from the one before', () => {
    const readings = [
      reading('2026-05-20T08:00:00Z', 20),
      reading('2026-06-02T08:00:00Z', 18),
      reading('2026-06-05T08:00:00Z', 25),
      reading('2026-06-07T08:00:00Z', 22),
    ]
    expect(levels(readings)).toEqual([
      { at: start, value: 20 },
      { at: new Date('2026-06-05T08:00:00Z'), value: 25 },
    ])
    expect(levels(readings, 'latest').map(({ value }) => value)).toEqual([20, 18, 25, 22])
  })

  it('starts at the last reading of the first day without one before the start', () => {
    expect(
      levels([
        reading('2026-06-04T08:00:00Z', 50),
        reading('2026-06-04T18:00:00Z', 60),
        reading('2026-06-06T08:00:00Z', 66),
      ]),
    ).toEqual([
      { at: new Date('2026-06-04T18:00:00Z'), value: 60 },
      { at: new Date('2026-06-06T08:00:00Z'), value: 66 },
    ])
  })

  it('is empty without a start value', () => {
    expect(levels([])).toEqual([])
  })
})

describe('compositeLevels', () => {
  it('has the groups in the mean, from the day it is measured from', () => {
    const parts = [
      {
        id: 'chest',
        readings: [
          reading('2026-05-20T12:00:00Z', 55),
          reading('2026-05-30T12:00:00Z', 60),
          reading('2026-06-02T12:00:00Z', 70),
          reading('2026-06-03T12:00:00Z', 70),
          reading('2026-06-20T12:00:00Z', 90),
        ],
      },
      { id: 'biceps', readings: [reading('2026-06-02T12:00:00Z', 10)] },
      { id: 'glutes', readings: [] },
    ]
    expect(compositeLevels(parts, { end, start })).toEqual([
      {
        id: 'chest',
        levels: [
          { at: new Date('2026-05-30T12:00:00Z'), value: 60 },
          { at: new Date('2026-06-02T12:00:00Z'), value: 70 },
        ],
      },
    ])
    expect(compositeLevels([], { end, start })).toEqual([])
  })
})
