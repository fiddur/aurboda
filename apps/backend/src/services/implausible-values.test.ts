import { describe, expect, test, vi } from 'vitest'

import type { Rejection } from './plausibility.ts'

import {
  type ImplausibleValueDeps,
  implausibleNotification,
  reportImplausibleValues,
  tallyRejections,
} from './implausible-values.ts'

const TIME = new Date('2026-12-05T01:06:00Z')

const hrv = (origin: string, value = 500): Rejection => ({
  kind: 'hrv_rmssd',
  limit: 300,
  origin,
  time: TIME,
  value,
})

const sleep = (origin: string, value = 0.626): Rejection => ({
  kind: 'sleep_stages',
  limit: 0.5,
  origin,
  time: TIME,
  value,
})

const fakeDeps = (audit = vi.fn<ImplausibleValueDeps['audit']>().mockResolvedValue(undefined)) => ({
  audit,
  logError: vi.fn(),
  raiseBestEffort: vi.fn<ImplausibleValueDeps['raiseBestEffort']>().mockResolvedValue(undefined),
})

describe('tallyRejections', () => {
  test('counts per kind and app, sorted by kind then app', () => {
    expect(
      tallyRejections([hrv('com.b'), sleep('com.a'), hrv('com.a'), hrv('com.b', 0.5), sleep('com.a')]),
    ).toEqual([
      { count: 1, kind: 'hrv_rmssd', origin: 'com.a' },
      { count: 2, kind: 'hrv_rmssd', origin: 'com.b' },
      { count: 2, kind: 'sleep_stages', origin: 'com.a' },
    ])
  })

  test('is empty for no rejections', () => {
    expect(tallyRejections([])).toEqual([])
  })
})

describe('implausibleNotification', () => {
  test('a sleep from Health Connect opens the Android app page and rounds the share to a percent', () => {
    const n = implausibleNotification('health_connect', sleep('com.example.writer'))
    expect(n).toMatchObject({
      data: {
        channel: 'health_connect',
        kind: 'sleep_stages',
        limit: 0.5,
        origin: 'com.example.writer',
        time: '2026-12-05T01:06:00.000Z',
        value: 0.626,
      },
      dedupe_key: 'implausible_values:health_connect:sleep_stages:com.example.writer',
      link: '/data-sources/android-app',
      title: 'Sleep stages from com.example.writer were left out',
      type: 'implausible_values',
    })
    expect(n.body).toContain('63 %')
    expect(n.body).toContain('50 %')
    expect(n.body).toContain('2026-12-05')
    expect(n.body).toContain('Plausibility limits')
  })

  test('an HRV from Health Bridge opens the Health Bridge page', () => {
    const n = implausibleNotification('health_bridge', {
      ...hrv('com.example.ios', 900),
      kind: 'hrv_sdnn',
    })
    expect(n).toMatchObject({
      dedupe_key: 'implausible_values:health_bridge:hrv_sdnn:com.example.ios',
      link: '/data-sources/health-bridge',
      title: 'HRV (SDNN) from com.example.ios was left out',
      type: 'implausible_values',
    })
    expect(n.body).toContain('900 ms')
    expect(n.body).toContain('1–300 ms')
  })

  test('an HRV (RMSSD) has its own title', () => {
    expect(implausibleNotification('health_connect', hrv('x')).title).toBe('HRV (RMSSD) from x was left out')
  })

  test('the same app on both platforms gets two keys', () => {
    const r = sleep('com.ouraring.oura')
    expect(implausibleNotification('health_connect', r).dedupe_key).not.toBe(
      implausibleNotification('health_bridge', r).dedupe_key,
    )
  })

  test('cuts a long app id to 200 characters in the key', () => {
    const origin = 'a'.repeat(500)
    const n = implausibleNotification('health_connect', hrv(origin))
    expect(n.dedupe_key).toBe(`implausible_values:health_connect:hrv_rmssd:${'a'.repeat(200)}`)
    expect(n.title.length).toBeGreaterThan(0)
  })
})

describe('reportImplausibleValues', () => {
  test('does nothing for no rejections', async () => {
    const deps = fakeDeps()
    await reportImplausibleValues(deps)('u', 'health_connect', 'SleepSessionRecord', [])
    expect(deps.audit).not.toHaveBeenCalled()
    expect(deps.raiseBestEffort).not.toHaveBeenCalled()
  })

  test('writes one audit line with the tally and the record type', async () => {
    const deps = fakeDeps()
    await reportImplausibleValues(deps)('u', 'health_connect', 'HeartRateVariabilityRmssdRecord', [
      hrv('com.a'),
      hrv('com.a', 400),
    ])
    expect(deps.audit).toHaveBeenCalledTimes(1)
    expect(deps.audit).toHaveBeenCalledWith(
      'u',
      'Health Connect HeartRateVariabilityRmssdRecord: left out 2 implausible values',
      {
        record_type: 'HeartRateVariabilityRmssdRecord',
        rejected: [{ count: 2, kind: 'hrv_rmssd', origin: 'com.a' }],
        source: 'health_connect',
      },
    )
  })

  test('a Health Bridge batch is named as a batch', async () => {
    const deps = fakeDeps()
    await reportImplausibleValues(deps)('u', 'health_bridge', undefined, [sleep('com.apple.health')])
    expect(deps.audit.mock.calls[0][1]).toBe('Health Bridge batch: left out 1 implausible value')
    expect(deps.audit.mock.calls[0][2]).toMatchObject({ source: 'health_bridge' })
  })

  test('raises once per kind and app, for the first rejection of each', async () => {
    const deps = fakeDeps()
    await reportImplausibleValues(deps)('u', 'health_connect', 'X', [
      hrv('com.a', 500),
      hrv('com.a', 600),
      hrv('com.b', 700),
      sleep('com.a'),
    ])
    const raised = deps.raiseBestEffort.mock.calls.map(([, input]) => [input.dedupe_key, input.data?.value])
    expect(raised).toEqual([
      ['implausible_values:health_connect:hrv_rmssd:com.a', 500],
      ['implausible_values:health_connect:hrv_rmssd:com.b', 700],
      ['implausible_values:health_connect:sleep_stages:com.a', 0.626],
    ])
  })

  test('a failing audit is logged and does not throw', async () => {
    const deps = fakeDeps(vi.fn<ImplausibleValueDeps['audit']>().mockRejectedValue(new Error('db down')))
    await expect(
      reportImplausibleValues(deps)('u', 'health_connect', 'X', [hrv('com.a')]),
    ).resolves.toBeUndefined()
    expect(deps.logError).toHaveBeenCalledWith(expect.stringContaining('implausible'), expect.any(Error))
  })
})
