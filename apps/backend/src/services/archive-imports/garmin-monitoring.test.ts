import { describe, expect, test } from 'vitest'

import { encodeActivityFit, encodeMonitoringFit } from './__fixtures__/garmin-fit.ts'
import { expandTimestamp16, localDate, pushedSampleDate, readMonitoringFit } from './garmin-monitoring.ts'

const FIT_EPOCH_MS = 631_065_600_000

/** An instant whose FIT-epoch seconds end 16 s before a wrap of their low 16 bits. */
const nearWrap = (() => {
  const seconds = Math.floor((Date.parse('2026-09-01T00:00:00Z') - FIT_EPOCH_MS) / 1000)
  return new Date(FIT_EPOCH_MS + (seconds - (seconds & 0xffff) + 0xfff0) * 1000)
})()
const after = (seconds: number) => new Date(nearWrap.getTime() + seconds * 1000)

describe('expandTimestamp16', () => {
  test('adds the seconds since the last full timestamp', () => {
    expect(expandTimestamp16(0x1234_0010, 0x0020)).toBe(0x1234_0020)
    expect(expandTimestamp16(0x1234_0010, 0x0010)).toBe(0x1234_0010)
  })

  test('carries over a wrap of the 16 bits', () => {
    expect(expandTimestamp16(0x1234_fff0, 0x0005)).toBe(0x1235_0005)
    expect(expandTimestamp16(0x1234_ffff, 0x0000)).toBe(0x1235_0000)
  })
})

describe('readMonitoringFit', () => {
  test('reads heart rate, expanding 16-bit timestamps across a wrap, and stress without its no-data values', () => {
    const bytes = encodeMonitoringFit(nearWrap, {
      heartRates: [
        { time: nearWrap, value: 60 },
        { short: true, time: after(10), value: 62 },
        { short: true, time: after(30), value: 64 },
        { short: true, time: after(90), value: 0 },
        { short: true, time: after(150), value: 66 },
      ],
      stress: [
        { time: after(60), value: 25 },
        { time: after(240), value: -2 },
        { time: after(420), value: 0 },
      ],
    })

    expect(readMonitoringFit(bytes)?.samples).toEqual([
      { metric: 'heart_rate', time: nearWrap, value: 60 },
      { metric: 'heart_rate', time: after(10), value: 62 },
      { metric: 'heart_rate', time: after(30), value: 64 },
      { metric: 'heart_rate', time: after(150), value: 66 },
      { metric: 'stress_level', time: after(60), value: 25 },
      { metric: 'stress_level', time: after(420), value: 0 },
    ])
  })

  test('a 16-bit timestamp before any full one is left out', () => {
    const bytes = encodeMonitoringFit(nearWrap, {
      heartRates: [
        { short: true, time: nearWrap, value: 70 },
        { time: after(60), value: 72 },
      ],
    })

    expect(readMonitoringFit(bytes)?.samples).toEqual([{ metric: 'heart_rate', time: after(60), value: 72 }])
  })

  test('reads respiration and SpO2 readings', () => {
    const bytes = encodeMonitoringFit(nearWrap, {
      respiration: [
        { time: after(0), value: 14.5 },
        { time: after(60), value: 0 },
      ],
      spo2: [{ time: after(120), value: 96 }],
    })

    expect(readMonitoringFit(bytes)?.samples).toEqual([
      { metric: 'respiratory_rate', time: after(0), value: 14.5 },
      { metric: 'spo2', time: after(120), value: 96 },
    ])
  })

  test('accepts monitoringA and monitoringDaily files, and answers an empty one with no samples', () => {
    expect(readMonitoringFit(encodeMonitoringFit(nearWrap, { type: 'monitoringA' }))).toEqual({ samples: [] })
    expect(readMonitoringFit(encodeMonitoringFit(nearWrap, { type: 'monitoringDaily' }))).toEqual({
      samples: [],
    })
  })

  test('is null for an activity file, a Garmin-internal file type, and bytes that are not FIT', () => {
    expect(readMonitoringFit(encodeActivityFit({ start: nearWrap }))).toBeNull()
    expect(readMonitoringFit(encodeMonitoringFit(nearWrap, { type: 44 }))).toBeNull()
    expect(readMonitoringFit(new Uint8Array([1, 2, 3, 4]))).toBeNull()
  })
})

describe('localDate', () => {
  test('is the calendar date in the time zone', () => {
    const time = new Date('2026-09-01T22:30:00Z')
    expect(localDate(time, 'UTC')).toBe('2026-09-01')
    expect(localDate(time, 'Europe/Stockholm')).toBe('2026-09-02')
    expect(localDate(time, 'America/New_York')).toBe('2026-09-01')
  })
})

describe('pushedSampleDate', () => {
  test('is the date of a push summary carrying samples of the metric', () => {
    const dailies = {
      calendarDate: '2026-09-01',
      startTimeInSeconds: 1_788_220_800,
      timeOffsetHeartRateSamples: { '0': 60 },
    }
    expect(pushedSampleDate('heart_rate', dailies)).toBe('2026-09-01')
    expect(pushedSampleDate('heart_rate', { ...dailies, timeOffsetHeartRateSamples: {} })).toBeNull()
    expect(pushedSampleDate('stress_level', dailies)).toBeNull()
    expect(
      pushedSampleDate('stress_level', {
        startTimeInSeconds: Date.parse('2026-09-01T22:00:00Z') / 1000,
        startTimeOffsetInSeconds: 7200,
        timeOffsetStressLevelValues: { '0': 20 },
      }),
    ).toBe('2026-09-02')
  })
})
