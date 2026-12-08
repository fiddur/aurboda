import { describe, expect, test, vi } from 'vitest'

import type { StravaProcessDeps } from './process.ts'
import type { StravaDetailedActivity, StravaStream, StravaStreamsResponse } from './types.ts'

import { activityTrackSources } from '../gps-precedence.ts'
import { processStravaActivity, writeStravaStreams } from './process.ts'

const createMockDeps = (): StravaProcessDeps => ({
  auditInfo: vi.fn(),
  insertActivity: vi.fn(async () => 'act-1'),
  insertLocations: vi.fn(),
  insertRawRecord: vi.fn(),
  insertTimeSeries: vi.fn(),
  resolveOrCreateActivityType: vi.fn(async (_user: unknown, name: string) => name),
  softDeleteSupersededLocations: vi.fn(async () => 0),
  upsertActivityTrack: vi.fn(async () => undefined),
})

const baseActivity: StravaDetailedActivity = {
  average_cadence: 85,
  average_heartrate: 145,
  average_speed: 3.2,
  average_temp: 18,
  calories: 450,
  commute: false,
  device_name: 'Garmin Forerunner',
  distance: 10000,
  elapsed_time: 3600,
  end_latlng: [59.33, 18.07],
  has_heartrate: true,
  id: 12345,
  kilojoules: 500,
  manual: false,
  max_heartrate: 170,
  max_speed: 4.5,
  moving_time: 3500,
  name: 'Morning Run',
  private: false,
  sport_type: 'Run',
  start_date: '2024-06-15T07:00:00Z',
  start_date_local: '2024-06-15T09:00:00+02:00',
  start_latlng: [59.32, 18.06],
  suffer_score: 75,
  timezone: '(GMT+02:00) Europe/Stockholm',
  total_elevation_gain: 120,
  trainer: false,
  type: 'Run',
  utc_offset: 7200,
}

describe('processStravaActivity', () => {
  test('returns null and writes no track when the activity row is soft-deleted', async () => {
    const deps = createMockDeps()
    vi.mocked(deps.insertActivity).mockResolvedValue(undefined as unknown as string)
    const streams: StravaStreamsResponse = {
      latlng: {
        data: [
          [59.32, 18.06],
          [59.321, 18.061],
        ],
        original_size: 2,
        resolution: 'high',
        series_type: 'time',
        type: 'latlng',
      },
      time: { data: [0, 1], original_size: 2, resolution: 'high', series_type: 'time', type: 'time' },
    }

    const result = await processStravaActivity('testuser', baseActivity, streams, deps)

    expect(result).toBeNull()
    expect(deps.upsertActivityTrack).not.toHaveBeenCalled()
  })

  test('creates raw record, activity, and returns 0 with no streams', async () => {
    const deps = createMockDeps()
    const result = await processStravaActivity('testuser', baseActivity, null, deps)

    expect(deps.insertRawRecord).toHaveBeenCalledWith(
      'testuser',
      expect.objectContaining({
        external_id: 'strava-activity-12345',
        record_type: 'strava_activity',
        source: 'strava',
      }),
    )

    expect(deps.insertActivity).toHaveBeenCalledWith(
      'testuser',
      expect.objectContaining({
        activity_type: 'running',
        external_id: 'strava-activity-12345',
        source: 'strava',
        title: 'Morning Run',
      }),
    )

    const activityArg = vi.mocked(deps.insertActivity).mock.calls[0][1]
    expect(activityArg.data).toMatchObject({
      average_hr: 145,
      calories: 450,
      distance: 10000,
      max_hr: 170,
      strava_activity_id: '12345',
    })

    expect(result).toEqual({
      activity_id: 'act-1',
      activity_type: 'running',
      end_time: new Date('2024-06-15T08:00:00Z'),
      point_count: 0,
      start_time: new Date('2024-06-15T07:00:00Z'),
    })
    expect(deps.insertTimeSeries).not.toHaveBeenCalled()
    expect(deps.insertLocations).not.toHaveBeenCalled()
    expect(deps.upsertActivityTrack).not.toHaveBeenCalled()
  })

  test.each([
    ['id_str over a rounded id', { id: 9007199254740992, id_str: '9007199254740993' }, '9007199254740993'],
    ['a string id without id_str', { id: '9223372036854775807' }, '9223372036854775807'],
  ])('keys a 64-bit activity by %s', async (_, ids, expected) => {
    const deps = createMockDeps()
    await processStravaActivity('testuser', { ...baseActivity, ...ids }, null, deps)

    expect(vi.mocked(deps.insertRawRecord).mock.calls[0][1].external_id).toBe(`strava-activity-${expected}`)
    const activityArg = vi.mocked(deps.insertActivity).mock.calls[0][1]
    expect(activityArg.external_id).toBe(`strava-activity-${expected}`)
    expect(activityArg.data?.strava_activity_id).toBe(expected)
  })

  test('processes heart rate stream into time series', async () => {
    const deps = createMockDeps()
    const streams: StravaStreamsResponse = {
      heartrate: {
        data: [140, 145, 150],
        original_size: 3,
        resolution: 'high',
        series_type: 'time',
        type: 'heartrate',
      },
      time: {
        data: [0, 1, 2],
        original_size: 3,
        resolution: 'high',
        series_type: 'time',
        type: 'time',
      },
    }

    const { point_count: count } = (await processStravaActivity('testuser', baseActivity, streams, deps))!

    expect(count).toBe(3)
    expect(deps.insertTimeSeries).toHaveBeenCalledWith(
      'testuser',
      expect.arrayContaining([
        expect.objectContaining({
          metric: 'heart_rate',
          source: 'strava',
          unit: 'bpm',
          value: 140,
        }),
      ]),
    )
  })

  test('processes GPS stream with downsampling', async () => {
    const deps = createMockDeps()

    // Create GPS points at 1-second intervals (only first should be kept due to 60s downsample)
    const latlngData: [number, number][] = []
    const timeData: number[] = []
    for (let i = 0; i < 120; i++) {
      latlngData.push([59.32 + i * 0.0001, 18.06 + i * 0.0001])
      timeData.push(i)
    }

    const streams: StravaStreamsResponse = {
      latlng: {
        data: latlngData,
        original_size: 120,
        resolution: 'high',
        series_type: 'time',
        type: 'latlng',
      },
      time: {
        data: timeData,
        original_size: 120,
        resolution: 'high',
        series_type: 'time',
        type: 'time',
      },
    }

    await processStravaActivity('testuser', baseActivity, streams, deps)

    // Precedence covers the activity's full span (start + elapsed_time = 1h),
    // not just the two minutes of track the streams happen to contain
    expect(deps.softDeleteSupersededLocations).toHaveBeenCalledWith(
      'testuser',
      activityTrackSources,
      new Date('2024-06-15T07:00:00Z'),
      new Date('2024-06-15T08:00:00Z'),
    )
    expect(deps.insertLocations).toHaveBeenCalled()

    // With 120 seconds of data and 60s downsampling, expect 2 GPS points (at 0s and 60s)
    const locations = vi.mocked(deps.insertLocations).mock.calls[0][1]
    expect(locations).toHaveLength(2)
    expect(locations[0]).toMatchObject({ lat: 59.32, source: 'strava' })
  })

  test('writes a full-resolution track from every stream sample and reports it', async () => {
    const deps = { ...createMockDeps(), onTrackWritten: vi.fn() }
    const latlngData: [number, number][] = []
    const timeData: number[] = []
    const altitudeData: number[] = []
    for (let i = 0; i < 120; i++) {
      latlngData.push([59.32 + i * 0.0001, 18.06 + i * 0.0001])
      timeData.push(i)
      altitudeData.push(10 + i)
    }
    const stream = (type: string, data: StravaStream['data']): StravaStream => ({
      data,
      original_size: data.length,
      resolution: 'high',
      series_type: 'time',
      type,
    })
    const streams: StravaStreamsResponse = {
      altitude: stream('altitude', altitudeData),
      latlng: stream('latlng', latlngData),
      time: stream('time', timeData),
    }

    await processStravaActivity('testuser', baseActivity, streams, deps)

    expect(vi.mocked(deps.insertLocations).mock.calls[0][1]).toHaveLength(2)
    expect(deps.upsertActivityTrack).toHaveBeenCalledTimes(1)
    const input = vi.mocked(deps.upsertActivityTrack).mock.calls[0][1]
    expect(input).toMatchObject({ activity_id: 'act-1', full_resolution: true, source: 'strava' })
    expect(input.ewkt.startsWith('SRID=4326;LINESTRING ZM(18.06 59.32 10 0, 18.0601 59.3201 11 1,')).toBe(
      true,
    )
    expect(input.ewkt.split(',')).toHaveLength(120)
    expect(deps.onTrackWritten).toHaveBeenCalledWith('testuser', 'act-1')
  })

  test('skips null positions (an archive import) in the locations and the track', async () => {
    const deps = createMockDeps()
    const stream = (type: string, data: unknown[]): StravaStream => ({
      data: data as StravaStream['data'],
      original_size: data.length,
      resolution: 'high',
      series_type: 'time',
      type,
    })
    const streams: StravaStreamsResponse = {
      altitude: stream('altitude', [10, null, 12, 13]),
      latlng: stream('latlng', [null, [59.32, 18.06], null, [59.33, 18.07]]),
      time: stream('time', [0, 70, 80, 140]),
    }

    await processStravaActivity('testuser', baseActivity, streams, deps)

    const locations = vi.mocked(deps.insertLocations).mock.calls[0][1]
    expect(locations).toEqual([
      expect.objectContaining({ altitude: undefined, lat: 59.32, lon: 18.06 }),
      expect.objectContaining({ altitude: 13, lat: 59.33, lon: 18.07 }),
    ])
    const input = vi.mocked(deps.upsertActivityTrack).mock.calls[0][1]
    expect(input.ewkt.split(',')).toHaveLength(2)
  })

  test('writes no track when the activity row was not returned', async () => {
    const deps = createMockDeps()
    vi.mocked(deps.insertActivity).mockResolvedValue(undefined as unknown as string)
    const streams: StravaStreamsResponse = {
      latlng: {
        data: [
          [59.32, 18.06],
          [59.33, 18.07],
        ],
        original_size: 2,
        resolution: 'high',
        series_type: 'time',
        type: 'latlng',
      },
      time: { data: [0, 1], original_size: 2, resolution: 'high', series_type: 'time', type: 'time' },
    }

    await processStravaActivity('testuser', baseActivity, streams, deps)

    expect(deps.upsertActivityTrack).not.toHaveBeenCalled()
  })

  test('writes velocity_smooth as speed', async () => {
    const deps = createMockDeps()
    const streams: StravaStreamsResponse = {
      time: { data: [0, 1], original_size: 2, resolution: 'high', series_type: 'time', type: 'time' },
      velocity_smooth: {
        data: [0, 3.2],
        original_size: 2,
        resolution: 'high',
        series_type: 'time',
        type: 'velocity_smooth',
      },
    }

    const { point_count } = (await processStravaActivity('testuser', baseActivity, streams, deps))!

    expect(point_count).toBe(2)
    expect(vi.mocked(deps.insertTimeSeries).mock.calls[0][1]).toEqual([
      expect.objectContaining({ metric: 'speed', unit: 'm/s', value: 0 }),
      expect.objectContaining({ metric: 'speed', unit: 'm/s', value: 3.2 }),
    ])
  })

  test('skips zero heartrate/cadence but keeps zero altitude/watts/temp', async () => {
    const deps = createMockDeps()
    const streams: StravaStreamsResponse = {
      altitude: {
        data: [0, 50, 100],
        original_size: 3,
        resolution: 'high',
        series_type: 'time',
        type: 'altitude',
      },
      heartrate: {
        data: [0, 145, 0],
        original_size: 3,
        resolution: 'high',
        series_type: 'time',
        type: 'heartrate',
      },
      time: {
        data: [0, 1, 2],
        original_size: 3,
        resolution: 'high',
        series_type: 'time',
        type: 'time',
      },
      watts: {
        data: [0, 200, 0],
        original_size: 3,
        resolution: 'high',
        series_type: 'time',
        type: 'watts',
      },
    }

    const { point_count: count } = (await processStravaActivity('testuser', baseActivity, streams, deps))!
    // heartrate: 1 (skips two zeros), altitude: 3 (keeps zeros), watts: 3 (keeps zeros)
    expect(count).toBe(7)
  })

  test('maps sport types correctly', async () => {
    const deps = createMockDeps()
    const bikeActivity = { ...baseActivity, sport_type: 'VirtualRide' }

    await processStravaActivity('testuser', bikeActivity, null, deps)

    expect(deps.insertActivity).toHaveBeenCalledWith(
      'testuser',
      expect.objectContaining({
        activity_type: 'biking_stationary',
      }),
    )
  })

  test('processes altitude stream', async () => {
    const deps = createMockDeps()
    const streams: StravaStreamsResponse = {
      altitude: {
        data: [100, 105, 110],
        original_size: 3,
        resolution: 'high',
        series_type: 'time',
        type: 'altitude',
      },
      time: {
        data: [0, 1, 2],
        original_size: 3,
        resolution: 'high',
        series_type: 'time',
        type: 'time',
      },
    }

    const { point_count: count } = (await processStravaActivity('testuser', baseActivity, streams, deps))!
    expect(count).toBe(3)

    const points = vi.mocked(deps.insertTimeSeries).mock.calls[0][1]
    expect(points[0]).toMatchObject({
      metric: 'elevation',
      unit: 'm',
      value: 100,
    })
  })
})

describe('writeStravaStreams', () => {
  const start = new Date('2024-06-15T07:00:00Z')
  const span = { activityId: 'existing', end: new Date('2024-06-15T08:00:00Z'), start }
  const stream = (type: string, data: StravaStream['data']): StravaStream => ({
    data,
    original_size: data.length,
    resolution: 'high',
    series_type: 'time',
    type,
  })

  test("writes an existing activity's streams with the given start as the origin, inserting no activity", async () => {
    const deps = { ...createMockDeps(), onTrackWritten: vi.fn() }
    const streams: StravaStreamsResponse = {
      heartrate: stream('heartrate', [120, 125, 130]),
      latlng: stream('latlng', [
        [59.32, 18.06],
        [59.321, 18.061],
        [59.322, 18.062],
      ]),
      time: stream('time', [0, 5, 10]),
    }

    const written = await writeStravaStreams('testuser', span, streams, deps)

    expect(written).toEqual({ points: 3, track: true })
    expect(deps.insertActivity).not.toHaveBeenCalled()
    expect(deps.insertRawRecord).not.toHaveBeenCalled()
    expect(vi.mocked(deps.insertTimeSeries).mock.calls[0][1].map((p) => p.time)).toEqual([
      start,
      new Date('2024-06-15T07:00:05Z'),
      new Date('2024-06-15T07:00:10Z'),
    ])
    const input = vi.mocked(deps.upsertActivityTrack).mock.calls[0][1]
    expect(input).toMatchObject({ activity_id: 'existing', full_resolution: true, source: 'strava' })
    expect(input.ewkt).toBe('SRID=4326;LINESTRING ZM(18.06 59.32 0 0, 18.061 59.321 0 5, 18.062 59.322 0 10)')
    expect(deps.onTrackWritten).toHaveBeenCalledWith('testuser', 'existing')
  })

  test('says no track was written when the positions make no line, or there is no row', async () => {
    const deps = { ...createMockDeps(), onTrackWritten: vi.fn() }
    const streams: StravaStreamsResponse = {
      heartrate: stream('heartrate', [120, 125]),
      latlng: stream('latlng', [[59.32, 18.06], null] as unknown as [number, number][]),
      time: stream('time', [0, 5]),
    }

    expect(await writeStravaStreams('testuser', span, streams, deps)).toEqual({ points: 2, track: false })
    expect(deps.upsertActivityTrack).not.toHaveBeenCalled()
    expect(deps.onTrackWritten).not.toHaveBeenCalled()
    expect(deps.insertLocations).toHaveBeenCalled()

    const twoPositions = {
      ...streams,
      latlng: stream('latlng', [
        [59.32, 18.06],
        [59.321, 18.061],
      ]),
    }
    expect(
      await writeStravaStreams('testuser', { ...span, activityId: undefined }, twoPositions, deps),
    ).toEqual({ points: 2, track: false })
    expect(await writeStravaStreams('testuser', span, { heartrate: streams.heartrate }, deps)).toEqual({
      points: 0,
      track: false,
    })
  })
})
