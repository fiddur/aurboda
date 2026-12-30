import type { DataSource } from '@aurboda/api-spec'

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { query } from './connection.ts'
import {
  getHealthConnectStreams,
  getLastSourceData,
  getRecentSourceActivity,
} from './data-source-activity.ts'
import { insertLocations } from './locations.ts'
import { insertProductivity } from './productivity.ts'
import { insertRawRecord } from './raw-records.ts'
import { insertTimeSeries } from './time-series.ts'

const CONTAINER_TIMEOUT = 120_000

const since7d = new Date('2026-11-16T00:00:00Z')
const since30d = new Date('2026-10-24T00:00:00Z')

const screenTime = (source: 'activitywatch' | 'rescuetime', start: string, is_mobile = false) => ({
  activity: 'editor',
  duration_sec: 60,
  end_time: new Date(new Date(start).getTime() + 60_000),
  is_mobile,
  source,
  start_time: new Date(start),
})

describe('getRecentSourceActivity', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('answers nothing on an account without data', async () => {
    expect(await getRecentSourceActivity(getTestUser(), { since30d, since7d })).toEqual({
      health_connect: false,
      location_sources: [],
      media_plays: false,
      productivity: [],
      scrobbles_received: false,
    })
  })

  test('lists each location source once, leaving out older and deleted fixes', async () => {
    const user = getTestUser()
    await insertLocations(user, [
      { lat: 59.3, lon: 18.0, source: 'owntracks', time: new Date('2026-11-20T10:00:00Z') },
      { lat: 59.3, lon: 18.0, source: 'owntracks', time: new Date('2026-11-20T11:00:00Z') },
      { lat: 59.3, lon: 18.0, source: 'home_assistant', time: new Date('2026-11-21T10:00:00Z') },
      { lat: 59.3, lon: 18.0, source: 'garmin', time: new Date('2026-11-01T10:00:00Z') },
      { lat: 59.3, lon: 18.0, source: 'strava', time: new Date('2026-11-22T10:00:00Z') },
    ])
    await query(user, `UPDATE locations SET deleted_at = NOW() WHERE source = 'strava'`)

    expect((await getRecentSourceActivity(user, { since30d, since7d })).location_sources).toEqual([
      'home_assistant',
      'owntracks',
    ])
  })

  test('lists each screen time source and device kind once, leaving out older and deleted records', async () => {
    const user = getTestUser()
    await insertProductivity(user, [
      screenTime('activitywatch', '2026-11-20T10:00:00Z'),
      screenTime('activitywatch', '2026-11-20T11:00:00Z'),
      screenTime('activitywatch', '2026-11-20T12:00:00Z', true),
      screenTime('rescuetime', '2026-11-01T10:00:00Z'),
    ])

    expect((await getRecentSourceActivity(user, { since30d, since7d })).productivity).toEqual([
      { is_mobile: false, source: 'activitywatch' },
      { is_mobile: true, source: 'activitywatch' },
    ])

    await query(user, `UPDATE productivity SET deleted_at = NOW() WHERE is_mobile`)

    expect((await getRecentSourceActivity(user, { since30d, since7d })).productivity).toEqual([
      { is_mobile: false, source: 'activitywatch' },
    ])
  })

  test('counts a Health Connect record within the last 30 days only', async () => {
    const user = getTestUser()
    await insertRawRecord(user, {
      data: {},
      external_id: 'old',
      record_type: 'HeartRate',
      recorded_at: new Date('2026-10-01T10:00:00Z'),
      source: 'health_connect',
    })
    await insertRawRecord(user, {
      data: {},
      external_id: 'garmin-1',
      record_type: 'sleep',
      recorded_at: new Date('2026-11-20T10:00:00Z'),
      source: 'garmin',
    })

    expect((await getRecentSourceActivity(user, { since30d, since7d })).health_connect).toBe(false)

    await insertRawRecord(user, {
      data: {},
      external_id: 'recent',
      record_type: 'HeartRate',
      recorded_at: new Date('2026-11-01T10:00:00Z'),
      source: 'health_connect',
    })

    expect((await getRecentSourceActivity(user, { since30d, since7d })).health_connect).toBe(true)
  })

  test('counts a media play within the last 7 days only', async () => {
    const user = getTestUser()
    await insertRawRecord(user, {
      data: {},
      external_id: 'old-play',
      record_type: 'media_play',
      recorded_at: new Date('2026-11-10T10:00:00Z'),
      source: 'mpris',
    })
    await insertRawRecord(user, {
      data: {},
      external_id: 'scrobble-1',
      record_type: 'scrobble',
      recorded_at: new Date('2026-11-20T10:00:00Z'),
      source: 'lastfm',
    })

    expect((await getRecentSourceActivity(user, { since30d, since7d })).media_plays).toBe(false)

    await insertRawRecord(user, {
      data: {},
      external_id: 'recent-play',
      record_type: 'media_play',
      recorded_at: new Date('2026-11-20T10:00:00Z'),
      source: 'mpris',
    })

    expect((await getRecentSourceActivity(user, { since30d, since7d })).media_plays).toBe(true)
  })

  test('counts a scrobble pushed to a receiver within the last 7 days, not one pulled from Last.fm', async () => {
    const user = getTestUser()
    const scrobble = (external_id: string, data: Record<string, unknown>) =>
      insertRawRecord(user, {
        data: { artist: 'Artist', track: 'Track', ...data },
        external_id,
        record_type: 'scrobble',
        recorded_at: new Date('2026-11-20T10:00:00Z'),
        source: 'lastfm',
      })
    await scrobble('pulled', {})
    await scrobble('pushed-long-ago', { received_via: 'listenbrainz' })
    await query(user, `UPDATE raw_records SET received_at = $1 WHERE external_id = 'pushed-long-ago'`, [
      new Date('2026-11-01T00:00:00Z'),
    ])

    expect((await getRecentSourceActivity(user, { since30d, since7d })).scrobbles_received).toBe(false)

    await scrobble('pushed', { received_via: 'audioscrobbler' })

    expect((await getRecentSourceActivity(user, { since30d, since7d })).scrobbles_received).toBe(true)
  })
})

describe('getLastSourceData', () => {
  const since = new Date('2026-11-01T00:00:00Z')
  const now = new Date('2026-12-01T00:00:00Z')

  const raw = (source: DataSource, external_id: string, recorded_at: string) => ({
    data: {},
    external_id,
    record_type: 'record',
    recorded_at: new Date(recorded_at),
    source,
  })

  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('answers nothing on an account without data', async () => {
    expect(await getLastSourceData(getTestUser(), { now, since })).toEqual({})
  })

  test('takes the newest raw record within the range, leaving out older and future ones', async () => {
    const user = getTestUser()
    await insertRawRecord(user, raw('oura', 'old', '2026-10-20T10:00:00Z'))
    await insertRawRecord(user, raw('oura', 'a', '2026-11-10T10:00:00Z'))
    await insertRawRecord(user, raw('oura', 'b', '2026-11-20T10:00:00Z'))
    await insertRawRecord(user, raw('oura', 'future', '2026-12-05T10:00:00Z'))
    await insertRawRecord(user, raw('strava', 'old', '2026-10-20T10:00:00Z'))

    expect(await getLastSourceData(user, { now, since })).toEqual({ oura: new Date('2026-11-20T10:00:00Z') })
  })

  describe('raw records that arrive after their time', () => {
    const arrivedAt = (external_id: string, at: string | null) =>
      query(getTestUser(), `UPDATE raw_records SET first_received_at = $2 WHERE external_id = $1`, [
        external_id,
        at,
      ])

    test('count by when they arrived, also when their own time is before the range', async () => {
      const user = getTestUser()
      await insertRawRecord(user, raw('strava', 'late', '2026-11-10T10:00:00Z'))
      await insertRawRecord(user, raw('garmin', 'backlog', '2024-01-10T10:00:00Z'))
      await arrivedAt('late', '2026-11-28T10:00:00Z')
      await arrivedAt('backlog', '2026-11-29T10:00:00Z')

      expect(await getLastSourceData(user, { now, since })).toEqual({
        garmin: new Date('2026-11-29T10:00:00Z'),
        strava: new Date('2026-11-28T10:00:00Z'),
      })
    })

    test('do not count again when they are read again', async () => {
      const user = getTestUser()
      await insertRawRecord(user, raw('strava', 'late', '2026-11-10T10:00:00Z'))
      await arrivedAt('late', '2026-11-12T10:00:00Z')
      await insertRawRecord(user, raw('strava', 'late', '2026-11-10T10:00:00Z'))

      expect(await getLastSourceData(user, { now, since })).toEqual({
        strava: new Date('2026-11-12T10:00:00Z'),
      })
    })

    test('count by their own time when it is not known when they arrived', async () => {
      const user = getTestUser()
      await insertRawRecord(user, raw('gravl', 'before-the-column', '2026-11-10T10:00:00Z'))
      await arrivedAt('before-the-column', null)

      expect(await getLastSourceData(user, { now, since })).toEqual({
        gravl: new Date('2026-11-10T10:00:00Z'),
      })
    })
  })

  test('reads calendars by when the events were last fetched, which a re-upsert moves', async () => {
    const user = getTestUser()
    await insertRawRecord(user, raw('calendar', 'event', '2027-03-01T10:00:00Z'))
    await query(user, `UPDATE raw_records SET received_at = '2026-11-15T10:00:00Z' WHERE source = 'calendar'`)

    expect(await getLastSourceData(user, { now, since })).toEqual({
      calendars: new Date('2026-11-15T10:00:00Z'),
    })

    await insertRawRecord(user, raw('calendar', 'event', '2027-03-01T10:00:00Z'))
    const moved = await getLastSourceData(user, { now, since: new Date(Date.now() - 60_000) })
    expect(moved.calendars?.getTime()).toBeGreaterThan(new Date('2026-11-15T10:00:00Z').getTime())
  })

  test('splits ActivityWatch by device kind and leaves out deleted screen time', async () => {
    const user = getTestUser()
    await insertProductivity(user, [
      screenTime('activitywatch', '2026-11-20T10:00:00Z'),
      screenTime('activitywatch', '2026-11-21T10:00:00Z', true),
      screenTime('rescuetime', '2026-11-22T10:00:00Z'),
      screenTime('rescuetime', '2026-11-23T10:00:00Z'),
    ])
    await query(user, `UPDATE productivity SET deleted_at = NOW() WHERE start_time = '2026-11-23T10:00:00Z'`)

    expect(await getLastSourceData(user, { now, since })).toEqual({
      activitywatch_android: new Date('2026-11-21T10:00:00Z'),
      activitywatch_desktop: new Date('2026-11-20T10:00:00Z'),
      rescuetime: new Date('2026-11-22T10:00:00Z'),
    })
  })

  test('reads locations per source and leaves out deleted fixes', async () => {
    const user = getTestUser()
    await insertLocations(user, [
      { lat: 59.3, lon: 18.0, source: 'owntracks', time: new Date('2026-11-20T10:00:00Z') },
      { lat: 59.3, lon: 18.0, source: 'owntracks', time: new Date('2026-11-25T10:00:00Z') },
      { lat: 59.3, lon: 18.0, source: 'home_assistant', time: new Date('2026-11-21T10:00:00Z') },
      { lat: 59.3, lon: 18.0, source: 'garmin', time: new Date('2026-11-26T10:00:00Z') },
    ])
    await query(user, `UPDATE locations SET deleted_at = NOW() WHERE time = '2026-11-25T10:00:00Z'`)

    expect(await getLastSourceData(user, { now, since })).toEqual({
      home_assistant: new Date('2026-11-21T10:00:00Z'),
      owntracks: new Date('2026-11-20T10:00:00Z'),
    })
  })

  test('reads Withings from its time series and leaves out deleted measurements', async () => {
    const user = getTestUser()
    const weight = (time: string, source: DataSource = 'withings') => ({
      metric: 'weight' as const,
      source,
      time: new Date(time),
      value: 80,
    })
    await insertTimeSeries(user, [
      weight('2026-10-20T10:00:00Z'),
      weight('2026-11-20T10:00:00Z'),
      weight('2026-11-25T10:00:00Z'),
      weight('2026-11-26T10:00:00Z', 'aurboda'),
      weight('2026-12-05T10:00:00Z'),
    ])
    await query(user, `UPDATE time_series SET deleted_at = NOW() WHERE time = '2026-11-25T10:00:00Z'`)

    expect(await getLastSourceData(user, { now, since })).toEqual({
      withings: new Date('2026-11-20T10:00:00Z'),
    })
  })

  test('takes the later of raw records and daily totals for the phone and Health Bridge sources', async () => {
    const user = getTestUser()
    await insertRawRecord(user, raw('apple_health', 'hr', '2026-11-10T10:00:00Z'))
    await query(
      user,
      `INSERT INTO daily_total_days (source, metric, date, time)
       VALUES ('apple_health_aggregate', 'steps', '2026-11-18', '2026-11-18T00:00:00Z'),
              ('health_connect_aggregate', 'steps', '2026-11-12', '2026-11-12T00:00:00Z')`,
    )
    await insertRawRecord(user, raw('health_connect', 'hr', '2026-11-14T10:00:00Z'))

    expect(await getLastSourceData(user, { now, since })).toEqual({
      android_app: new Date('2026-11-14T10:00:00Z'),
      health_bridge: new Date('2026-11-18T00:00:00Z'),
    })
  })
})

describe('getHealthConnectStreams', () => {
  const since = new Date('2026-11-01T00:00:00Z')
  const now = new Date('2026-12-01T12:00:00Z')
  let inserted = 0

  const write = async ({
    app = 'com.garmin',
    at,
    metadata = { dataOrigin: app },
    received = null,
    source = 'health_connect',
    type = 'HeartRateRecord',
  }: {
    app?: string
    at: string
    metadata?: Record<string, unknown>
    received?: string | null
    source?: DataSource
    type?: string
  }) => {
    const external_id = `record-${inserted++}`
    await insertRawRecord(getTestUser(), {
      data: { metadata },
      external_id,
      record_type: type,
      recorded_at: new Date(at),
      source,
    })
    await query(getTestUser(), `UPDATE raw_records SET first_received_at = $2 WHERE external_id = $1`, [
      external_id,
      received,
    ])
  }

  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('answers nothing on an account without data', async () => {
    expect(await getHealthConnectStreams(getTestUser(), { now, since })).toEqual({
      arrival_days: [],
      streams: [],
    })
  })

  test('groups the days by app and record type, each day once', async () => {
    await write({ at: '2026-11-12T10:00:00Z', received: '2026-11-12T11:00:00Z' })
    await write({ at: '2026-11-10T10:00:00Z', received: '2026-11-13T11:00:00Z' })
    await write({ at: '2026-11-10T11:00:00Z', received: '2026-11-10T11:30:00Z' })
    await write({ at: '2026-11-11T10:00:00Z', type: 'StepsRecord' })
    await write({ app: 'com.samsung', at: '2026-11-14T10:00:00Z', received: '2026-11-14T11:00:00Z' })

    expect(await getHealthConnectStreams(getTestUser(), { now, since })).toEqual({
      arrival_days: ['2026-11-10', '2026-11-12', '2026-11-13', '2026-11-14'],
      streams: [
        {
          app: 'com.garmin',
          days: ['2026-11-10', '2026-11-12'],
          last_received_day: '2026-11-13',
          record_type: 'HeartRateRecord',
        },
        {
          app: 'com.garmin',
          days: ['2026-11-11'],
          last_received_day: null,
          record_type: 'StepsRecord',
        },
        {
          app: 'com.samsung',
          days: ['2026-11-14'],
          last_received_day: '2026-11-14',
          record_type: 'HeartRateRecord',
        },
      ],
    })
  })

  test('leaves out other sources, days outside the range and records without an app', async () => {
    await write({ at: '2026-11-10T10:00:00Z', source: 'apple_health' })
    await write({ at: '2026-10-31T23:59:59Z' })
    await write({ at: '2026-12-01T12:00:01Z' })
    await write({ at: '2026-11-10T10:00:00Z', metadata: {} })
    await write({ app: '', at: '2026-11-10T10:00:00Z' })

    expect((await getHealthConnectStreams(getTestUser(), { now, since })).streams).toEqual([])
  })

  test('counts an old record as an arrival on the day it came', async () => {
    await write({ at: '2024-01-10T10:00:00Z', received: '2026-11-20T10:00:00Z' })
    await write({ at: '2026-11-10T10:00:00Z', received: '2026-10-20T10:00:00Z' })

    expect((await getHealthConnectStreams(getTestUser(), { now, since })).arrival_days).toEqual([
      '2026-11-20',
    ])
  })

  test('goes by the UTC day', async () => {
    await write({ at: '2026-11-10T23:30:00-05:00', received: '2026-11-12T00:30:00+02:00' })

    expect(await getHealthConnectStreams(getTestUser(), { now, since })).toEqual({
      arrival_days: ['2026-11-11'],
      streams: [
        {
          app: 'com.garmin',
          days: ['2026-11-11'],
          last_received_day: '2026-11-11',
          record_type: 'HeartRateRecord',
        },
      ],
    })
  })
})
