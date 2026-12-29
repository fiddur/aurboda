import { describe, expect, test } from 'vitest'

import type { Activity } from '../types.ts'

import {
  blendData,
  blendGroupData,
  leadingMembers,
  mergeGroupByPriority,
  mergeOverlappingActivities,
  pickOverrideWinner,
} from './merge.ts'

const garmin = (overrides: Partial<Activity> = {}): Activity => ({
  activity_type: 'meditation',
  end_time: new Date('2026-05-05T10:30:00Z'),
  id: 'garmin-id',
  source: 'garmin',
  start_time: new Date('2026-05-05T10:00:00Z'),
  title: 'Meditation',
  ...overrides,
})

const override = (overrides: Partial<Activity> = {}): Activity => ({
  activity_type: 'pipe_ceremony',
  end_time: new Date('2026-05-05T10:20:00Z'), // narrower than source
  id: 'aurboda-id',
  override_target_ids: ['garmin-id'],
  source: 'aurboda',
  start_time: new Date('2026-05-05T10:05:00Z'), // narrower than source
  title: 'Pipe ceremony',
  ...overrides,
})

const categoryMap = new Map<string, string>([
  ['meditation', 'meditation'],
  ['pipe_ceremony', 'wellness'],
])

describe('pickOverrideWinner', () => {
  test('returns the aurboda row whose override_target_ids names a member', () => {
    const ov = override()
    expect(pickOverrideWinner([garmin(), ov])).toBe(ov)
  })

  test('returns undefined when no member is an override', () => {
    const healthConnect = garmin({ id: 'health-connect-id', source: 'health_connect' })
    expect(pickOverrideWinner([garmin(), healthConnect])).toBeUndefined()
  })

  test('ignores an override whose target is not in the group', () => {
    expect(pickOverrideWinner([garmin(), override({ override_target_ids: ['elsewhere'] })])).toBeUndefined()
  })

  test('picks the earliest-starting override when two are in one group', () => {
    const later = override({ id: 'later-override' })
    const earlier = override({ id: 'earlier-override', start_time: new Date('2026-05-05T10:01:00Z') })
    expect(pickOverrideWinner([garmin(), later, earlier])).toBe(earlier)
  })
})

describe('mergeGroupByPriority', () => {
  test('blends data with the higher-priority source winning and fills the title from the first that has one', () => {
    const gravl = garmin({
      activity_type: 'strength_training',
      data: { calories: 250, sets: [{ reps: 8 }] },
      id: 'gravl-id',
      source: 'gravl',
      title: undefined,
    })
    const merged = mergeGroupByPriority([garmin({ data: { avg_hr: 110, calories: 300 } }), gravl])
    expect(merged.id).toBe('gravl-id')
    expect(merged.data).toEqual({ avg_hr: 110, calories: 250, sets: [{ reps: 8 }] })
    expect(merged.title).toBe('Meditation')
    expect(merged.source_ids).toEqual(['gravl-id', 'garmin-id'])
  })
})

describe('mergeOverlappingActivities — aurboda override semantics (#732 follow-up)', () => {
  test('override winner uses its own start/end times — not the source span', () => {
    // Daily summary bug: source's wider time window was leaking into the
    // merged result, so the user saw "10:00 – 10:30" instead of the
    // override's narrower edited "10:05 – 10:20".
    const merged = mergeOverlappingActivities([garmin(), override()], categoryMap)
    expect(merged).toHaveLength(1)
    expect(merged[0].start_time).toEqual(new Date('2026-05-05T10:05:00Z'))
    expect(merged[0].end_time).toEqual(new Date('2026-05-05T10:20:00Z'))
  })

  test('override winner uses its own activity_type (not the source type)', () => {
    const merged = mergeOverlappingActivities([garmin(), override()], categoryMap)
    expect(merged[0].activity_type).toBe('pipe_ceremony')
  })

  test('override winner uses its own title — source title does not fill in', () => {
    // Even when the override clears the title (empty string), the source
    // title must NOT leak through; that would be the same "edits vanished"
    // bug as the time-span case.
    const merged = mergeOverlappingActivities(
      [garmin({ title: 'Meditation' }), override({ title: '' })],
      categoryMap,
    )
    expect(merged[0].title).toBe('')
  })

  test('non-override merge still blends (cross-source pairing extends the span)', () => {
    // Sanity: the field-blending behaviour we suppressed for overrides is
    // intentional for the cross-source case (e.g. Garmin + Polar reporting
    // the same physical session — extend to the union of times).
    const polarLike = garmin({
      end_time: new Date('2026-05-05T10:35:00Z'),
      id: 'health-connect-id',
      source: 'health_connect',
      start_time: new Date('2026-05-05T09:55:00Z'),
    })
    const merged = mergeOverlappingActivities([garmin(), polarLike], categoryMap)
    expect(merged).toHaveLength(1)
    // Cross-source merge should still extend to the wider span.
    expect(merged[0].start_time).toEqual(new Date('2026-05-05T09:55:00Z'))
    expect(merged[0].end_time).toEqual(new Date('2026-05-05T10:35:00Z'))
  })

  test('override winner records source_ids for provenance', () => {
    const merged = mergeOverlappingActivities([garmin(), override()], categoryMap)
    expect(merged[0].source_ids).toContain('garmin-id')
    expect(merged[0].source_ids).toContain('aurboda-id')
  })

  test('multi-target override (#735) wins across the entire merged group', () => {
    // The case that motivated multi-target overrides: a cross-source merge
    // group of three sync rows (Garmin + Strava + Health Connect) all
    // claimed by one aurboda override at once.
    const garminRow = garmin({ id: 'garmin-id' })
    const stravaRow = garmin({
      id: 'strava-id',
      source: 'strava',
      start_time: new Date('2026-05-05T10:01:00Z'),
    })
    const healthConnectRow = garmin({
      id: 'hc-id',
      source: 'health_connect',
      start_time: new Date('2026-05-05T10:00:30Z'),
    })
    const multiOverride = override({
      id: 'aurboda-multi',
      override_target_ids: ['garmin-id', 'strava-id', 'hc-id'],
    })

    const merged = mergeOverlappingActivities(
      [garminRow, stravaRow, healthConnectRow, multiOverride],
      categoryMap,
    )
    // All four collapse into one group with the override winning.
    expect(merged).toHaveLength(1)
    expect(merged[0].id).toBe('aurboda-multi')
    expect(merged[0].activity_type).toBe('pipe_ceremony')
    expect(merged[0].source_ids?.sort()).toEqual(['aurboda-multi', 'garmin-id', 'hc-id', 'strava-id'].sort())
  })
})

describe('mergeOverlappingActivities — override target keeps its override through a same-type merge (#1259)', () => {
  // Garmin and Health Connect report the same session; the user edited the Garmin
  // row, so an override targets it. The cross-source pass groups override + target,
  // the same-type pass then adds the Health Connect row to that group — and must
  // keep the target in `source_ids`, or supersession clears its mark.
  const yogaMap = new Map<string, string>([['yoga', 'exercise']])
  const garminYoga = garmin({ activity_type: 'yoga', title: 'Yoga' })
  const overrideYoga = override({
    activity_type: 'yoga',
    end_time: new Date('2026-05-05T10:30:00Z'),
    start_time: new Date('2026-05-05T10:00:00Z'),
    title: 'Hand typed',
  })

  test('a later same-type row joins the group without dropping the target', () => {
    const healthConnect = garmin({
      end_time: new Date('2026-05-05T10:31:00Z'),
      id: 'hc-id',
      source: 'health_connect',
      start_time: new Date('2026-05-05T10:00:30Z'),
      activity_type: 'yoga',
    })
    const merged = mergeOverlappingActivities([garminYoga, overrideYoga, healthConnect], yogaMap)
    expect(merged).toHaveLength(1)
    expect(merged[0].id).toBe('aurboda-id')
    expect(merged[0].title).toBe('Hand typed')
    expect(merged[0].source_ids?.sort()).toEqual(['aurboda-id', 'garmin-id', 'hc-id'])
  })

  test('an earlier same-type row (e.g. a create-mode rule row) absorbs the group without dropping the target', () => {
    const ruleRow = garmin({
      activity_type: 'yoga',
      end_time: new Date('2026-05-05T10:30:00Z'),
      id: 'rule-id',
      source: 'deduction-rule',
      start_time: new Date('2026-05-05T09:59:00Z'),
    })
    const merged = mergeOverlappingActivities([garminYoga, overrideYoga, ruleRow], yogaMap)
    expect(merged).toHaveLength(1)
    expect(merged[0].source_ids?.sort()).toEqual(['aurboda-id', 'garmin-id', 'rule-id'])
  })
})

describe('mergeOverlappingActivities — Health Connect mindfulness session overlapping a Garmin meditation (#1341)', () => {
  const garminMeditation = garmin({
    end_time: new Date('2026-05-05T10:20:00Z'),
    start_time: new Date('2026-05-05T10:00:30Z'),
    title: 'Breathwork',
  })
  const hcMeditation = (overrides: Partial<Activity> = {}): Activity => ({
    activity_type: 'meditation',
    end_time: new Date('2026-05-05T10:21:00Z'),
    id: 'health-connect-id',
    source: 'health_connect',
    start_time: new Date('2026-05-05T10:00:00Z'),
    title: 'Meditation • What Is Real?',
    ...overrides,
  })

  test('merges into one activity spanning both', () => {
    const merged = mergeOverlappingActivities([garminMeditation, hcMeditation()], categoryMap)
    expect(merged).toHaveLength(1)
    expect(merged[0].activity_type).toBe('meditation')
    expect(merged[0].start_time).toEqual(new Date('2026-05-05T10:00:00Z'))
    expect(merged[0].end_time).toEqual(new Date('2026-05-05T10:21:00Z'))
    expect(merged[0].source_ids).toEqual(expect.arrayContaining(['garmin-id', 'health-connect-id']))
    expect(merged[0].source_ids).toHaveLength(2)
  })

  test('stays two activities when the sessions do not overlap', () => {
    const merged = mergeOverlappingActivities(
      [
        garminMeditation,
        hcMeditation({
          end_time: new Date('2026-05-05T10:35:00Z'),
          start_time: new Date('2026-05-05T10:25:00Z'),
        }),
      ],
      categoryMap,
    )
    expect(merged).toHaveLength(2)
    expect(merged.every((m) => m.source_ids === undefined)).toBe(true)
  })
})

describe('mergeOverlappingActivities — same-type rows that only touch (#981, #1488)', () => {
  const yoga = (overrides: Partial<Activity>): Activity => ({
    activity_type: 'yoga',
    end_time: new Date('2026-11-06T21:30:00Z'),
    id: 'first',
    source: 'manual',
    start_time: new Date('2026-11-06T21:00:00Z'),
    ...overrides,
  })
  const second = (overrides: Partial<Activity> = {}): Activity =>
    yoga({
      end_time: new Date('2026-11-06T22:00:00Z'),
      id: 'second',
      start_time: new Date('2026-11-06T21:30:00Z'),
      ...overrides,
    })

  test('two back-to-back manual sessions stay two activities', () => {
    const merged = mergeOverlappingActivities([yoga({}), second()])
    expect(merged.map((m) => m.id)).toEqual(['first', 'second'])
    expect(merged.every((m) => m.source_ids === undefined)).toBe(true)
  })

  test('stay apart with a category map too, across discrete sources', () => {
    const merged = mergeOverlappingActivities(
      [yoga({ source: 'aurboda' }), second({ source: 'garmin' })],
      new Map([['yoga', 'exercise']]),
    )
    expect(merged).toHaveLength(2)
  })

  test('a real overlap still merges', () => {
    const merged = mergeOverlappingActivities([
      yoga({}),
      second({ start_time: new Date('2026-11-06T21:29:00Z') }),
    ])
    expect(merged).toHaveLength(1)
    expect(merged[0].end_time).toEqual(new Date('2026-11-06T22:00:00Z'))
    expect(merged[0].source_ids).toEqual(['first', 'second'])
  })

  test('touching spans from a fragmenting source still join', () => {
    const merged = mergeOverlappingActivities([
      yoga({ activity_type: 'screentime', source: 'activitywatch' }),
      second({ activity_type: 'screentime', source: 'activitywatch' }),
    ])
    expect(merged).toHaveLength(1)
    expect(merged[0].start_time).toEqual(new Date('2026-11-06T21:00:00Z'))
    expect(merged[0].end_time).toEqual(new Date('2026-11-06T22:00:00Z'))
  })

  test('a fragmenting row on either side of the touch bridges it', () => {
    expect(mergeOverlappingActivities([yoga({ source: 'deduction-rule' }), second()])).toHaveLength(1)
    expect(mergeOverlappingActivities([yoga({}), second({ source: 'health_connect' })])).toHaveLength(1)
  })

  test('any source outside the discrete list bridges a touch, as before', () => {
    expect(mergeOverlappingActivities([yoga({ source: 'owntracks' }), second()])).toHaveLength(1)
  })

  test('the row ending the run decides, not the run’s first row', () => {
    // A manual session overlapped by a Health Connect fragment that ends it, then a manual
    // session touching that end: the fragment bridges the touch.
    const fragment = yoga({
      end_time: new Date('2026-11-06T21:30:00Z'),
      id: 'fragment',
      source: 'health_connect',
      start_time: new Date('2026-11-06T21:10:00Z'),
    })
    const shortManual = yoga({ end_time: new Date('2026-11-06T21:20:00Z') })
    expect(mergeOverlappingActivities([shortManual, fragment, second()])).toHaveLength(1)

    // The other way round: a fragment inside a manual session that ends the run, then a manual
    // session touching it — two discrete rows meet at the touch, so they stay apart.
    const inner = yoga({
      end_time: new Date('2026-11-06T21:20:00Z'),
      id: 'inner',
      source: 'health_connect',
      start_time: new Date('2026-11-06T21:05:00Z'),
    })
    const merged = mergeOverlappingActivities([yoga({}), inner, second()])
    expect(merged).toHaveLength(2)
    expect(merged[0].source_ids).toEqual(['first', 'inner'])
    expect(merged[1].id).toBe('second')
  })

  test('two point-in-time rows at the same instant still merge', () => {
    const point = yoga({ end_time: undefined })
    expect(mergeOverlappingActivities([point, { ...point, id: 'again' }])).toHaveLength(1)
  })
})

describe('blendData — sets imported from Garmin never hide logged sets', () => {
  const logged = [{ exercise: 'Bench Press', reps: 8 }]
  const fromGarmin = [{ exercise: 'Barbell Bench Press', reps: 7 }]
  const otherLogged = [{ exercise: 'Squat', reps: 5 }]

  test('garmin sets over logged sets keep the logged sets, without a sets_source', () => {
    expect(blendData({ a: 1, sets: logged }, { b: 2, sets: fromGarmin, sets_source: 'garmin' })).toEqual({
      a: 1,
      b: 2,
      sets: logged,
    })
  })

  test('logged sets over garmin sets win, and the garmin sets_source goes with its sets', () => {
    expect(blendData({ sets: fromGarmin, sets_source: 'garmin' }, { sets: logged })).toEqual({ sets: logged })
  })

  test('garmin over garmin: the later wins as today', () => {
    const later = [{ exercise: 'Later', reps: 1 }]
    expect(
      blendData({ sets: fromGarmin, sets_source: 'garmin' }, { sets: later, sets_source: 'garmin' }),
    ).toEqual({ sets: later, sets_source: 'garmin' })
  })

  test('logged over logged: the later wins as today', () => {
    expect(blendData({ sets: logged }, { sets: otherLogged })).toEqual({ sets: otherLogged })
  })

  test('garmin sets over an empty sets list take over', () => {
    expect(blendData({ sets: [] }, { sets: fromGarmin, sets_source: 'garmin' })).toEqual({
      sets: fromGarmin,
      sets_source: 'garmin',
    })
  })

  test('an over without a sets key keeps the pair from under', () => {
    expect(blendData({ sets: fromGarmin, sets_source: 'garmin' }, { average_hr: 120 })).toEqual({
      average_hr: 120,
      sets: fromGarmin,
      sets_source: 'garmin',
    })
    expect(blendData(undefined, { average_hr: 120 })).toEqual({ average_hr: 120 })
  })

  test("no stray sets_source is left next to the other side's sets", () => {
    expect(blendData({ sets: logged }, { sets: [], sets_source: 'garmin' })).toEqual({
      sets: [],
      sets_source: 'garmin',
    })
    expect(blendData({ sets_source: 'garmin' }, { sets: logged })).toEqual({ sets: logged })
  })

  test('garmin_sets_origin travels with the garmin sets that win', () => {
    const fit = { garmin_sets_origin: 'fit', sets: fromGarmin, sets_source: 'garmin' }
    expect(blendData({ average_hr: 120 }, fit)).toEqual({ average_hr: 120, ...fit })
    expect(blendData(fit, { average_hr: 120 })).toEqual({ average_hr: 120, ...fit })
  })

  test('garmin_sets_origin is dropped when logged sets win', () => {
    const fit = { garmin_sets_origin: 'fit', sets: fromGarmin, sets_source: 'garmin' }
    expect(blendData({ sets: logged }, fit)).toEqual({ sets: logged })
    expect(blendData(fit, { sets: logged })).toEqual({ sets: logged })
  })

  test('garmin_sets_origin is absent when the winning garmin sets carry none', () => {
    const fit = { garmin_sets_origin: 'fit', sets: fromGarmin, sets_source: 'garmin' }
    const later = [{ exercise: 'Barbell Bench Press', reps: 9 }]
    expect(blendData(fit, { sets: later, sets_source: 'garmin' })).toEqual({
      sets: later,
      sets_source: 'garmin',
    })
  })
})

describe('blendGroupData — a session logged in Aurboda next to the watch (#1777)', () => {
  const loggedSets = [
    { exercise: 'Bench Press', reps: 8, weight: 60 },
    { exercise: 'Squat', reps: 5, weight: 100 },
  ]
  const logged = (start: string) => ({
    data: { in_progress: false, sets: loggedSets },
    start_time: new Date(start),
  })
  const watch = (start: string) => ({
    data: {
      average_hr: 100,
      garmin_activity_id: 1,
      sets: [{ exercise: 'Unknown exercise', reps: 24 }],
      sets_source: 'garmin',
    },
    start_time: new Date(start),
  })

  test.each([
    ['logged first', [logged('2026-11-16T17:00:00Z'), watch('2026-11-16T17:00:04Z')]],
    ['watch first', [watch('2026-11-16T17:00:00Z'), logged('2026-11-16T17:00:04Z')]],
    ['given out of order', [watch('2026-11-16T17:00:04Z'), logged('2026-11-16T17:00:00Z')]],
  ])('%s: the logged sets win and the watch keys stay', (_, members) => {
    const data = blendGroupData(members)

    expect(data.sets).toEqual(loggedSets)
    expect(data).not.toHaveProperty('sets_source')
    expect(data).toMatchObject({ average_hr: 100, garmin_activity_id: 1, in_progress: false })
  })

  test('a member without data is skipped', () => {
    expect(
      blendGroupData([{ start_time: new Date('2026-11-16T16:59:00Z') }, logged('2026-11-16T17:00:00Z')]),
    ).toEqual({ in_progress: false, sets: loggedSets })
  })

  test('an empty group gives an empty object', () => {
    expect(blendGroupData([])).toEqual({})
  })
})

describe('mergeOverlappingActivities — a Garmin strength session with sets next to a Gravl log (#1652)', () => {
  const strengthMap = new Map<string, string>([['strength_training', 'exercise']])
  const gravlSets = [{ exercise: 'Bench Press', reps: 8, weight: 60 }]
  const garminSetList = [{ exercise: 'Barbell Bench Press', reps: 7, weight: 60 }]

  const garminRow = (start: string): Activity => ({
    activity_type: 'strength_training',
    data: { average_hr: 110, garmin_activity_id: 99, sets: garminSetList, sets_source: 'garmin' },
    end_time: new Date('2026-11-10T08:00:00Z'),
    id: 'garmin-strength',
    source: 'garmin',
    start_time: new Date(start),
    title: 'Strength',
  })

  const gravlRow = (start: string): Activity => ({
    activity_type: 'strength_training',
    data: { gravl_workout_id: 'w1', sets: gravlSets },
    end_time: new Date('2026-11-10T07:55:00Z'),
    id: 'gravl-strength',
    source: 'gravl',
    start_time: new Date(start),
    title: 'Push day',
  })

  test.each([
    ['Garmin first', '2026-11-10T07:00:00Z', '2026-11-10T07:02:00Z'],
    ['Gravl first', '2026-11-10T07:02:00Z', '2026-11-10T07:00:00Z'],
  ])(
    '%s: the merged session shows the Gravl sets and keeps the Garmin keys',
    (_, garminStart, gravlStart) => {
      const merged = mergeOverlappingActivities([garminRow(garminStart), gravlRow(gravlStart)], strengthMap)

      expect(merged).toHaveLength(1)
      expect(merged[0].data?.sets).toEqual(gravlSets)
      expect(merged[0].data).not.toHaveProperty('sets_source')
      expect(merged[0].data).toMatchObject({ average_hr: 110, garmin_activity_id: 99 })
    },
  )

  test('a Garmin row alone keeps its sets and their source', () => {
    const [merged] = mergeOverlappingActivities([garminRow('2026-11-10T07:00:00Z')], strengthMap)

    expect(merged.data).toMatchObject({ sets: garminSetList, sets_source: 'garmin' })
  })

  test("a cross-source group won by a Garmin row with sets keeps the member's logged sets", () => {
    const winner = { ...garminRow('2026-11-10T07:00:00Z'), activity_type: 'hiit' }
    const member = { ...gravlRow('2026-11-10T07:01:00Z'), source: 'health_connect' as const }

    const merged = mergeGroupByPriority([winner, member])

    expect(merged.id).toBe('garmin-strength')
    expect(merged.data?.sets).toEqual(gravlSets)
    expect(merged.data).not.toHaveProperty('sets_source')
    expect(merged.data).toMatchObject({ average_hr: 110 })
  })
})

describe('mergeOverlappingActivities — a live session overlapped by a synced one (#1690)', () => {
  const strengthMap = new Map<string, string>([['strength_training', 'exercise']])
  const live: Activity = {
    activity_type: 'strength_training',
    data: { in_progress: true, sets: [{ exercise: 'Bench Press', reps: 8, weight: 60 }] },
    id: 'live-strength',
    source: 'aurboda',
    start_time: new Date('2026-11-10T17:02:00Z'),
  }
  const watch: Activity = {
    activity_type: 'strength_training',
    data: { average_hr: 110 },
    end_time: new Date('2026-11-10T17:40:00Z'),
    id: 'watch-strength',
    source: 'garmin',
    start_time: new Date('2026-11-10T17:00:00Z'),
  }

  test('the open session stays its own row with its id, start time and in_progress', () => {
    const merged = mergeOverlappingActivities([watch, live], strengthMap)

    expect(merged.map((a) => a.id)).toEqual(['watch-strength', 'live-strength'])
    expect(merged[1]).toMatchObject({ data: live.data, start_time: live.start_time })
    expect(merged[1].source_ids).toBeUndefined()
  })

  test('once finished, it merges with the synced session', () => {
    const finished = {
      ...live,
      data: { ...live.data, in_progress: false },
      end_time: new Date('2026-11-10T17:45:00Z'),
    }

    const merged = mergeOverlappingActivities([watch, finished], strengthMap)

    expect(merged).toHaveLength(1)
    expect(merged[0].source_ids).toEqual(['watch-strength', 'live-strength'])
  })
})

describe('mergeOverlappingActivities — doses of a routine logged at one instant (#1892)', () => {
  const at = new Date('2026-11-21T07:00:00Z')
  const dose = (id: string, data: Activity['data'], overrides: Partial<Activity> = {}): Activity => ({
    activity_type: 'supplement',
    data,
    id,
    source: 'check_in',
    start_time: at,
    ...overrides,
  })
  const vitaminD = dose('vitamin-d', { dose: 50, substance: 'vitamin D' })
  const magnesium = dose('magnesium', { dose: 300, substance: 'magnesium' })

  test('two points with conflicting data stay two rows, each with its own id and data', () => {
    const merged = mergeOverlappingActivities([vitaminD, magnesium])
    expect(merged.map((m) => m.id)).toEqual(['vitamin-d', 'magnesium'])
    expect(merged.map((m) => m.data)).toEqual([vitaminD.data, magnesium.data])
    expect(merged.every((m) => m.source_ids === undefined)).toBe(true)
  })

  test('a point whose end equals its start counts as a point', () => {
    const merged = mergeOverlappingActivities([vitaminD, { ...magnesium, end_time: at }])
    expect(merged).toHaveLength(2)
  })

  test('complementary data still merges', () => {
    const merged = mergeOverlappingActivities([dose('a', { notes: 'x' }), dose('b', { dose: 1 })])
    expect(merged).toHaveLength(1)
    expect(merged[0].data).toEqual({ dose: 1, notes: 'x' })
    expect(merged[0].source_ids).toEqual(['a', 'b'])
  })

  test('keys starting with _ do not count as a conflict', () => {
    const merged = mergeOverlappingActivities([
      dose('a', { _user_edited: true, dose: 1 }),
      dose('b', { _user_edited: false, dose: 1 }),
    ])
    expect(merged).toHaveLength(1)
  })

  test('values are compared structurally', () => {
    const merged = mergeOverlappingActivities([
      dose('a', { items: [{ name: 'x' }] }),
      dose('b', { items: [{ name: 'x' }] }),
    ])
    expect(merged).toHaveLength(1)
  })

  test('a duplicate of the first dose joins it past a conflicting one', () => {
    const duplicate = { ...vitaminD, id: 'vitamin-d-again' }
    const merged = mergeOverlappingActivities([vitaminD, magnesium, duplicate])
    expect(merged).toHaveLength(2)
    expect(merged[0].id).toBe('vitamin-d')
    expect(merged[0].source_ids).toEqual(['vitamin-d', 'vitamin-d-again'])
    expect(merged[1].id).toBe('magnesium')
    expect(merged[1].source_ids).toBeUndefined()
  })

  describe('an aurboda override at the same instant with different data merges with its target', () => {
    const edited = dose(
      'override',
      { dose: 100, substance: 'vitamin D' },
      { override_target_ids: ['vitamin-d'], source: 'aurboda' },
    )

    test.each([
      ['without a category map', undefined],
      ['with a category map', new Map([['supplement', 'supplement']])],
    ])('%s', (_label, map) => {
      const merged = mergeOverlappingActivities([vitaminD, magnesium, edited], map)
      expect(merged).toHaveLength(2)
      const target = merged.find((m) => m.source_ids?.includes('vitamin-d'))
      expect(target?.source_ids?.toSorted()).toEqual(['override', 'vitamin-d'])
      expect(merged.find((m) => m.id === 'magnesium')?.source_ids).toBeUndefined()
    })
  })

  test('points at different starts are untouched', () => {
    const later = { ...magnesium, start_time: new Date('2026-11-21T07:05:00Z') }
    const merged = mergeOverlappingActivities([vitaminD, later])
    expect(merged.map((m) => m.id)).toEqual(['vitamin-d', 'magnesium'])
  })

  test('a span of the same type starting at the instant still absorbs the points', () => {
    const span = dose('span', { notes: 'routine' }, { end_time: new Date('2026-11-21T07:30:00Z') })
    const merged = mergeOverlappingActivities([span, vitaminD, magnesium])
    expect(merged).toHaveLength(1)
  })

  describe('a span at the instant absorbs every point there, whatever the row order', () => {
    const span = dose('span', { notes: 'routine' }, { end_time: new Date('2026-11-21T07:30:00Z') })

    test.each([
      ['span first', [span, vitaminD, magnesium]],
      ['span between the points', [vitaminD, span, magnesium]],
      ['span last', [vitaminD, magnesium, span]],
    ])('%s', (_label, rows) => {
      const merged = mergeOverlappingActivities(rows)
      expect(merged).toHaveLength(1)
      expect(merged[0].id).toBe('span')
      expect(merged[0].end_time).toEqual(span.end_time)
      expect(merged[0].source_ids?.toSorted()).toEqual(['magnesium', 'span', 'vitamin-d'])
    })

    test('the longer of two spans at the instant leads', () => {
      const short = dose('short', { notes: 'routine' }, { end_time: new Date('2026-11-21T07:10:00Z') })
      const merged = mergeOverlappingActivities([vitaminD, short, magnesium, span])
      expect(merged).toHaveLength(1)
      expect(merged[0].id).toBe('span')
      expect(merged[0].source_ids?.toSorted()).toEqual(['magnesium', 'short', 'span', 'vitamin-d'])
    })
  })
})

describe('mergeOverlappingActivities: a Sleep as Android sleep outranks the sleeps passed on from elsewhere', () => {
  /** A Withings night comes from its export, which holds a total per phase and no timeline. */
  const phases = (source: Activity['source']): Record<string, unknown> =>
    source === 'withings'
      ? { deep_sleep_seconds: 5400, light_sleep_seconds: 14_400, rem_sleep_seconds: 0 }
      : { stages: [{ stage: 4 }] }
  const sleep = (id: string, source: Activity['source'], start: string, end: string): Activity => ({
    activity_type: 'sleep',
    data: { ...phases(source), writer: id },
    end_time: new Date(end),
    id,
    source,
    start_time: new Date(start),
    title: id,
  })
  const recording = sleep('recording', 'sleep_as_android', '2026-05-01T22:00:00Z', '2026-05-02T06:00:00Z')

  test.each(['health_connect', 'withings', 'google_fit', 'google_health', 'apple_health'] as const)(
    'keeps its own times, title and stages over a %s sleep that starts earlier and ends later',
    (source) => {
      const copy = sleep('copy', source, '2026-05-01T21:45:00Z', '2026-05-02T07:00:00Z')
      for (const rows of [
        [copy, recording],
        [recording, copy],
      ]) {
        expect(mergeOverlappingActivities(rows)).toEqual([
          { ...recording, source_ids: ['recording', 'copy'] },
        ])
      }
    },
  )

  test('wins from a copy with the same start', () => {
    const copy = sleep('copy', 'health_connect', '2026-05-01T22:00:00Z', '2026-05-02T07:00:00Z')
    expect(mergeOverlappingActivities([copy, recording])[0]).toMatchObject({
      end_time: recording.end_time,
      id: 'recording',
    })
  })

  test('two recordings stay two sleeps under one copy over both, which goes to the longer overlap', () => {
    const first = sleep('first', 'sleep_as_android', '2026-05-03T22:00:00Z', '2026-05-03T23:00:00Z')
    const second = sleep('second', 'sleep_as_android', '2026-05-04T00:00:00Z', '2026-05-04T05:00:00Z')
    const copy = sleep('copy', 'withings', '2026-05-03T21:59:00Z', '2026-05-04T04:59:00Z')
    expect(mergeOverlappingActivities([copy, first, second])).toEqual([
      first,
      { ...second, source_ids: ['second', 'copy'] },
    ])
  })

  test('leaves a sleep that only touches the recording, or lies elsewhere, on its own', () => {
    const before = sleep('before', 'health_connect', '2026-05-01T20:00:00Z', '2026-05-01T22:00:00Z')
    const after = sleep('after', 'withings', '2026-05-02T06:00:00Z', '2026-05-02T07:30:00Z')
    const nap = sleep('nap', 'health_connect', '2026-05-02T14:00:00Z', '2026-05-02T15:00:00Z')
    expect(mergeOverlappingActivities([before, recording, after, nap])).toEqual([
      before,
      recording,
      after,
      nap,
    ])
  })

  test('merges with a Garmin sleep as any two sleeps do, by start', () => {
    const garminSleep = sleep('garmin', 'garmin', '2026-05-01T21:45:00Z', '2026-05-02T07:00:00Z')
    expect(mergeOverlappingActivities([recording, garminSleep])[0]).toMatchObject({
      id: 'garmin',
      source_ids: ['garmin', 'recording'],
    })
  })

  describe('a recording without sleep phases', () => {
    const estimate: Activity = { ...recording, data: { stages: [{ stage: 1 }] }, id: 'estimate' }
    const measured = sleep('measured', 'health_connect', '2026-05-01T22:30:00Z', '2026-05-02T05:45:00Z')

    test.each([
      ['the recording first', [estimate, measured]],
      ['the recording last', [measured, estimate]],
    ])('gives way to a passed-on sleep that has them: %s', (_name, rows) => {
      expect(mergeOverlappingActivities(rows)).toEqual([
        { ...measured, source_ids: ['measured', 'estimate'] },
      ])
    })

    test('gives way to a Withings night, which holds totals per phase', () => {
      const withings = sleep('withings', 'withings', '2026-05-01T22:30:00Z', '2026-05-02T05:45:00Z')
      expect(mergeOverlappingActivities([estimate, withings])).toEqual([
        { ...withings, source_ids: ['withings', 'estimate'] },
      ])
    })

    test.each([
      ['health_connect', { stages: [{ stage: 2 }] }],
      ['withings', { deep_sleep_seconds: 0, light_sleep_seconds: 0, total_sleep_duration: 0 }],
    ] as const)('still wins from a %s sleep without phases', (source, data) => {
      const plain: Activity = { ...measured, data, id: 'plain', source }
      expect(mergeOverlappingActivities([plain, estimate])).toEqual([
        { ...estimate, source_ids: ['estimate', 'plain'] },
      ])
    })

    test('and an earlier sleep without phases both give way to the one that has them', () => {
      const plain = sleep('plain', 'withings', '2026-05-01T21:00:00Z', '2026-05-02T07:30:00Z')
      delete plain.data
      const [night, ...rest] = mergeOverlappingActivities([plain, estimate, measured])
      expect(rest).toEqual([])
      expect(night).toMatchObject({ end_time: measured.end_time, id: 'measured', title: 'measured' })
      expect(night?.source_ids?.toSorted()).toEqual(['estimate', 'measured', 'plain'])
    })

    test('leads over a fragment of the night that has them, wherever it lies', () => {
      const first = sleep('first', 'health_connect', '2026-05-01T22:00:00Z', '2026-05-01T22:05:00Z')
      const half = sleep('half', 'withings', '2026-05-02T02:00:00Z', '2026-05-02T06:00:00Z')
      expect(mergeOverlappingActivities([first, estimate, half])).toEqual([
        { ...estimate, source_ids: ['estimate', 'first', 'half'] },
      ])
    })

    test('stays when a passed-on sleep covers another recording but only the edge of this one', () => {
      const covered = { ...estimate, end_time: new Date('2026-05-02T05:30:00Z'), id: 'covered' }
      const edge = {
        ...estimate,
        end_time: new Date('2026-05-02T08:00:00Z'),
        id: 'edge',
        start_time: new Date('2026-05-02T05:40:00Z'),
      }
      const rows = mergeOverlappingActivities([covered, edge, measured])
      expect(rows.flatMap((a) => a.source_ids ?? a.id).toSorted()).toEqual(['covered', 'edge', 'measured'])
      expect(rows.find((a) => a.source_ids?.includes('covered'))?.id).toBe('measured')
    })

    test('merges with a Garmin sleep by start, whichever has phases', () => {
      const garminSleep = sleep('garmin', 'garmin', '2026-05-01T23:00:00Z', '2026-05-02T05:00:00Z')
      expect(mergeOverlappingActivities([estimate, garminSleep])[0]).toMatchObject({ id: 'estimate' })
    })
  })

  describe('a recording the user edited', () => {
    const copy = sleep('copy', 'health_connect', '2026-05-01T22:00:00Z', '2026-05-02T07:00:00Z')
    const edit = (over: Partial<Activity> = {}): Activity => ({
      ...sleep('edit', 'aurboda', '2026-05-01T22:40:00Z', '2026-05-02T05:30:00Z'),
      override_target_ids: ['recording'],
      ...over,
    })

    test.each([
      ['with phases', recording, edit()],
      ['without phases', { ...recording, data: {} }, edit({ data: undefined })],
    ])('leads over the copy, as the user left it: %s', (_name, target, edited) => {
      for (const categories of [undefined, new Map([['sleep', 'sleep']])]) {
        const [night, ...rest] = mergeOverlappingActivities([copy, target, edited], categories)
        expect(rest).toEqual([])
        expect(night).toMatchObject({
          end_time: edited.end_time,
          id: 'edit',
          start_time: edited.start_time,
          title: 'edit',
        })
        expect(night?.data).toEqual(edited.data)
        expect(night?.source_ids?.toSorted()).toEqual(['copy', 'edit', 'recording'])
      }
    })

    test('takes along the copy it covers when its new times no longer overlap it', () => {
      const moved = edit({
        end_time: new Date('2026-05-02T10:00:00Z'),
        override_target_ids: ['recording', 'copy'],
        start_time: new Date('2026-05-02T08:00:00Z'),
      })
      for (const categories of [undefined, new Map([['sleep', 'sleep']])]) {
        const [night, ...rest] = mergeOverlappingActivities([copy, recording, moved], categories)
        expect(rest).toEqual([])
        expect(night).toMatchObject({ end_time: moved.end_time, id: 'edit', start_time: moved.start_time })
      }
    })

    test('stays apart from a copy that ends where it begins', () => {
      const before = sleep('before', 'health_connect', '2026-05-01T20:00:00Z', '2026-05-01T22:40:00Z')
      const rows = mergeOverlappingActivities([before, recording, edit()], new Map())
      expect(rows.map((a) => a.id)).toEqual(['before', 'edit'])
    })
  })

  describe('leadingMembers', () => {
    const copy = sleep('copy', 'health_connect', '2026-05-01T22:00:00Z', '2026-05-02T07:00:00Z')
    const estimate: Activity = { ...recording, data: { stages: [{ stage: 1 }] } }
    const garminSleep = sleep('garmin', 'garmin', '2026-05-01T21:45:00Z', '2026-05-02T05:00:00Z')
    const edit: Activity = { ...copy, id: 'edit', override_target_ids: ['recording'], source: 'aurboda' }

    test.each([
      ['the session with phases', [copy, recording], ['recording']],
      ['the copy with phases over a session without', [copy, estimate], ['copy']],
      ["the user's edit", [copy, recording, edit], ['edit']],
      [
        'a Garmin night and the session, without the copy',
        [garminSleep, copy, recording],
        ['garmin', 'recording'],
      ],
      ['every sleep where there is no session', [garminSleep, copy], ['garmin', 'copy']],
    ])('are %s', (_name, members, ids) => {
      expect(leadingMembers(members).map((a) => a.id)).toEqual(ids)
    })
  })

  test('changes nothing for sleeps without a recording', () => {
    const early = sleep('early', 'health_connect', '2026-05-01T21:45:00Z', '2026-05-02T05:00:00Z')
    const late = sleep('late', 'withings', '2026-05-01T22:15:00Z', '2026-05-02T06:30:00Z')
    expect(mergeOverlappingActivities([late, early])[0]).toMatchObject({
      end_time: late.end_time,
      id: 'early',
      source_ids: ['early', 'late'],
    })
  })
})
