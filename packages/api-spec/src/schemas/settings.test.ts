import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  effectiveSyncStaleDays,
  pushedStaleAlertSources,
  staleAlertSourceIds,
} from './data-sources-overview.ts'
import {
  defaultSearchIndexing,
  searchIndexingKinds,
  updateSettingsInputSchema,
  userSettingsResponseSchema,
} from './settings.ts'

const update = (morning: string | null, last_call: string | null) =>
  updateSettingsInputSchema.safeParse({ goal_streak_reminders: { last_call, morning } })

describe('goal_streak_reminders in a settings update', () => {
  it('takes a morning plan before the last call, or either one off', () => {
    assert.equal(update('07:00', '18:00').success, true)
    assert.equal(update(null, '06:00').success, true)
    assert.equal(update('23:55', null).success, true)
    assert.equal(update(null, null).success, true)
  })

  it('refuses a morning plan at or after the last call', () => {
    for (const [morning, last_call] of [
      ['18:00', '18:00'],
      ['19:00', '18:00'],
    ]) {
      const result = update(morning, last_call)
      assert.equal(result.success, false)
      assert.deepEqual(
        result.error?.issues.map((issue) => [issue.path, issue.message]),
        [[['goal_streak_reminders'], 'The morning plan must be earlier than the last call']],
      )
    }
  })

  it('still reads a stored pair in reverse order', () => {
    const stored = userSettingsResponseSchema.shape.goal_streak_reminders.safeParse({
      last_call: '18:00',
      morning: '19:00',
    })
    assert.equal(stored.success, true)
  })
})

describe('search_indexing', () => {
  it('reads as all off when nothing is stored', () => {
    const parsed = userSettingsResponseSchema.shape.search_indexing.parse(undefined)
    assert.deepEqual(parsed, defaultSearchIndexing)
    assert.deepEqual(
      searchIndexingKinds.map((kind) => parsed[kind]),
      searchIndexingKinds.map(() => false),
    )
  })

  it('takes a partial update', () => {
    const parsed = updateSettingsInputSchema.safeParse({ search_indexing: { articles: true } })
    assert.equal(parsed.success, true)
    assert.deepEqual(parsed.data?.search_indexing, { articles: true })
    assert.equal(updateSettingsInputSchema.safeParse({ search_indexing: {} }).success, true)
  })

  it('refuses an unknown kind, a value that is not a boolean, and null', () => {
    for (const search_indexing of [{ blog: true }, { posts: 'yes' }, { profile: null }, null]) {
      assert.equal(updateSettingsInputSchema.safeParse({ search_indexing }).success, false)
    }
  })
})

describe('sync_stale_days', () => {
  const parse = (sync_stale_days: unknown) => updateSettingsInputSchema.safeParse({ sync_stale_days })

  it('takes days per source, 0 for off, null for the default, or null for all', () => {
    assert.equal(parse({ garmin: null, oura: 5, owntracks: 0 }).success, true)
    assert.equal(parse(null).success, true)
  })

  it('refuses sources without the alert and days out of range', () => {
    for (const value of [{ weather: 3 }, { aurboda: 3 }, { oura: -1 }, { oura: 366 }, { oura: 2.5 }]) {
      assert.equal(parse(value).success, false, JSON.stringify(value))
    }
  })

  it('fills in 3 days for pulled sources and 7 for pushed ones, and keeps a stored value', () => {
    const defaults = effectiveSyncStaleDays({})
    for (const source of staleAlertSourceIds) {
      assert.equal(defaults[source], pushedStaleAlertSources.has(source) ? 7 : 3, source)
    }
    const stored = effectiveSyncStaleDays({ oura: 0, owntracks: 2 })
    assert.equal(stored.oura, 0)
    assert.equal(stored.owntracks, 2)
    assert.equal(stored.garmin, 3)
  })
})
