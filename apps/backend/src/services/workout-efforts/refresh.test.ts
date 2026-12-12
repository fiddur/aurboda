import { type CustomMetricDefinition, type HrZoneThresholds, workoutEffortSource } from '@aurboda/api-spec'
import { describe, expect, test } from 'vitest'

import type { EffortWorkout } from './efforts.ts'

import {
  markWorkoutEffortsDirty,
  MAX_CHUNKS_PER_RUN,
  refreshWorkoutEfforts,
  type WorkoutEffortsDeps,
} from './refresh.ts'
import { CHUNK_MS, decodeState, effortRulesKey, WORKOUT_EFFORTS_STATE_NAME } from './state.ts'

const DAY = 24 * 60 * 60 * 1000
const MINUTE = 60 * 1000
const now = new Date('2026-12-01T12:00:00Z')
const ago = (ms: number) => new Date(now.getTime() - ms)
const later = (ms: number) => new Date(now.getTime() + ms)

const zones: HrZoneThresholds = { 1: 100, 2: 120, 3: 140, 4: 160, 5: 180 }

/** 2 minutes at 170 bpm, then 15 minutes at 130: a recovery of 40 and a steady effort of 17 minutes. */
const profile = (start: Date): [Date, number][] =>
  Array.from({ length: 12 + 90 }, (_, i) => [new Date(start.getTime() + i * 10_000), i < 12 ? 170 : 130])

const workout = (start: Date): EffortWorkout => ({
  end_time: new Date(start.getTime() + 30 * MINUTE),
  endurance: true,
  start_time: start,
})

const fakeWorld = (workouts: EffortWorkout[], options: { definitions?: CustomMetricDefinition[] } = {}) => {
  const world = {
    adopted: [] as string[],
    activityReads: 0,
    definitions: [...(options.definitions ?? [])],
    earliestReads: 0,
    hrReads: 0,
    log: [] as string[],
    onActivityRead: undefined as (() => Promise<void>) | undefined,
    ranges: [] as { end: Date; metrics: readonly string[]; start: Date }[],
    stamp: null as string | null,
    keepDeleted: new Set<boolean>(),
    sources: new Set<string>(),
    stored: new Map<string, number>(),
    tables: new Map<string, Map<string, number>>(),
    workouts,
    zones,
  }
  const deps: WorkoutEffortsDeps = {
    adoptCatalogMetric: async (_user, definition) => {
      world.log.push(`adopt ${definition.name}`)
      world.adopted.push(definition.name)
      const own = world.definitions.find((d) => d.name === definition.name)
      if (own) return own.unit
      world.definitions.push(definition)
      return definition.unit
    },
    getCustomMetricDefinitions: async () => [...world.definitions],
    getDerivedMetricStamp: async (_user, name) => (name === WORKOUT_EFFORTS_STATE_NAME ? world.stamp : null),
    getEarliestWorkoutStart: async () => {
      world.earliestReads++
      const starts = world.workouts.map((w) => w.start_time.getTime())
      return starts.length > 0 ? new Date(Math.min(...starts)) : undefined
    },
    getHeartRateBins: async (_user, windows) => {
      world.hrReads++
      return windows.map((w) => profile(w.start))
    },
    getHrZones: async () => world.zones,
    getWorkoutActivities: async (_user, start, end) => {
      world.activityReads++
      await world.onActivityRead?.()
      return world.workouts.filter((w) => w.start_time < end && (w.end_time ?? w.start_time) >= start)
    },
    mutateDerivedMetricStamp: async (_user, _name, mutate) => {
      world.stamp = mutate(world.stamp)
      return world.stamp
    },
    reconcileTimeSeries: async (_user, source, metrics, points, { keep_deleted, range }) => {
      world.log.push(`reconcile ${points.length}`)
      world.sources.add(source)
      world.keepDeleted.add(keep_deleted)
      world.ranges.push({ ...range, metrics })
      const table = world.tables.get(source) ?? new Map<string, number>()
      world.tables.set(source, table)
      for (const key of table.keys()) {
        const [metric, time] = key.split('|')
        if (
          metrics.includes(metric) &&
          Number(time) >= range.start.getTime() &&
          Number(time) < range.end.getTime()
        ) {
          table.delete(key)
        }
      }
      for (const p of points) {
        expect(p.source).toBe(source)
        table.set(`${p.metric}|${p.time.getTime()}`, p.value)
      }
      return { removed: 0, written: points.length }
    },
  }
  world.tables.set(workoutEffortSource, world.stored)
  const state = () => decodeState(world.stamp)
  const reset = () => {
    world.activityReads = 0
    world.earliestReads = 0
    world.hrReads = 0
    world.ranges = []
  }
  return { deps, reset, state, world }
}

const everyTenDays = (days: number): EffortWorkout[] =>
  Array.from({ length: Math.floor(days / 10) }, (_, i) => workout(ago((i + 1) * 10 * DAY + 2 * 60 * MINUTE)))

const fillAll = async (deps: WorkoutEffortsDeps, at = now) => {
  for (let run = 0; run < 20; run++) {
    if ((await refreshWorkoutEfforts('u', deps, at)).complete) return
  }
  throw new Error('never complete')
}

describe('refreshWorkoutEfforts', () => {
  test('the first run fills newest first and stops at the chunk budget', async () => {
    const { deps, state, world } = fakeWorld(everyTenDays(2 * 365))

    const result = await refreshWorkoutEfforts('u', deps, now)

    expect(result).toMatchObject({ chunks: MAX_CHUNKS_PER_RUN, complete: false })
    expect(world.ranges[0]).toMatchObject({ end: now, start: ago(CHUNK_MS) })
    expect(world.ranges.map((r) => r.start.getTime())).toEqual(
      world.ranges.map((r) => r.start.getTime()).toSorted((a, b) => b - a),
    )
    expect(state()).toMatchObject({
      computed_from: ago(MAX_CHUNKS_PER_RUN * CHUNK_MS).toISOString(),
      rechecked_at: now.toISOString(),
      rules: effortRulesKey(zones),
    })
    expect(state()?.complete).toBeUndefined()
  })

  test('the next run continues where it stopped, and the fill ends at the earliest workout', async () => {
    const workouts = everyTenDays(500)
    const { deps, reset, state, world } = fakeWorld(workouts)
    await refreshWorkoutEfforts('u', deps, now)
    reset()

    const second = await refreshWorkoutEfforts('u', deps, now)

    expect(world.ranges[0]?.end).toEqual(ago(MAX_CHUNKS_PER_RUN * CHUNK_MS))
    expect(second.complete).toBe(true)
    const earliest = new Date(Math.min(...workouts.map((w) => w.start_time.getTime())))
    expect(state()).toMatchObject({ complete: true, computed_from: earliest.toISOString() })
    expect(world.stored.size).toBe(2 * workouts.length)
    expect([...world.stored.values()].toSorted()).toEqual([
      ...Array.from({ length: workouts.length }, () => 17),
      ...Array.from({ length: workouts.length }, () => 40),
    ])
  })

  test('nothing due reads no activities, heart rate or metrics', async () => {
    const { deps, reset, world } = fakeWorld(everyTenDays(100))
    await fillAll(deps)
    reset()

    const result = await refreshWorkoutEfforts('u', deps, later(30 * MINUTE))

    expect(result).toEqual({ chunks: 0, complete: true, removed: 0, written: 0 })
    expect([world.activityReads, world.earliestReads, world.hrReads]).toEqual([0, 0, 0])
  })

  test('a dirty mark recomputes from the watermark only', async () => {
    const { deps, reset, state, world } = fakeWorld(everyTenDays(100))
    await fillAll(deps)
    reset()
    const at = later(30 * MINUTE)
    await markWorkoutEffortsDirty('u', ago(40 * DAY), deps.mutateDerivedMetricStamp)

    await refreshWorkoutEfforts('u', deps, at)

    expect(world.ranges.map((r) => [r.start, r.end])).toEqual([
      [ago(40 * DAY), new Date(ago(40 * DAY).getTime() + CHUNK_MS)],
      [new Date(ago(40 * DAY).getTime() + CHUNK_MS), at],
    ])
    expect(state()?.watermark).toBeUndefined()
    expect(world.earliestReads).toBe(0)
  })

  test('a mark made while a chunk is computed is not lost', async () => {
    const { deps, reset, state, world } = fakeWorld(everyTenDays(100))
    await fillAll(deps)
    reset()
    const at = later(30 * MINUTE)
    await markWorkoutEffortsDirty('u', ago(5 * DAY), deps.mutateDerivedMetricStamp)
    let marked = false
    world.onActivityRead = async () => {
      if (marked) return
      marked = true
      await markWorkoutEffortsDirty('u', ago(3 * DAY), deps.mutateDerivedMetricStamp)
    }

    await refreshWorkoutEfforts('u', deps, at)

    expect(world.ranges.map((r) => [r.start, r.end])).toEqual([
      [ago(5 * DAY), at],
      [ago(5 * DAY), at],
    ])
    expect(state()?.watermark).toBeUndefined()
  })

  test('a mark before the computed range reopens the fill', async () => {
    const { deps, reset, state, world } = fakeWorld(everyTenDays(100))
    await fillAll(deps)
    reset()
    const older = workout(ago(200 * DAY))
    world.workouts.push(older)
    await markWorkoutEffortsDirty('u', older.start_time, deps.mutateDerivedMetricStamp)

    await fillAll(deps, later(30 * MINUTE))

    expect(state()).toMatchObject({ complete: true, computed_from: older.start_time.toISOString() })
    expect(world.stored.get(`heart_rate_recovery|${older.start_time.getTime()}`)).toBe(40)
  })

  test('a zones change restarts from now', async () => {
    const { deps, reset, state, world } = fakeWorld(everyTenDays(100))
    await fillAll(deps)
    reset()
    world.zones = { ...zones, 4: 165 }
    const at = later(30 * MINUTE)

    await refreshWorkoutEfforts('u', deps, at)

    expect(world.ranges[0]).toMatchObject({ end: at, start: new Date(at.getTime() - CHUNK_MS) })
    expect(state()).toMatchObject({ complete: true, rules: effortRulesKey(world.zones) })
  })

  test('the workouts of the last 48 hours are rechecked at most hourly', async () => {
    const { deps, reset, world } = fakeWorld(everyTenDays(100))
    await fillAll(deps)
    reset()

    await refreshWorkoutEfforts('u', deps, later(30 * MINUTE))
    expect(world.ranges).toEqual([])

    const due = later(61 * MINUTE)
    await refreshWorkoutEfforts('u', deps, due)
    expect(world.ranges.map((r) => [r.start, r.end])).toEqual([[new Date(due.getTime() - 2 * DAY), due]])

    await refreshWorkoutEfforts('u', deps, later(90 * MINUTE))
    expect(world.ranges).toHaveLength(1)
  })

  test('the metrics are adopted before their first value, and not without values', async () => {
    const withValues = fakeWorld(everyTenDays(30))
    await fillAll(withValues.deps)
    expect(withValues.world.log.slice(0, 3)).toEqual([
      'adopt heart_rate_recovery',
      'adopt longest_steady_effort',
      'reconcile 4',
    ])

    const without = fakeWorld(everyTenDays(30))
    without.deps.getHeartRateBins = async (_user, windows) => windows.map(() => [])
    await fillAll(without.deps)
    expect(without.world.adopted).toEqual([])
    expect(without.world.ranges.length).toBeGreaterThan(0)
  })

  test("a user's own metric in another unit gets no values", async () => {
    const own: CustomMetricDefinition = {
      aggregation: 'avg',
      include_in_daily_summary: false,
      name: 'longest_steady_effort',
      unit: 'h',
    }
    const { deps, world } = fakeWorld(everyTenDays(30), { definitions: [own] })

    await fillAll(deps)

    expect(world.adopted).toEqual(['heart_rate_recovery'])
    expect(world.ranges.every((r) => r.metrics.join() === 'heart_rate_recovery')).toBe(true)
    expect([...world.stored.keys()].every((k) => k.startsWith('heart_rate_recovery|'))).toBe(true)
  })

  test('no workouts at all ends complete without reading heart rate', async () => {
    const { deps, state, world } = fakeWorld([])

    expect(await refreshWorkoutEfforts('u', deps, now)).toMatchObject({ chunks: 0, complete: true })

    expect(world.hrReads).toBe(0)
    expect(state()).toMatchObject({ complete: true, computed_from: now.toISOString() })
  })

  test('the reconcile is asked for the workout heart rate source only, so typed values stay', async () => {
    const workouts = everyTenDays(100)
    const { deps, world } = fakeWorld(workouts)
    const typed = new Map([
      [`heart_rate_recovery|${ago(15 * DAY).getTime()}`, 28],
      [`heart_rate_recovery|${workouts[0]?.start_time.getTime()}`, 31],
      [`longest_steady_effort|${ago(45 * DAY).getTime()}`, 35],
    ])
    world.tables.set('aurboda', new Map(typed))

    await fillAll(deps)

    expect([...world.sources]).toEqual(['workout_heart_rate'])
    expect(world.tables.get('aurboda')).toEqual(typed)
    expect(world.stored.size).toBe(2 * workouts.length)
  })

  test('every reconcile keeps the values the user deleted', async () => {
    const { deps, world } = fakeWorld(everyTenDays(100))
    await fillAll(deps)
    expect(world.ranges.length).toBeGreaterThan(0)
    expect([...world.keepDeleted]).toEqual([true])
  })

  test('a removed workout loses its stored values', async () => {
    const workouts = everyTenDays(100)
    const { deps, world } = fakeWorld(workouts)
    await fillAll(deps)
    const removed = workouts[3]
    if (!removed) throw new Error('no workout to remove')
    world.workouts = workouts.filter((w) => w !== removed)
    await markWorkoutEffortsDirty('u', removed.start_time, deps.mutateDerivedMetricStamp)

    await refreshWorkoutEfforts('u', deps, later(30 * MINUTE))

    expect(world.stored.has(`heart_rate_recovery|${removed.start_time.getTime()}`)).toBe(false)
    expect(world.stored.size).toBe(2 * (workouts.length - 1))
  })
})
