import { describe, expect, it } from 'vitest'

import { healthConnectEventActivity, mindfulnessActivityType } from './health-connect-events.ts'

const TZ = 'Europe/Stockholm'
const meta = (id?: string) => ({ metadata: id === undefined ? {} : { id } })

describe('healthConnectEventActivity: MenstruationFlowRecord', () => {
  const flow = (value: unknown, time = '2026-05-10T08:00:00Z', withId = true) =>
    healthConnectEventActivity(
      'MenstruationFlowRecord',
      { flow: value, time, ...meta(withId ? 'flow-1' : undefined) },
      TZ,
    )

  it.each([
    [1, 'light'],
    [2, 'medium'],
    [3, 'heavy'],
  ])('maps flow %i to %s', (value, label) => {
    expect(flow(value)?.data).toEqual({ flow: label })
  })

  it.each([0, 7, undefined, 'heavy'])('leaves out flow for %s', (value) => {
    expect(flow(value)?.data).toEqual({})
  })

  it('is a health_connect menstruation row keyed by the record id, without a title', () => {
    const activity = flow(2)
    expect(activity).toMatchObject({
      activity_type: 'menstruation',
      external_id: 'flow-1',
      source: 'health_connect',
    })
    expect(activity?.title).toBeUndefined()
  })

  it('has no external_id without a metadata id', () => {
    const activity = flow(2, '2026-05-10T08:00:00Z', false)
    expect(activity).toBeDefined()
    expect(activity?.external_id).toBeUndefined()
    expect('external_id' in (activity ?? {})).toBe(false)
  })

  it('covers the whole local day', () => {
    const activity = flow(1, '2026-05-10T08:00:00Z')
    expect(activity?.start_time.toISOString()).toBe('2026-05-09T22:00:00.000Z')
    expect(activity?.end_time?.toISOString()).toBe('2026-05-10T22:00:00.000Z')
  })

  it('falls on the local day, not the UTC day, late in the evening', () => {
    // 23:30 local on 10 May is 21:30 UTC; 00:30 local on 11 May is 22:30 UTC on 10 May.
    const activity = flow(1, '2026-05-10T22:30:00Z')
    expect(activity?.start_time.toISOString()).toBe('2026-05-10T22:00:00.000Z')
    expect(activity?.end_time?.toISOString()).toBe('2026-05-11T22:00:00.000Z')
    const evening = flow(1, '2026-05-10T21:30:00Z')
    expect(evening?.start_time.toISOString()).toBe('2026-05-09T22:00:00.000Z')
  })

  it('is 23 hours long on the spring DST day', () => {
    const activity = flow(1, '2026-03-29T10:00:00Z')
    expect(activity?.start_time.toISOString()).toBe('2026-03-28T23:00:00.000Z')
    expect(activity?.end_time?.toISOString()).toBe('2026-03-29T22:00:00.000Z')
  })

  it('is undefined for a missing or invalid time', () => {
    expect(healthConnectEventActivity('MenstruationFlowRecord', { flow: 1 }, TZ)).toBeUndefined()
    expect(
      healthConnectEventActivity('MenstruationFlowRecord', { flow: 1, time: 'not a time' }, TZ),
    ).toBeUndefined()
  })
})

describe('healthConnectEventActivity: MenstruationPeriodRecord', () => {
  const period = (startTime: string, endTime: string) =>
    healthConnectEventActivity('MenstruationPeriodRecord', { endTime, startTime, ...meta('period-1') }, TZ)

  it('snaps a mid-day start and end outward to whole local days', () => {
    const activity = period('2026-05-10T09:00:00Z', '2026-05-13T15:00:00Z')
    expect(activity).toMatchObject({
      activity_type: 'menstruation',
      data: {},
      external_id: 'period-1',
      source: 'health_connect',
    })
    expect(activity?.start_time.toISOString()).toBe('2026-05-09T22:00:00.000Z')
    expect(activity?.end_time?.toISOString()).toBe('2026-05-13T22:00:00.000Z')
  })

  it('treats an end exactly at local midnight as exclusive', () => {
    const activity = period('2026-05-09T22:00:00Z', '2026-05-12T22:00:00Z')
    expect(activity?.start_time.toISOString()).toBe('2026-05-09T22:00:00.000Z')
    expect(activity?.end_time?.toISOString()).toBe('2026-05-12T22:00:00.000Z')
  })

  it('covers one day when the end is not after the start', () => {
    const same = period('2026-05-10T09:00:00Z', '2026-05-10T09:00:00Z')
    expect(same?.start_time.toISOString()).toBe('2026-05-09T22:00:00.000Z')
    expect(same?.end_time?.toISOString()).toBe('2026-05-10T22:00:00.000Z')
    const before = period('2026-05-10T09:00:00Z', '2026-05-08T09:00:00Z')
    expect(before?.end_time?.toISOString()).toBe('2026-05-10T22:00:00.000Z')
  })

  it('covers one day without an end', () => {
    const activity = healthConnectEventActivity(
      'MenstruationPeriodRecord',
      { startTime: '2026-05-10T09:00:00Z', ...meta('p') },
      TZ,
    )
    expect(activity?.end_time?.toISOString()).toBe('2026-05-10T22:00:00.000Z')
  })

  it('is undefined for an invalid start', () => {
    expect(
      healthConnectEventActivity('MenstruationPeriodRecord', { endTime: '2026-05-10T09:00:00Z' }, TZ),
    ).toBeUndefined()
  })
})

describe('healthConnectEventActivity: SexualActivityRecord', () => {
  const sexual = (protectionUsed: unknown) =>
    healthConnectEventActivity(
      'SexualActivityRecord',
      { protectionUsed, time: '2026-05-10T20:15:00Z', ...meta('sex-1') },
      TZ,
    )

  it('is a point row at the record time', () => {
    const activity = sexual(1)
    expect(activity).toMatchObject({
      activity_type: 'sexual_activity',
      external_id: 'sex-1',
      source: 'health_connect',
    })
    expect(activity?.start_time.toISOString()).toBe('2026-05-10T20:15:00.000Z')
    expect(activity?.end_time).toBeUndefined()
  })

  it.each([
    [1, { protection_used: true }],
    [2, { protection_used: false }],
    [0, {}],
    [undefined, {}],
  ])('maps protectionUsed %s', (value, data) => {
    expect(sexual(value)?.data).toEqual(data)
  })
})

describe('healthConnectEventActivity: other records', () => {
  it('is undefined for a record type it does not map', () => {
    expect(
      healthConnectEventActivity('MindfulnessSessionRecord', { startTime: '2026-05-10T09:00:00Z' }, TZ),
    ).toBeUndefined()
  })
})

describe('mindfulnessActivityType', () => {
  it('is guided_breathing for a breathing session', () => {
    expect(mindfulnessActivityType({ mindfulnessSessionType: 2 })).toBe('guided_breathing')
  })

  it.each([0, 1, 3, 4, 5, undefined, '2'])('is meditation for %s', (mindfulnessSessionType) => {
    expect(mindfulnessActivityType({ mindfulnessSessionType })).toBe('meditation')
  })
})
