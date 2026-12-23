import { describe, expect, it } from 'vitest'

import type { WithingsMeasureGroup } from './types.ts'

import { scaledValue, withingsMeasurePoints } from './process.ts'

const AT = 1766130000
const group = (
  measures: WithingsMeasureGroup['measures'],
  overrides: Partial<WithingsMeasureGroup> = {},
) => ({
  category: 1,
  date: AT,
  grpid: 1,
  measures,
  ...overrides,
})

describe('scaledValue', () => {
  it('multiplies by ten to the unit without float noise', () => {
    expect(scaledValue(72345, -3)).toBe(72.345)
    expect(scaledValue(1781, -3)).toBe(1.781)
    expect(scaledValue(373, -1)).toBe(37.3)
    expect(scaledValue(120, 0)).toBe(120)
    expect(scaledValue(7, 1)).toBe(70)
  })
})

describe('withingsMeasurePoints', () => {
  it('maps every read type to its metric in the unit Aurboda stores, at the group date', () => {
    const points = withingsMeasurePoints([
      group([
        { type: 1, unit: -3, value: 72345 },
        { type: 4, unit: -3, value: 1781 },
        { type: 5, unit: -3, value: 58100 },
        { type: 6, unit: -2, value: 1950 },
        { type: 77, unit: -3, value: 41200 },
        { type: 88, unit: -3, value: 3100 },
        { type: 9, unit: 0, value: 78 },
        { type: 10, unit: 0, value: 121 },
        { type: 11, unit: 0, value: 61 },
        { type: 12, unit: -1, value: 365 },
        { type: 54, unit: -1, value: 975 },
        { type: 123, unit: -1, value: 452 },
      ]),
    ])
    const time = new Date(AT * 1000)
    expect(points).toEqual(
      [
        ['weight', 72.345],
        ['height', 1.781],
        ['lean_body_mass', 58.1],
        ['body_fat', 19.5],
        ['body_water_mass', 41.2],
        ['bone_mass', 3.1],
        ['blood_pressure_diastolic', 78],
        ['blood_pressure_systolic', 121],
        ['heart_rate', 61],
        ['body_temperature', 36.5],
        ['spo2', 97.5],
        ['vo2_max', 45.2],
      ].map(([metric, value]) => ({ metric, source: 'withings', time, value })),
    )
  })

  it('reads type 71 as body temperature too', () => {
    expect(withingsMeasurePoints([group([{ type: 71, unit: -2, value: 3712 }])])).toEqual([
      { metric: 'body_temperature', source: 'withings', time: new Date(AT * 1000), value: 37.12 },
    ])
  })

  it('leaves out types it does not read, goals, and implausible values', () => {
    expect(
      withingsMeasurePoints([
        group([{ type: 8, unit: -3, value: 14000 }]),
        group([{ type: 1, unit: -3, value: 70000 }], { category: 2 }),
        group([
          { type: 54, unit: 0, value: 101 },
          { type: 6, unit: 0, value: 100 },
          { type: 1, unit: 0, value: 0 },
        ]),
      ]),
    ).toEqual([])
  })

  it.each([-11, -101, 11, 0.5, Number.NaN, Infinity])('leaves out a measure with the unit %s', (unit) => {
    expect(
      withingsMeasurePoints([
        group([
          { type: 1, unit, value: 72345 },
          { type: 11, unit: 0, value: 61 },
        ]),
      ]).map((point) => point.metric),
    ).toEqual(['heart_rate'])
  })

  it('leaves out a scaled value that is not finite', () => {
    expect(withingsMeasurePoints([group([{ type: 1, unit: 10, value: 1e300 * 1e8 }])])).toEqual([])
  })

  it.each([0, -1, 4102444800, 1e20, Number.NaN])('leaves out a group dated %s', (date) => {
    expect(withingsMeasurePoints([group([{ type: 11, unit: 0, value: 61 }], { date })])).toEqual([])
  })

  it('keeps a group dated just before the year 2100', () => {
    const [point] = withingsMeasurePoints([group([{ type: 11, unit: 0, value: 61 }], { date: 4102444799 })])
    expect(point.time).toEqual(new Date('2099-12-31T23:59:59Z'))
  })
})
