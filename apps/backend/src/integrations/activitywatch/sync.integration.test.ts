import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'

import { query } from '../../db/connection.ts'
import {
  deleteActivity,
  getScreentimeCategories,
  insertNote,
  insertOverride,
  insertScreentimeCategory,
  updateScreentimeCategory,
} from '../../db/index.ts'
import { adoptLegacyActivityWatchSpans } from '../../services/adopt-legacy-activitywatch-spans.ts'
import { recategorizeAll } from '../../services/screentime-categories.ts'
import { getTestUser, startTestDb, stopTestDb } from '../../test/db-test-helper.ts'
import { processActivityWatchEvents } from './sync.ts'

const at = (minute: number) => new Date(Date.UTC(2026, 0, 1, 12, minute))

const event = (minute: number, duration: number, title = 'code') => ({
  app: 'editor',
  duration,
  timestamp: new Date(Date.UTC(2026, 0, 1, 12, minute)).toISOString(),
  title,
})

describe('ActivityWatch imports', () => {
  beforeAll(startTestDb, 120_000)
  afterAll(stopTestDb)
  beforeEach(async () => {
    await query(getTestUser(), 'TRUNCATE activities, productivity, sync_state, screentime_categories CASCADE')
    await insertScreentimeCategory(getTestUser(), {
      name: ['Work'],
      rule_regex: 'editor',
      rule_type: 'regex',
    })
  })
  const push = (device: string, events: ReturnType<typeof event>[]) =>
    processActivityWatchEvents(getTestUser(), events, device)
  const spans = async () =>
    (
      await query(
        getTestUser(),
        `
    SELECT id, external_id, start_time, end_time, data->>'device_name' AS device FROM activities
      WHERE source = 'activitywatch' AND deleted_at IS NULL ORDER BY device, start_time`,
      )
    ).rows

  test('a stored rule that is no valid regular expression is skipped with one warning', async () => {
    const user = getTestUser()
    await insertScreentimeCategory(user, { name: ['Broken'], rule_regex: '(', rule_type: 'regex' })
    const tab = { duration_sec: 60, hostname: 'editor.example', offset_sec: 0 }

    const result = await processActivityWatchEvents(
      user,
      [{ ...event(1, 60), browser_segments: [tab] }],
      'desktop',
    )

    expect(result).toMatchObject({ records_stored: 1, status: 'success' })
    expect((await query(user, 'SELECT resolved_category FROM productivity')).rows).toEqual([
      { resolved_category: ['Work'] },
    ])
    const { rows } = await query(
      user,
      "SELECT message FROM audit_log WHERE level = 'warn' AND category = 'sync'",
    )
    expect(rows).toEqual([
      { message: 'Screen time category rules skipped: Broken (not a valid regular expression)' },
    ])
  })

  test('folds duplicate heartbeats, joins batches in either order, and isolates simultaneous devices', async () => {
    await push('desktop', [event(1, 30), event(1, 60), event(1, 40)])
    const [original] = await spans()
    await Promise.all([push('desktop', [event(0, 60)]), push('mobile', [event(0, 60)])])
    expect((await push('desktop', [event(1, 40, 'older snapshot')])).records_stored).toBe(0)
    const rows = await spans()
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({
      id: original.id,
      device: 'desktop',
      start_time: new Date(event(0, 0).timestamp),
      end_time: new Date(event(2, 0).timestamp),
    })
    expect(rows[1].external_id).not.toEqual(rows[0].external_id)
    expect(
      (
        await query(
          getTestUser(),
          'SELECT duration_sec, title FROM productivity WHERE device_name = $1 AND start_time = $2',
          ['desktop', event(1, 0).timestamp],
        )
      ).rows,
    ).toEqual([{ duration_sec: 60, title: 'code' }])
  })

  test('never revives a deleted raw observation or a deleted span, and preserves an override target', async () => {
    const user = getTestUser()
    await push('phone', [event(0, 60), event(30, 60), event(60, 60)])
    const [deleted, edited] = await spans()
    await deleteActivity(user, deleted.id)
    const override = await insertOverride(user, [edited.id], {
      activity_type: 'walking',
      start_time: edited.start_time,
      end_time: edited.end_time,
    })
    await query(user, 'UPDATE productivity SET deleted_at = now() WHERE start_time = $1', [
      event(60, 60).timestamp,
    ])
    await push('phone', [event(-1, 60), event(0, 60), event(30, 60), event(60, 120)])
    expect((await spans()).map((row) => row.start_time)).toEqual([
      new Date(event(-1, 60).timestamp),
      edited.start_time,
    ])
    expect(
      (
        await query(user, 'SELECT override_id FROM activity_override_targets WHERE target_id = $1', [
          edited.id,
        ])
      ).rows,
    ).toEqual([{ override_id: override?.id }])
    expect(
      (
        await query(user, 'SELECT duration_sec, deleted_at FROM productivity WHERE start_time = $1', [
          event(60, 60).timestamp,
        ])
      ).rows[0],
    ).toMatchObject({ duration_sec: 60, deleted_at: expect.any(Date) })
  })

  test.each([false, true])(
    'keeps a deleted span after its category is renamed (legacy: %s)',
    async (legacy) => {
      const user = getTestUser()
      await push('phone', [event(0, 60)])
      const [deleted] = await spans()
      const [category] = await getScreentimeCategories(user)
      if (legacy) {
        await query(user, "UPDATE activities SET data = data - 'category_id' WHERE id = $1", [deleted.id])
      }
      await deleteActivity(user, deleted.id)
      await updateScreentimeCategory(user, category.id, { name: ['Office'] })

      await recategorizeAll(user)
      expect(await spans()).toEqual([])
      expect(
        (
          await query(
            user,
            "SELECT deleted_at, data->>'category_path' AS category_path FROM activities WHERE id = $1",
            [deleted.id],
          )
        ).rows,
      ).toEqual([{ category_path: 'Work', deleted_at: expect.any(Date) }])
      expect((await push('phone', [event(0, 120)])).records_stored).toBe(1)
      expect(await spans()).toEqual([
        expect.objectContaining({
          end_time: new Date(event(2, 0).timestamp),
          start_time: new Date(event(1, 0).timestamp),
        }),
      ])
    },
  )

  test('acknowledges an unchanged replay without issuing span writes', async () => {
    const user = getTestUser()
    const batch = [event(0, 60)]
    await push('phone', batch)
    const before = await spans()
    await query(
      user,
      `CREATE FUNCTION reject_span_writes() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN RAISE EXCEPTION 'An unchanged replay attempted a span write'; END;
       $$;
       CREATE TRIGGER reject_span_writes BEFORE INSERT OR UPDATE ON activities
       FOR EACH STATEMENT EXECUTE FUNCTION reject_span_writes()`,
    )
    try {
      expect(await push('phone', batch)).toEqual({
        device_name: 'phone',
        records_stored: 0,
        status: 'success',
      })
      expect(await spans()).toEqual(before)
    } finally {
      await query(user, 'DROP TRIGGER reject_span_writes ON activities; DROP FUNCTION reject_span_writes()')
    }
  })

  test('reports the spans a late batch changed, beyond the batch that joined them', async () => {
    await push('phone', [event(0, 60)])
    const [first] = await spans()
    await push('phone', [event(4, 60)])

    const result = await push('phone', [event(2, 60)])

    expect(result.changed).toEqual({ end: at(5), start: at(0) })
    expect(await spans()).toEqual([
      expect.objectContaining({ id: first.id, start_time: at(0), end_time: at(5) }),
    ])
  })

  test('reports no change when the stored records leave every span as it was', async () => {
    await push('phone', [event(0, 600)])
    const result = await push('phone', [event(5, 60)])
    expect(result.records_stored).toBe(1)
    expect(result.changed).toBeUndefined()
  })

  test('migrates a legacy span when the replay stores no raw rows', async () => {
    const user = getTestUser()
    const batch = [event(0, 60)]
    await push('phone', batch)
    const before = await spans()
    await query(user, "UPDATE activities SET data = data - 'device_name' WHERE id = $1", [before[0].id])

    expect((await push('phone', batch)).records_stored).toBe(0)
    await adoptLegacyActivityWatchSpans(user)
    expect(await spans()).toEqual(before)
  })

  const makeLegacy = (id: string) =>
    query(
      getTestUser(),
      `UPDATE activities SET data = data - 'device_name' - 'category_id',
         external_id = 'activitywatch_' || floor(extract(epoch FROM start_time) * 1000)::bigint || '_' || activity_type
       WHERE id = $1`,
      [id],
    )
  const insertDeletedCopy = (id: string, start: Date, externalId: string, activityType?: string) =>
    query(
      getTestUser(),
      `INSERT INTO activities (source, external_id, activity_type, start_time, end_time, data, deleted_at)
       SELECT source, $2, coalesce($4, activity_type), $3, end_time, data, now() FROM activities WHERE id = $1`,
      [id, externalId, start, activityType ?? null],
    )

  test('adopts a legacy span whole over a soft-deleted legacy fragment of it', async () => {
    const user = getTestUser()
    await push('phone', [event(0, 300), event(5, 300)])
    const [original] = await spans()
    await makeLegacy(original.id)
    const [{ activity_type }] = (
      await query(user, 'SELECT activity_type FROM activities WHERE id = $1', [original.id])
    ).rows
    await insertDeletedCopy(original.id, at(5), `activitywatch_${+at(5)}_${activity_type}`)

    await push('phone', [event(60, 60)])
    await adoptLegacyActivityWatchSpans(user)

    expect((await spans()).filter((row) => row.start_time < at(10))).toEqual([
      expect.objectContaining({ id: original.id, start_time: at(0), end_time: at(10), device: 'phone' }),
    ])
  })

  test('adopts a legacy v2 span over its soft-deleted v1 twin', async () => {
    const user = getTestUser()
    await push('phone', [event(0, 600)])
    const [original] = await spans()
    await makeLegacy(original.id)
    await insertDeletedCopy(original.id, at(0), `activitywatch_${+at(0)}_Work`, 'screentime')

    await push('phone', [event(60, 60)])
    await adoptLegacyActivityWatchSpans(user)

    expect((await spans()).filter((row) => row.start_time < at(10))).toEqual([
      expect.objectContaining({ id: original.id, start_time: at(0), end_time: at(10), device: 'phone' }),
    ])
  })

  test('adoption notifies over the spans it changed, and not when it changed none', async () => {
    const user = getTestUser()
    await push('phone', [event(0, 60), event(30, 60)])
    const [first] = await spans()
    await makeLegacy(first.id)
    const notify = vi.fn()

    await adoptLegacyActivityWatchSpans(user, notify)
    expect(notify).toHaveBeenCalledExactlyOnceWith(user, '*', at(0), at(1))

    await query(user, "UPDATE activities SET data = data - 'device_name' WHERE id = $1", [first.id])
    const unchanged = vi.fn()
    await adoptLegacyActivityWatchSpans(user, unchanged)
    expect(unchanged).not.toHaveBeenCalled()
  })

  test('the adoption an upload starts notifies over the spans it changed', async () => {
    const user = getTestUser()
    await push('phone', [event(0, 60)])
    const [original] = await spans()
    await makeLegacy(original.id)
    const notify = vi.fn()

    const upload = await processActivityWatchEvents(user, [event(30, 60)], 'phone', false, notify)
    await adoptLegacyActivityWatchSpans(user)

    expect(upload.changed).toBeUndefined()
    expect(notify).toHaveBeenCalledExactlyOnceWith(user, '*', at(0), at(31))
  })

  test('an upload that finds legacy spans leaves them to a background adoption', async () => {
    const user = getTestUser()
    await push('phone', [event(0, 60)])
    const [original] = await spans()
    await makeLegacy(original.id)
    await query(
      user,
      `CREATE TABLE aw_test_writes (tbl text, tx bigint);
       CREATE FUNCTION aw_test_log_write() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN INSERT INTO aw_test_writes VALUES (TG_TABLE_NAME, txid_current()); RETURN NULL; END;
       $$;
       CREATE TRIGGER aw_test_log_write AFTER INSERT OR UPDATE ON activities
       FOR EACH STATEMENT EXECUTE FUNCTION aw_test_log_write();
       CREATE TRIGGER aw_test_log_write AFTER INSERT OR UPDATE ON productivity
       FOR EACH STATEMENT EXECUTE FUNCTION aw_test_log_write()`,
    )
    try {
      expect(await push('phone', [event(30, 60)])).toEqual({
        device_name: 'phone',
        records_stored: 1,
        status: 'success',
      })
      await adoptLegacyActivityWatchSpans(user)
      const writes = (await query<{ tbl: string; tx: string }>(user, 'SELECT tbl, tx FROM aw_test_writes'))
        .rows
      const uploads = new Set(writes.filter((w) => w.tbl === 'productivity').map((w) => w.tx))
      const spanWrites = writes.filter((w) => w.tbl === 'activities').map((w) => w.tx)
      expect(uploads.size).toBe(1)
      expect(spanWrites.length).toBeGreaterThan(0)
      expect(spanWrites.filter((tx) => uploads.has(tx))).toEqual([])
    } finally {
      await query(
        user,
        `DROP TRIGGER aw_test_log_write ON activities; DROP TRIGGER aw_test_log_write ON productivity;
         DROP FUNCTION aw_test_log_write(); DROP TABLE aw_test_writes`,
      )
    }
    expect(
      (
        await query(
          user,
          "SELECT id FROM activities WHERE source = 'activitywatch' AND NOT (data ? 'device_name')",
        )
      ).rows,
    ).toEqual([])
    expect(await spans()).toEqual([
      expect.objectContaining({ id: original.id, start_time: at(0), end_time: at(1), device: 'phone' }),
      expect.objectContaining({ start_time: at(30), end_time: at(31), device: 'phone' }),
    ])
  })

  test('retires a noted span while its records resolve to another category and revives it after', async () => {
    const user = getTestUser()
    const play = await insertScreentimeCategory(user, {
      name: ['Play'],
      rule_regex: 'game',
      rule_type: 'regex',
    })
    await push('phone', [event(0, 600)])
    const [noted] = await spans()
    await insertNote(user, 'activity', noted.id, 'standup')
    const [work] = (await getScreentimeCategories(user)).filter((c) => c.name[0] === 'Work')
    await updateScreentimeCategory(user, work.id, { rule_regex: 'nothing-matches' })
    await updateScreentimeCategory(user, play.id, { rule_regex: 'editor' })

    await recategorizeAll(user)

    const live = (
      await query(
        user,
        `SELECT id, start_time, end_time, data->>'category_path' AS category_path FROM activities
          WHERE source = 'activitywatch' AND deleted_at IS NULL`,
      )
    ).rows
    expect(live).toEqual([
      { id: expect.any(String), start_time: at(0), end_time: at(10), category_path: 'Play' },
    ])
    expect(
      (
        await query(
          user,
          "SELECT deleted_at, data->>'aw_retired_at' AS retired FROM activities WHERE id = $1",
          [noted.id],
        )
      ).rows,
    ).toEqual([{ deleted_at: expect.any(Date), retired: expect.any(String) }])

    await updateScreentimeCategory(user, play.id, { rule_regex: 'game' })
    await updateScreentimeCategory(user, work.id, { rule_regex: work.rule_regex })
    await recategorizeAll(user)

    expect(
      (
        await query(
          user,
          `SELECT id, start_time, end_time, data->>'category_path' AS category_path,
                  data ? 'aw_retired_at' AS retired FROM activities
            WHERE source = 'activitywatch' AND deleted_at IS NULL`,
        )
      ).rows,
    ).toEqual([{ id: noted.id, start_time: at(0), end_time: at(10), category_path: 'Work', retired: false }])
  })

  test('revives a retired noted span when its category returns with an earlier start', async () => {
    const user = getTestUser()
    const play = await insertScreentimeCategory(user, {
      name: ['Play'],
      rule_regex: 'game',
      rule_type: 'regex',
    })
    await push('phone', [event(0, 600)])
    const [noted] = await spans()
    await insertNote(user, 'activity', noted.id, 'standup')
    const [work] = (await getScreentimeCategories(user)).filter((c) => c.name[0] === 'Work')
    await updateScreentimeCategory(user, work.id, { rule_regex: 'nothing-matches' })
    await updateScreentimeCategory(user, play.id, { rule_regex: 'editor' })
    await recategorizeAll(user)
    await push('phone', [event(-2, 60)])

    await updateScreentimeCategory(user, play.id, { rule_regex: 'game' })
    await updateScreentimeCategory(user, work.id, { rule_regex: work.rule_regex })
    await recategorizeAll(user)

    expect(
      (
        await query(
          user,
          `SELECT id, start_time, end_time, data->>'category_path' AS category_path FROM activities
            WHERE source = 'activitywatch' AND deleted_at IS NULL`,
        )
      ).rows,
    ).toEqual([{ id: noted.id, start_time: at(-2), end_time: at(10), category_path: 'Work' }])
  })

  test('keeps a noted span frozen while an upload extends its session', async () => {
    const user = getTestUser()
    await push('phone', [event(0, 600)])
    const [noted] = await spans()
    await insertNote(user, 'activity', noted.id, 'standup')
    const row = async () => (await query(user, 'SELECT * FROM activities WHERE id = $1', [noted.id])).rows[0]
    const before = await row()

    await push('phone', [event(10, 300)])

    expect(await row()).toEqual(before)
    expect(await spans()).toEqual([
      expect.objectContaining({ id: noted.id, start_time: at(0), end_time: at(10) }),
      expect.objectContaining({ start_time: at(10), end_time: at(15) }),
    ])
  })

  test('a failed final state write rolls back observations and derived spans', async () => {
    const user = getTestUser()
    await query(
      user,
      "ALTER TABLE sync_state ADD CONSTRAINT reject_aw_test_state CHECK (data_type <> 'productivity:reject')",
    )
    try {
      await expect(push('reject', [event(0, 60)])).rejects.toThrow()
      expect(
        (await query(user, "SELECT * FROM productivity WHERE device_name = 'reject'")).rows,
      ).toHaveLength(0)
      expect(await spans()).toHaveLength(0)
      expect((await query(user, 'SELECT activity_type_name FROM screentime_categories')).rows).toEqual([
        { activity_type_name: null },
      ])
    } finally {
      await query(user, 'ALTER TABLE sync_state DROP CONSTRAINT reject_aw_test_state')
    }
    expect(await push('reject', [event(0, 60)])).toEqual({
      changed: { end: at(1), start: at(0) },
      device_name: 'reject',
      records_stored: 1,
      status: 'success',
    })
    expect(await spans()).toHaveLength(1)
  })

  test('keeps the longest of the events that share a start and an app', async () => {
    expect((await push('desktop', [event(1, 30), event(1, 60), event(1, 40)])).records_stored).toBe(1)
    expect(
      (await query(getTestUser(), "SELECT duration_sec FROM productivity WHERE device_name = 'desktop'"))
        .rows,
    ).toEqual([{ duration_sec: 60 }])
  })

  test('acknowledges an import with a 100-character device name', async () => {
    const device = 'd'.repeat(100)
    expect((await push(device, [event(0, 60)])).records_stored).toBe(1)
    expect(
      (await query(getTestUser(), "SELECT data_type FROM sync_state WHERE provider = 'activitywatch'")).rows,
    ).toEqual([{ data_type: `productivity:${device}` }])
  })

  test('stores an over-long app and NUL characters instead of failing the batch', async () => {
    const long = `${'é'.repeat(299)}😀`
    const result = await push('desktop', [
      { ...event(0, 60), app: long, title: 'a\u0000b' },
      { ...event(1, 60), app: 'edi\u0000tor', title: 'c' },
      { ...event(2, 60), app: '\u0000', title: 'dropped' },
    ])
    expect(result.records_stored).toBe(2)
    expect(
      (
        await query(
          getTestUser(),
          "SELECT activity, title FROM productivity WHERE device_name = 'desktop' ORDER BY start_time",
        )
      ).rows,
    ).toEqual([
      { activity: 'é'.repeat(255), title: 'ab' },
      { activity: 'editor', title: 'c' },
    ])
  })

  describe('clipped pieces from the earlier agent', () => {
    const clip = (offsetMs: number, duration: number) => ({
      app: 'editor',
      duration,
      timestamp: new Date(Date.UTC(2026, 0, 1, 12) + offsetMs).toISOString(),
      title: 'code',
    })
    const pieces = [clip(300, 299.7), clip(300_000, 300), clip(600_000, 100.9)]
    const original = clip(300, 700.6)
    const live = async (device: string) =>
      (
        await query(
          getTestUser(),
          `SELECT start_time, duration_sec FROM productivity
            WHERE device_name = $1 AND deleted_at IS NULL ORDER BY start_time`,
          [device],
        )
      ).rows as { start_time: Date; duration_sec: number }[]

    test('the whole event replaces its pieces, so the time is counted once', async () => {
      for (const p of pieces) await push('desktop', [p])
      expect((await push('desktop', [original])).records_stored).toBe(1)
      const rows = await live('desktop')
      expect(rows).toEqual([{ duration_sec: 701, start_time: new Date(original.timestamp) }])
      expect(rows.reduce((sum, r) => sum + r.duration_sec, 0)).toBe(Math.round(original.duration))
    })

    test('adjacent pieces never remove each other, in one batch or in several', async () => {
      await push('one-batch', pieces)
      for (const p of pieces) await push('separate', [p])
      expect(await live('one-batch')).toHaveLength(3)
      expect(await live('separate')).toHaveLength(3)
    })

    const shortAfterRoundedEnd = [clip(0, 10.6), clip(10_900, 1.2)]

    test('keeps an event that starts after the unrounded end but before the rounded one', async () => {
      await push('desktop', shortAfterRoundedEnd)
      for (const e of shortAfterRoundedEnd) await push('desktop', [e])
      expect(await live('desktop')).toHaveLength(2)
    })

    test('treats a mobile batch the same way', async () => {
      await processActivityWatchEvents(getTestUser(), shortAfterRoundedEnd, 'phone', true)
      expect(await live('phone')).toHaveLength(2)
    })
  })
})
