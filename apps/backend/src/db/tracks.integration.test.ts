import type { DataSource } from '@aurboda/api-spec'

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { insertActivity } from './activities/index.ts'
import { query } from './connection.ts'
import { insertLocations } from './locations.ts'
import { insertRawRecord } from './raw-records.ts'
import {
  activityHasTrack,
  findActivitiesMissingTrackPoints,
  findTrackOwnerId,
  getActivityTrack,
  getGarminTrackBackfillCandidates,
  getStravaTrackBackfillCandidates,
  hasActivityTrack,
  rebuildActivityTrackFromLocations,
  type TrackFix,
  upsertActivityTrack,
} from './tracks.ts'

const CONTAINER_TIMEOUT = 120_000

const start = new Date('2026-07-01T08:00:00Z')
const end = new Date('2026-07-01T09:00:00Z')

const haversine = (lat1: number, lon1: number, lat2: number, lon2: number): number => {
  const rad = Math.PI / 180
  const dLat = (lat2 - lat1) * rad
  const dLon = (lon2 - lon1) * rad
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2
  return 2 * 6_371_008.8 * Math.asin(Math.sqrt(a))
}

const twoPoint = 'SRID=4326;LINESTRING ZM(18 59 10 0, 18 59.01 12.5 60)'

const addActivity = async (
  source: DataSource,
  externalId: string,
  data: Record<string, unknown>,
  startTime = start,
): Promise<string> =>
  insertActivity(getTestUser(), {
    activity_type: 'running',
    data,
    end_time: new Date(startTime.getTime() + 3_600_000),
    external_id: externalId,
    source,
    start_time: startTime,
  })

describe('Activity tracks integration', () => {
  beforeAll(async () => {
    await startTestDb()
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  describe('upsertActivityTrack / getActivityTrack', () => {
    test('round-trips points with altitude and seconds since start, and derives length and count', async () => {
      const user = getTestUser()
      const id = await addActivity('garmin', 'garmin-1', {})
      await upsertActivityTrack(user, {
        activity_id: id,
        ewkt: twoPoint,
        full_resolution: true,
        source: 'garmin',
      })

      const track = await getActivityTrack(user, id)
      expect(track).toMatchObject({
        activity_id: id,
        full_resolution: true,
        point_count: 2,
        source: 'garmin',
      })
      expect(track?.points).toEqual([
        { alt: 10, lat: 59, lon: 18, t: 0 },
        { alt: 12.5, lat: 59.01, lon: 18, t: 60 },
      ])
      const expected = haversine(59, 18, 59.01, 18)
      expect(Math.abs((track?.length_m ?? 0) - expected) / expected).toBeLessThan(0.01)
      expect(await hasActivityTrack(user, id, 'garmin')).toBe(true)
      expect(await hasActivityTrack(user, id, 'strava')).toBe(false)
    })

    test('returns null for an id that is not a uuid', async () => {
      expect(await getActivityTrack(getTestUser(), 'null')).toBeNull()
    })

    test('upsert replaces the existing track for the same source', async () => {
      const user = getTestUser()
      const id = await addActivity('garmin', 'garmin-1', {})
      await upsertActivityTrack(user, {
        activity_id: id,
        ewkt: twoPoint,
        full_resolution: true,
        source: 'garmin',
      })
      await upsertActivityTrack(user, {
        activity_id: id,
        ewkt: 'SRID=4326;LINESTRING ZM(18 59 0 0, 18 59.01 0 30, 18 59.02 0 60)',
        full_resolution: false,
        source: 'garmin',
      })

      const track = await getActivityTrack(user, id)
      expect(track).toMatchObject({ full_resolution: false, point_count: 3 })
      const rows = await query(user, `SELECT count(*)::int AS n FROM activity_tracks`)
      expect(rows.rows[0].n).toBe(1)
    })

    test('is removed when the activity is deleted', async () => {
      const user = getTestUser()
      const id = await addActivity('garmin', 'garmin-1', {})
      await upsertActivityTrack(user, {
        activity_id: id,
        ewkt: twoPoint,
        full_resolution: true,
        source: 'garmin',
      })
      await query(user, `DELETE FROM activities WHERE id = $1`, [id])

      expect(await getActivityTrack(user, id)).toBeNull()
    })

    test('is not served for a soft-deleted activity', async () => {
      const user = getTestUser()
      const id = await addActivity('garmin', 'garmin-1', {})
      await upsertActivityTrack(user, {
        activity_id: id,
        ewkt: twoPoint,
        full_resolution: true,
        source: 'garmin',
      })
      await query(user, `UPDATE activities SET deleted_at = NOW() WHERE id = $1`, [id])

      expect(await getActivityTrack(user, id)).toBeNull()
    })

    test('prefers a full-resolution track, then the one with more points', async () => {
      const user = getTestUser()
      const id = await addActivity('garmin', 'garmin-1', {})
      await upsertActivityTrack(user, {
        activity_id: id,
        ewkt: 'SRID=4326;LINESTRING ZM(18 59 0 0, 18 59.01 0 30, 18 59.02 0 60)',
        full_resolution: false,
        source: 'strava',
      })
      await upsertActivityTrack(user, {
        activity_id: id,
        ewkt: twoPoint,
        full_resolution: true,
        source: 'garmin',
      })
      expect((await getActivityTrack(user, id))?.source).toBe('garmin')

      await upsertActivityTrack(user, {
        activity_id: id,
        ewkt: 'SRID=4326;LINESTRING ZM(18 59 0 0, 18 59.01 0 30, 18 59.02 0 60)',
        full_resolution: true,
        source: 'strava',
      })
      expect((await getActivityTrack(user, id))?.source).toBe('strava')
    })

    test('returns null when there is no track', async () => {
      const id = await addActivity('garmin', 'garmin-1', {})
      expect(await getActivityTrack(getTestUser(), id)).toBeNull()
    })
  })

  describe('over several ids', () => {
    test('the first id with a track wins over a better track later, skipping non-uuids', async () => {
      const user = getTestUser()
      const bare = await addActivity('aurboda', 'override-1', {})
      const first = await addActivity('garmin', 'garmin-1', {})
      const second = await addActivity('strava', 'strava-1', {}, new Date('2026-07-01T08:01:00Z'))
      await upsertActivityTrack(user, {
        activity_id: first,
        ewkt: 'SRID=4326;LINESTRING ZM(18 59 0 0, 18 59.01 0 30, 18 59.02 0 60)',
        full_resolution: false,
        source: 'strava',
      })
      await upsertActivityTrack(user, {
        activity_id: second,
        ewkt: twoPoint,
        full_resolution: true,
        source: 'garmin',
      })

      expect(await getActivityTrack(user, ['null', bare, first, second])).toMatchObject({
        activity_id: first,
        source: 'strava',
      })
      expect((await getActivityTrack(user, [bare, second, first]))?.activity_id).toBe(second)
      expect(await activityHasTrack(user, [bare, first])).toBe(true)
      expect(await activityHasTrack(user, [bare, 'null'])).toBe(false)
      expect(await getActivityTrack(user, [])).toBeNull()
      expect(await activityHasTrack(user, [])).toBe(false)
      expect(await findTrackOwnerId(user, ['null', bare, second, first])).toBe(second)
      expect(await findTrackOwnerId(user, [bare])).toBeNull()
      expect(await findTrackOwnerId(user, [])).toBeNull()
    })
  })

  describe('activityHasTrack', () => {
    test('agrees with getActivityTrack', async () => {
      const user = getTestUser()
      const tracked = await addActivity('garmin', 'garmin-1', {})
      const bare = await addActivity('garmin', 'garmin-2', {})
      const deleted = await addActivity('strava', 'strava-1', {})
      for (const id of [tracked, deleted]) {
        await upsertActivityTrack(user, {
          activity_id: id,
          ewkt: twoPoint,
          full_resolution: true,
          source: 'garmin',
        })
      }
      await query(user, `UPDATE activities SET deleted_at = NOW() WHERE id = $1`, [deleted])

      for (const id of [tracked, bare, deleted, 'merged:x', 'null']) {
        expect(await activityHasTrack(user, id)).toBe((await getActivityTrack(user, id)) !== null)
      }
      expect(await activityHasTrack(user, tracked)).toBe(true)
      expect(await activityHasTrack(user, bare)).toBe(false)
      expect(await activityHasTrack(user, deleted)).toBe(false)
    })
  })

  describe('getGarminTrackBackfillCandidates', () => {
    const detail = {
      activityDetailMetrics: [],
      activityId: 777,
      metricDescriptors: [{ key: 'directLatitude', metricsIndex: 0, unit: { key: 'dd' } }],
    }

    test('lists an activity with a stored detail and no track, until a track exists', async () => {
      const user = getTestUser()
      const id = await addActivity('garmin', 'garmin-act-777', { garmin_activity_id: 777 })
      await addActivity('garmin', 'garmin-act-888', { garmin_activity_id: 888 })
      await insertRawRecord(user, {
        data: detail,
        external_id: 'garmin-activity-detail-777',
        record_type: 'garmin_activity_detail',
        recorded_at: start,
        source: 'garmin',
      })

      const candidates = await getGarminTrackBackfillCandidates(user, { limit: 10 })
      expect(candidates).toEqual([{ activity_id: id, detail, end_time: end, start_time: start }])
      expect(await getGarminTrackBackfillCandidates(user, { after: start, limit: 10 })).toEqual([])

      await upsertActivityTrack(user, {
        activity_id: id,
        ewkt: twoPoint,
        full_resolution: true,
        source: 'garmin',
      })
      expect(await getGarminTrackBackfillCandidates(user, { limit: 10 })).toEqual([])
    })

    test('skips a detail without coordinates, lists one with only a polyline', async () => {
      const user = getTestUser()
      await addActivity('garmin', 'garmin-act-777', { garmin_activity_id: 777 })
      const polylineId = await addActivity('garmin', 'garmin-act-888', { garmin_activity_id: 888 })
      await insertRawRecord(user, {
        data: { activityDetailMetrics: [], activityId: 777, metricDescriptors: [{ key: 'directHeartRate' }] },
        external_id: 'garmin-activity-detail-777',
        record_type: 'garmin_activity_detail',
        recorded_at: start,
        source: 'garmin',
      })
      await insertRawRecord(user, {
        data: { activityId: 888, geoPolylineDTO: { polyline: [{ lat: 59.3, lon: 18.07, timestampGMT: 1 }] } },
        external_id: 'garmin-activity-detail-888',
        record_type: 'garmin_activity_detail',
        recorded_at: start,
        source: 'garmin',
      })
      const candidates = await getGarminTrackBackfillCandidates(user, { limit: 10 })
      expect(candidates.map((c) => c.activity_id)).toEqual([polylineId])
    })

    test('excludes deleted activities', async () => {
      const user = getTestUser()
      const id = await addActivity('garmin', 'garmin-act-777', { garmin_activity_id: 777 })
      await insertRawRecord(user, {
        data: detail,
        external_id: 'garmin-activity-detail-777',
        record_type: 'garmin_activity_detail',
        recorded_at: start,
        source: 'garmin',
      })
      await query(user, `UPDATE activities SET deleted_at = NOW() WHERE id = $1`, [id])
      expect(await getGarminTrackBackfillCandidates(user, { limit: 10 })).toEqual([])
    })
  })

  describe('getStravaTrackBackfillCandidates', () => {
    const storeStrava = async (externalId: string, data: Record<string, unknown>): Promise<void> =>
      insertRawRecord(getTestUser(), {
        data,
        external_id: externalId,
        record_type: 'strava_activity',
        recorded_at: start,
        source: 'strava',
      })

    test('lists an activity with a polyline and no track, until a track exists', async () => {
      const user = getTestUser()
      const id = await addActivity('strava', 'strava-activity-1', { strava_activity_id: 1 })
      await storeStrava('strava-activity-1', {
        elapsed_time: 3600,
        map: { polyline: 'abc', summary_polyline: 'a' },
      })
      const summaryOnly = await addActivity('strava', 'strava-activity-2', {}, end)
      await storeStrava('strava-activity-2', {
        elapsed_time: 1800,
        map: { polyline: '', summary_polyline: 'xyz' },
      })
      await addActivity('strava', 'strava-activity-3', {}, new Date(end.getTime() + 3_600_000))
      await storeStrava('strava-activity-3', { elapsed_time: 1800, map: { summary_polyline: '' } })

      expect(await getStravaTrackBackfillCandidates(user, { limit: 10 })).toEqual([
        { activity_id: id, elapsed_seconds: 3600, polyline: 'abc', start_time: start },
        { activity_id: summaryOnly, elapsed_seconds: 1800, polyline: 'xyz', start_time: end },
      ])
      expect(await getStravaTrackBackfillCandidates(user, { limit: 1 })).toHaveLength(1)
      expect(await getStravaTrackBackfillCandidates(user, { after: start, limit: 10 })).toHaveLength(1)

      await upsertActivityTrack(user, {
        activity_id: id,
        ewkt: twoPoint,
        full_resolution: false,
        source: 'strava',
      })
      expect((await getStravaTrackBackfillCandidates(user, { limit: 10 })).map((c) => c.activity_id)).toEqual(
        [summaryOnly],
      )
    })

    test('excludes deleted activities', async () => {
      const user = getTestUser()
      const id = await addActivity('strava', 'strava-activity-1', {})
      await storeStrava('strava-activity-1', { elapsed_time: 3600, map: { polyline: 'abc' } })
      await query(user, `UPDATE activities SET deleted_at = NOW() WHERE id = $1`, [id])
      expect(await getStravaTrackBackfillCandidates(user, { limit: 10 })).toEqual([])
    })
  })

  describe('rebuildActivityTrackFromLocations', () => {
    const at = (iso: string) => new Date(`2026-07-01T${iso}Z`)
    const ewktOf = (fixes: TrackFix[]) =>
      fixes.length < 2
        ? null
        : `SRID=4326;LINESTRING ZM(${fixes.map((f, i) => `${f.lon} ${f.lat} ${f.altitude ?? 0} ${i}`).join(', ')})`

    test('writes the full-resolution track from the live locations of the source in the span', async () => {
      const user = getTestUser()
      const id = await addActivity('google_fit', 'fit-1', {})
      await insertLocations(user, [
        { altitude: 10, lat: 59, lon: 18, source: 'google_fit', time: at('08:00:00') },
        { lat: 59.01, lon: 18, source: 'google_fit', time: at('08:10:00') },
        { lat: 59.02, lon: 18, source: 'google_fit', time: at('08:20:00') },
        { lat: 59.5, lon: 18, source: 'google_fit', time: at('09:30:00') },
        { lat: 59.6, lon: 18, source: 'owntracks', time: at('08:15:00') },
      ])
      await query(user, `UPDATE locations SET deleted_at = NOW() WHERE time = $1`, [at('08:20:00')])
      const span = { activity_id: id, end: end, source: 'google_fit', start }
      const seen: TrackFix[][] = []

      expect(
        await rebuildActivityTrackFromLocations(user, span, (fixes) => {
          seen.push(fixes)
          return ewktOf(fixes)
        }),
      ).toBe(true)
      expect(seen).toEqual([
        [
          { altitude: 10, lat: 59, lon: 18, time: at('08:00:00') },
          { altitude: null, lat: 59.01, lon: 18, time: at('08:10:00') },
        ],
      ])
      expect(await getActivityTrack(user, id)).toMatchObject({
        full_resolution: true,
        point_count: 2,
        source: 'google_fit',
      })

      await insertLocations(user, [{ lat: 59.03, lon: 18, source: 'google_fit', time: at('08:30:00') }])
      expect(await rebuildActivityTrackFromLocations(user, span, ewktOf)).toBe(true)
      expect((await getActivityTrack(user, id))?.point_count).toBe(3)
    })

    test('writes nothing when the builder has no track', async () => {
      const user = getTestUser()
      const id = await addActivity('google_fit', 'fit-1', {})

      expect(
        await rebuildActivityTrackFromLocations(
          user,
          { activity_id: id, end, source: 'google_fit', start },
          () => null,
        ),
      ).toBe(false)
      expect(await getActivityTrack(user, id)).toBeNull()
    })
  })

  describe('findActivitiesMissingTrackPoints', () => {
    const at = (iso: string) => new Date(`2026-07-01T${iso}Z`)
    const fixes = (...times: string[]) =>
      insertLocations(
        getTestUser(),
        times.map((time, i) => ({
          lat: 59 + i / 100,
          lon: 18,
          source: 'google_fit' as const,
          time: at(time),
        })),
      )
    const options = { limit: 10, types: ['running', 'walking'] }
    const range = { end: at('23:00:00'), start: at('00:00:00') }

    test('finds the activities whose own track lacks locations of their span', async () => {
      const user = getTestUser()
      const missing = await addActivity('google_fit', 'fit-missing', {}, at('01:00:00'))
      const complete = await addActivity('google_fit', 'fit-complete', {}, at('03:00:00'))
      await addActivity('google_fit', 'fit-one-fix', {}, at('05:00:00'))
      const covered = await addActivity('google_fit', 'fit-covered', {}, at('07:00:00'))
      await addActivity('strava', 'strava-1', {}, at('09:00:00'))
      await fixes(
        '01:10:00',
        '01:20:00',
        '03:10:00',
        '03:20:00',
        '05:10:00',
        '07:10:00',
        '07:20:00',
        '09:10:00',
        '09:20:00',
      )
      await upsertActivityTrack(user, {
        activity_id: complete,
        ewkt: 'SRID=4326;LINESTRING ZM(18 59 0 0, 18 59.01 0 60)',
        full_resolution: true,
        source: 'google_fit',
      })
      await upsertActivityTrack(user, {
        activity_id: covered,
        ewkt: twoPoint,
        full_resolution: true,
        source: 'garmin',
      })

      expect(await findActivitiesMissingTrackPoints(user, 'google_fit', range, options)).toEqual([
        { end_time: at('02:00:00'), id: missing, start_time: at('01:00:00') },
      ])

      await fixes('03:30:00')
      expect(
        (await findActivitiesMissingTrackPoints(user, 'google_fit', range, options)).map((a) => a.id),
      ).toEqual([missing, complete])
    })

    test('looks only at live activities of the types given that overlap the range, up to the limit', async () => {
      const user = getTestUser()
      const first = await addActivity('google_fit', 'fit-1', {}, at('01:00:00'))
      const second = await addActivity('google_fit', 'fit-2', {}, at('03:00:00'))
      const deleted = await addActivity('google_fit', 'fit-3', {}, at('05:00:00'))
      await query(user, `UPDATE activities SET deleted_at = NOW() WHERE id = $1`, [deleted])
      await query(user, `UPDATE activities SET activity_type = 'sleep' WHERE id = $1`, [second])
      await fixes('01:10:00', '01:20:00', '03:10:00', '03:20:00', '05:10:00', '05:20:00')

      expect(
        (await findActivitiesMissingTrackPoints(user, 'google_fit', range, options)).map((a) => a.id),
      ).toEqual([first])
      expect(
        await findActivitiesMissingTrackPoints(
          user,
          'google_fit',
          { end: at('01:59:59'), start: at('01:30:00') },
          options,
        ),
      ).toHaveLength(1)
      expect(
        await findActivitiesMissingTrackPoints(
          user,
          'google_fit',
          { end: at('00:59:00'), start: at('00:00:00') },
          options,
        ),
      ).toEqual([])
      expect(
        await findActivitiesMissingTrackPoints(user, 'google_fit', range, {
          ...options,
          types: ['running', 'sleep'],
        }),
      ).toHaveLength(2)
      expect(
        await findActivitiesMissingTrackPoints(user, 'google_fit', range, {
          limit: 1,
          types: ['running', 'sleep'],
        }),
      ).toEqual([expect.objectContaining({ id: first })])
    })
  })
})
