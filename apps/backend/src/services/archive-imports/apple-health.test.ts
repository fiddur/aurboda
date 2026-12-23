import { describe, expect, test, vi } from 'vitest'

import { fakeArchiveImport } from '../../test/fake-archive-import-deps.ts'
import { sleepExternalId } from './apple-health-export.ts'
import { MAX_XML_PART_BYTES } from './apple-health.ts'
import {
  checkArchiveImportPaths,
  completeArchiveImport,
  importArchiveFile,
  startArchiveImport,
} from './index.ts'

const USER = 'alice'
const XML = 'apple_health_export/export.xml'
const part = (k: number) => `${XML}#${String(k).padStart(5, '0')}`
const ROUTE = 'apple_health_export/workout-routes/route_2024-05-01_7.00am.gpx'
const Q = 'HKQuantityTypeIdentifier'
const SLEEP = 'HKCategoryTypeIdentifierSleepAnalysis'
const V = 'HKCategoryValueSleepAnalysis'

const time = (iso: string) => iso.replace('T', ' ').replace('Z', ' +0000')

const rec = (type: string, start: string, end: string, value: string, unit = '', source = 'Watch') =>
  `<Record type="${type}" sourceName="${source}" unit="${unit}" startDate="${time(start)}" endDate="${time(end)}" value="${value}"/>`

const wrap = (...elements: string[]) => `<HealthData>\n${elements.join('\n')}\n</HealthData>\n`

const RUN = `<Workout workoutActivityType="HKWorkoutActivityTypeRunning" totalDistance="1" totalDistanceUnit="km" sourceName="Watch" startDate="${time('2024-05-01T05:00:00Z')}" endDate="${time('2024-05-01T05:10:00Z')}">
 <WorkoutRoute sourceName="Watch"><FileReference path="/workout-routes/route_2024-05-01_7.00am.gpx"/></WorkoutRoute>
</Workout>`

const MINDFUL = `<Record type="HKCategoryTypeIdentifierMindfulSession" sourceName="Breathe" startDate="${time('2024-05-01T19:00:00Z')}" endDate="${time('2024-05-01T19:05:00Z')}"/>`

const PART_ONE = wrap(
  rec(`${Q}HeartRate`, '2024-05-01T05:01:00Z', '2024-05-01T05:01:00Z', '140', 'count/min'),
  rec(`${Q}HeartRate`, '2024-05-01T05:02:00Z', '2024-05-01T05:02:00Z', '150', 'count/min'),
  rec(`${Q}BodyMass`, '2024-05-01T06:00:00Z', '2024-05-01T06:00:00Z', '176.37', 'lb', 'Scale'),
  rec(`${Q}StepCount`, '2024-05-01T05:00:00Z', '2024-05-01T05:02:00Z', '200', 'count'),
  rec(`${Q}StepCount`, '2024-05-01T05:00:00Z', '2024-05-01T05:01:00Z', '80', 'count', 'iPhone'),
  rec(`${Q}ActiveEnergyBurned`, '2024-05-01T05:00:00Z', '2024-05-01T05:01:00Z', '5', 'kcal'),
  rec(`${Q}ActiveEnergyBurned`, '2024-05-01T05:01:00Z', '2024-05-01T05:02:00Z', '5', 'kcal'),
  rec(`${Q}DietaryWater`, '2024-05-01T08:00:00Z', '2024-05-01T08:00:00Z', '250', 'mL'),
  rec(SLEEP, '2024-04-30T21:00:00Z', '2024-04-30T22:00:00Z', `${V}InBed`, '', 'iPhone'),
  rec(SLEEP, '2024-04-30T21:00:00Z', '2024-04-30T23:00:00Z', `${V}AsleepCore`),
  rec(SLEEP, '2024-04-30T23:00:00Z', '2024-05-01T00:00:00Z', `${V}AsleepDeep`),
  '<ActivitySummary dateComponents="2024-05-01" activeEnergyBurned="400"/>',
)

const PART_TWO = wrap(
  rec(SLEEP, '2024-05-01T00:00:00Z', '2024-05-01T00:20:00Z', `${V}Awake`),
  rec(SLEEP, '2024-05-01T00:20:00Z', '2024-05-01T04:00:00Z', `${V}AsleepREM`),
  RUN,
  MINDFUL,
)

const gpx = (startIso: string, points = 5) => {
  const start = Date.parse(startIso)
  const trkpts = Array.from(
    { length: points },
    (_, i) =>
      `<trkpt lat="${57.7 + i / 1000}" lon="11.9"><ele>${10 + i}</ele><time>${new Date(start + i * 60_000).toISOString()}</time></trkpt>`,
  ).join('')
  return `<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1" creator="Apple Health Export" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>Route</name><trkseg>${trkpts}</trkseg></trk></gpx>`
}

const base64 = (text: string) => Buffer.from(text).toString('base64')

const unwrap = <T>(result: { ok: true; value: T } | { ok: false; error: string }): T => {
  if (!result.ok) throw new Error(result.error)
  return result.value
}

const start = async (fake = fakeArchiveImport()) => {
  const run = await startArchiveImport(USER, 'apple_health', fake.deps)
  const send = async (path: string, content: string) =>
    unwrap(await importArchiveFile(USER, run.id, { content_base64: base64(content), path }, fake.deps))
  const check = async (paths: string[]) =>
    unwrap(await checkArchiveImportPaths(USER, run.id, paths, fake.deps))
  const complete = async () => unwrap(await completeArchiveImport(USER, run.id, fake.deps))
  const items = () => fake.items(run.id)
  return { check, complete, fake, items, run, send }
}

describe('Apple Health import', () => {
  test('needs export.xml and every route, and nothing else', async () => {
    const { check } = await start()
    expect(await check([XML, ROUTE, 'apple_health_export/export_cda.xml'])).toEqual({ needed: [XML, ROUTE] })
  })

  test('a part writes its samples, lists its sleep and stores its workouts and mindful sessions as items', async () => {
    const { fake, items, send } = await start()
    fake.timezone = 'Europe/Stockholm'

    const one = await send(part(1), PART_ONE)

    expect(one).toMatchObject({ outcome: 'imported', path: part(1) })
    expect(one.message).toBe(
      [
        '2 heart rate samples imported, 0 already in Aurboda',
        '1 weights imported, 0 already in Aurboda',
        '2 minutes of steps imported, 0 already in Aurboda',
        '1 sleep periods listed, stored at the end',
        '1 in-bed periods listed, stored at the end',
        'not read: ActiveEnergyBurned (2), ActivitySummary (1), DietaryWater (1)',
      ].join('; '),
    )
    expect(
      fake.timeSeries.map((p) => `${p.source} ${p.metric} ${p.time.toISOString().slice(11, 16)} ${p.value}`),
    ).toEqual([
      'apple_health heart_rate 05:01 140',
      'apple_health heart_rate 05:02 150',
      'apple_health weight 06:00 80',
      'apple_health steps 05:00 100',
      'apple_health steps 05:01 100',
    ])
    expect(fake.cumulativeWrites).toEqual([
      expect.objectContaining({
        options: { keep_greater: true },
        source: 'apple_health',
        timezone: 'Europe/Stockholm',
      }),
    ])
    expect(items().find((i) => i.outcome === 'indexed')).toMatchObject({
      data: { end_ms: Date.parse('2024-05-01T00:00:00Z'), source_name: 'Watch' },
      key: 'sleep:2024-04-30T21:00:00.000Z:Watch',
    })

    const two = await send(part(2), PART_TWO)
    expect(two.message).toBe(
      [
        '1 workouts imported, 0 already in Aurboda',
        '1 mindful sessions imported, 0 already in Aurboda',
        '1 sleep periods listed, stored at the end',
      ].join('; '),
    )
    expect(fake.activities.map((a) => [a.source, a.activity_type, a.title, a.data?.source_name])).toEqual([
      ['apple_health', 'running', 'Running', 'Watch'],
      ['apple_health', 'meditation', 'Mindful session', 'Breathe'],
    ])
    expect(items().find((i) => i.key.startsWith('workout:'))).toMatchObject({
      activity_id: fake.activities[0].id,
      key: 'workout:2024-05-01T05:00:00.000Z:Running:Watch',
      message: 'Running imported',
      outcome: 'imported',
    })
  })

  test('complete stores a night sent in two parts as one sleep', async () => {
    const { complete, fake, items, send } = await start()
    await send(part(1), PART_ONE)
    await send(part(2), PART_TWO)

    const run = await complete()

    expect(run.status).toBe('completed')
    const sleeps = fake.activities.filter((a) => a.activity_type === 'sleep')
    expect(sleeps).toHaveLength(1)
    expect(sleeps[0]).toMatchObject({
      data: { minutes_asleep: 400, minutes_awake: 20, source_name: 'Watch' },
      end_time: new Date('2024-05-01T04:00:00Z'),
      source: 'apple_health',
      start_time: new Date('2024-04-30T21:00:00Z'),
      title: 'Sleep',
    })
    expect(sleeps[0].data?.stages).toHaveLength(4)
    const nights = items().filter((i) => i.key.startsWith('sleep:'))
    expect(nights.map((i) => [i.outcome, i.activity_id])).toEqual([
      ['imported', sleeps[0].id],
      ['imported', sleeps[0].id],
    ])
    expect(items().find((i) => i.key.startsWith('in-bed:'))).toMatchObject({
      key: 'in-bed:2024-04-30T21:00:00.000Z:iPhone',
      message: 'Sleep stages of this night imported from Watch',
      outcome: 'duplicate',
    })
  })

  const inBed = (from: string, to: string) => rec(SLEEP, from, to, `${V}InBed`, '', 'iPhone')

  test('complete stores a night of only time in bed, sent in two parts, as one sleep', async () => {
    const { complete, fake, items, send } = await start()
    expect(await send(part(1), wrap(inBed('2017-03-01T22:00:00Z', '2017-03-02T03:00:00Z')))).toMatchObject({
      message: '1 in-bed periods listed, stored at the end',
      outcome: 'imported',
    })
    await send(part(2), wrap(inBed('2017-03-02T03:00:00Z', '2017-03-02T06:00:00Z')))

    await complete()

    expect(fake.activities).toHaveLength(1)
    expect(fake.activities[0]).toMatchObject({
      activity_type: 'sleep',
      data: { source_name: 'iPhone' },
      end_time: new Date('2017-03-02T06:00:00Z'),
      source: 'apple_health',
      start_time: new Date('2017-03-01T22:00:00Z'),
      title: 'Sleep (time in bed)',
    })
    expect(items().map((i) => [i.key, i.outcome, i.activity_id])).toEqual(
      expect.arrayContaining([
        ['in-bed:2017-03-01T22:00:00.000Z:iPhone', 'imported', fake.activities[0].id],
        ['in-bed:2017-03-02T03:00:00.000Z:iPhone', 'imported', fake.activities[0].id],
      ]),
    )

    const again = await start(fake)
    await again.send(part(1), wrap(inBed('2017-03-01T22:00:00Z', '2017-03-02T03:00:00Z')))
    await again.send(part(2), wrap(inBed('2017-03-02T03:00:00Z', '2017-03-02T06:00:00Z')))
    await again.complete()
    expect(
      again
        .items()
        .filter((i) => i.key.startsWith('in-bed:'))
        .map((i) => i.outcome),
    ).toEqual(['duplicate', 'duplicate'])
    expect(fake.activities).toHaveLength(1)
  })

  test('time in bed of a night whose only stages are awake is stored as time in bed', async () => {
    const { complete, fake, items, send } = await start()
    await send(part(1), wrap(rec(SLEEP, '2017-03-01T23:00:00Z', '2017-03-01T23:30:00Z', `${V}Awake`)))
    await send(part(2), wrap(inBed('2017-03-01T22:00:00Z', '2017-03-02T06:00:00Z')))

    await complete()

    expect(fake.activities.map((a) => a.title)).toEqual(['Sleep (time in bed)'])
    expect(fake.activities[0].data).toEqual({ source_name: 'iPhone' })
    expect(items().find((i) => i.key.startsWith('in-bed:'))?.outcome).toBe('imported')
  })

  test('time in bed of a night a Watch has stages of, sent in a later part, is a duplicate', async () => {
    const { complete, fake, items, send } = await start()
    await send(
      part(1),
      wrap(
        rec(SLEEP, '2017-03-01T22:30:00Z', '2017-03-02T02:00:00Z', `${V}AsleepCore`),
        rec(SLEEP, '2017-03-02T02:00:00Z', '2017-03-02T05:30:00Z', `${V}AsleepREM`),
      ),
    )
    await send(part(2), wrap(inBed('2017-03-01T22:00:00Z', '2017-03-02T06:00:00Z')))

    await complete()

    expect(fake.activities.map((a) => a.title)).toEqual(['Sleep'])
    expect(items().find((i) => i.key.startsWith('in-bed:'))).toMatchObject({
      message: 'Sleep stages of this night imported from Watch',
      outcome: 'duplicate',
    })
  })

  describe('a night with stages, over time in bed an earlier import stored', () => {
    const core = (from: string, to: string) => rec(SLEEP, from, to, `${V}AsleepCore`)
    const IN_BED = inBed('2017-03-01T22:00:00Z', '2017-03-02T06:00:00Z')
    const importAll = async (fake: ReturnType<typeof fakeArchiveImport>, ...records: string[]) => {
      const run = await start(fake)
      await run.send(part(1), wrap(...records))
      await run.complete()
      return run.items().filter((i) => !i.key.startsWith(XML))
    }
    const liveSleeps = (fake: ReturnType<typeof fakeArchiveImport>) =>
      fake.activities.filter((a) => fake.states.get(a.external_id ?? '') !== 'deleted')

    test('replaces it, and a later import does not bring it back', async () => {
      const fake = fakeArchiveImport()
      await importAll(fake, IN_BED)
      const [stored] = fake.activities
      fake.mutated.length = 0

      const items = await importAll(fake, core('2017-03-01T22:30:00Z', '2017-03-02T05:30:00Z'))
      expect(items).toMatchObject([
        { message: 'Sleep imported; time in bed of iPhone replaced', outcome: 'imported' },
      ])
      expect(fake.states.get(stored.external_id ?? '')).toBe('deleted')
      expect(liveSleeps(fake).map((a) => a.title)).toEqual(['Sleep'])
      expect(fake.mutated[0]).toMatchObject({ end: stored.end_time, start: stored.start_time })

      expect(await importAll(fake, IN_BED)).toMatchObject([
        { message: 'Sleep stages of this night imported from Watch', outcome: 'duplicate' },
      ])
      expect(liveSleeps(fake).map((a) => a.title)).toEqual(['Sleep'])
    })

    test('replaces one restored by hand again', async () => {
      const fake = fakeArchiveImport()
      const asleep = core('2017-03-01T22:30:00Z', '2017-03-02T05:30:00Z')
      await importAll(fake, IN_BED)
      await importAll(fake, asleep)
      fake.states.set(fake.activities[0].external_id ?? '', 'live')
      expect(liveSleeps(fake)).toHaveLength(2)

      expect(await importAll(fake, asleep)).toMatchObject([
        { message: 'Already in Aurboda; time in bed of iPhone replaced', outcome: 'duplicate' },
      ])
      expect(liveSleeps(fake).map((a) => a.title)).toEqual(['Sleep'])
    })

    test('is not stored by a later import when the night with stages is', async () => {
      const fake = fakeArchiveImport()
      await importAll(fake, core('2017-03-01T22:30:00Z', '2017-03-02T05:30:00Z'))

      expect(await importAll(fake, IN_BED)).toMatchObject([
        { message: 'Sleep stages of this night imported from Watch', outcome: 'duplicate' },
      ])
      expect(liveSleeps(fake).map((a) => a.title)).toEqual(['Sleep'])
      expect(
        await importAll(fake, IN_BED, inBed('2017-03-02T22:00:00Z', '2017-03-03T06:00:00Z')),
      ).toMatchObject([{ outcome: 'duplicate' }, { outcome: 'imported' }])
    })

    test('keeps it when the night with stages was deleted here', async () => {
      const fake = fakeArchiveImport()
      const asleep = core('2017-03-01T22:30:00Z', '2017-03-02T05:30:00Z')
      await importAll(fake, asleep)
      fake.states.set(fake.activities[0].external_id ?? '', 'deleted')
      await importAll(fake, IN_BED)

      expect(await importAll(fake, asleep)).toMatchObject([
        { message: 'Deleted in Aurboda', outcome: 'skipped' },
      ])
      expect(liveSleeps(fake).map((a) => a.title)).toEqual(['Sleep (time in bed)'])
    })

    test('stores both sleeps of a split night in its place', async () => {
      const fake = fakeArchiveImport()
      await importAll(fake, IN_BED)
      const items = await importAll(
        fake,
        core('2017-03-01T22:30:00Z', '2017-03-02T02:00:00Z'),
        core('2017-03-02T03:30:00Z', '2017-03-02T05:30:00Z'),
      )

      expect(items.map((i) => i.outcome)).toEqual(['imported', 'imported'])
      expect(liveSleeps(fake).map((a) => [a.title, a.data?.minutes_asleep])).toEqual([
        ['Sleep', 210],
        ['Sleep', 120],
      ])
    })

    test('is stored with its stages when it starts and ends within a minute of it', async () => {
      const fake = fakeArchiveImport()
      await importAll(fake, IN_BED)
      const [item] = await importAll(fake, core('2017-03-01T22:00:30Z', '2017-03-02T05:59:30Z'))

      expect(item.outcome).toBe('imported')
      expect(liveSleeps(fake)).toHaveLength(1)
      expect(liveSleeps(fake)[0].data?.stages).toHaveLength(1)
    })

    test('leaves other sleeps alone: of Apple Health with another id, of another source, and not overlapping', async () => {
      const fake = fakeArchiveImport()
      const night = {
        activity_type: 'sleep',
        data: { source_name: 'iPhone' },
        end_time: new Date('2017-03-02T06:00:00Z'),
        start_time: new Date('2017-03-01T22:00:00Z'),
        title: 'Sleep (time in bed)',
      } as const
      const inBedId = sleepExternalId({
        end_ms: night.end_time.getTime(),
        in_bed: true,
        source_name: 'iPhone',
        stages: [],
        start_ms: night.start_time.getTime(),
      })
      fake.activities.push(
        { ...night, external_id: 'apple-health-sleep-other', id: 'other-id', source: 'apple_health' },
        { ...night, external_id: inBedId, id: 'other-source', source: 'health_connect' },
      )
      await importAll(fake, inBed('2017-03-02T22:00:00Z', '2017-03-03T06:00:00Z'))

      expect(await importAll(fake, core('2017-03-01T22:30:00Z', '2017-03-02T05:30:00Z'))).toMatchObject([
        { message: 'Sleep imported', outcome: 'imported' },
      ])
      expect(liveSleeps(fake)).toHaveLength(4)
    })
  })

  const STRAVA_RIDE = `<Workout workoutActivityType="HKWorkoutActivityTypeCycling" duration="59.2" durationUnit="min" totalDistance="18.7" totalDistanceUnit="km" sourceName="Strava" startDate="${time('2016-06-27T04:32:58Z')}" endDate="${time('2016-06-27T04:32:58Z')}"/>`

  test('a workout the export lists twice is stored once, its item imported', async () => {
    const { fake, items, send } = await start()
    expect(await send(part(1), wrap(STRAVA_RIDE, STRAVA_RIDE))).toMatchObject({
      message: '1 workouts imported, 1 already in Aurboda',
      outcome: 'imported',
    })
    expect(fake.activities).toHaveLength(1)
    expect(fake.activities[0].end_time).toEqual(new Date('2016-06-27T05:32:10Z'))
    expect(items().find((i) => i.key.startsWith('workout:'))).toMatchObject({
      activity_id: fake.activities[0].id,
      message: 'Cycling imported',
      outcome: 'imported',
    })
  })

  test('two workouts that differ only in their end are both stored, and share an item', async () => {
    const { fake, items, send } = await start()
    const longer = STRAVA_RIDE.replace(
      `endDate="${time('2016-06-27T04:32:58Z')}"`,
      `endDate="${time('2016-06-27T07:00:00Z')}"`,
    )
    expect(await send(part(1), wrap(STRAVA_RIDE, longer))).toMatchObject({
      message: '2 workouts imported, 0 already in Aurboda',
      outcome: 'imported',
    })
    expect(fake.activities.map((a) => a.end_time)).toEqual([
      new Date('2016-06-27T05:32:10Z'),
      new Date('2016-06-27T07:00:00Z'),
    ])
    expect(items().filter((i) => i.key.startsWith('workout:'))).toMatchObject([
      { activity_id: fake.activities[1].id, message: 'Cycling imported', outcome: 'imported' },
    ])
  })

  test('a workout stored with no length gets the end its duration gives, once', async () => {
    const fake = fakeArchiveImport()
    const { send } = await start(fake)
    await send(part(1), wrap(STRAVA_RIDE.replace(' duration="59.2" durationUnit="min"', '')))
    expect(fake.activities[0].end_time).toEqual(new Date('2016-06-27T04:32:58Z'))

    const repair = await start(fake)
    expect(await repair.send(part(1), wrap(STRAVA_RIDE))).toMatchObject({
      message: '0 workouts imported, 1 updated, 0 already in Aurboda',
      outcome: 'updated',
    })
    expect(repair.items().find((i) => i.key.startsWith('workout:'))).toMatchObject({
      activity_id: fake.activities[0].id,
      message: 'Cycling: duration added from the export',
      outcome: 'updated',
    })
    expect(fake.activities).toHaveLength(1)
    expect(fake.activities[0].end_time).toEqual(new Date('2016-06-27T05:32:10Z'))
    expect(fake.mutated).toHaveLength(2)

    const again = await start(fake)
    expect(await again.send(part(1), wrap(STRAVA_RIDE))).toMatchObject({
      message: '0 workouts imported, 1 already in Aurboda',
      outcome: 'duplicate',
    })
  })

  test('a workout stored with a length keeps its end, whatever the duration of the export gives', async () => {
    const fake = fakeArchiveImport()
    await (await start(fake)).send(part(1), wrap(STRAVA_RIDE))
    const editedEnd = new Date('2016-06-27T06:00:00Z')
    fake.activities[0].end_time = editedEnd
    const updateActivity = vi.fn(fake.deps.appleHealth.updateActivity)
    fake.deps.appleHealth.updateActivity = updateActivity

    const again = await start(fake)
    expect(await again.send(part(1), wrap(STRAVA_RIDE))).toMatchObject({ outcome: 'duplicate' })
    expect(again.items().find((i) => i.key.startsWith('workout:'))).toMatchObject({
      message: 'Already in Aurboda',
      outcome: 'duplicate',
    })
    expect(updateActivity).not.toHaveBeenCalled()
    expect(fake.activities.map((a) => a.end_time)).toEqual([editedEnd])
  })

  test('a route becomes the track and locations of its workout', async () => {
    const { fake, send } = await start()
    await send(part(2), PART_TWO)

    const route = await send(ROUTE, gpx('2024-05-01T05:00:30Z'))

    const workout = fake.activities.find((a) => a.activity_type === 'running')
    expect(route).toMatchObject({
      activity_id: workout?.id,
      message: 'Route of Running imported; 5 locations',
      outcome: 'imported',
    })
    expect(fake.tracks).toEqual([
      expect.objectContaining({ activity_id: workout?.id, full_resolution: true, source: 'apple_health' }),
    ])
    expect(fake.locations.map((l) => l.source)).toEqual(Array(5).fill('apple_health'))

    const { send: sendAgain } = await start(fake)
    expect(await sendAgain(ROUTE, gpx('2024-05-01T05:00:30Z'))).toMatchObject({
      message: 'Route already in Aurboda',
      outcome: 'duplicate',
    })
  })

  test('a route without its workout in Aurboda is skipped', async () => {
    const { send } = await start()
    await send(part(2), PART_TWO)
    expect(await send(ROUTE, gpx('2024-05-01T12:00:00Z'))).toMatchObject({
      message: 'No workout for this route',
      outcome: 'skipped',
    })
  })

  test('a route goes to the nearest workout, past a mindful session that starts nearer', async () => {
    const { fake, send } = await start()
    const mindful = `<Record type="HKCategoryTypeIdentifierMindfulSession" sourceName="Breathe" startDate="${time('2024-05-01T05:00:50Z')}" endDate="${time('2024-05-01T05:05:00Z')}"/>`
    await send(part(1), wrap(RUN, mindful))

    const route = await send(ROUTE, gpx('2024-05-01T05:00:40Z'))

    const workout = fake.activities.find((a) => a.activity_type === 'running')
    expect(route).toMatchObject({ activity_id: workout?.id, outcome: 'imported' })
    expect(fake.tracks).toEqual([expect.objectContaining({ activity_id: workout?.id })])
  })

  test('a part sent again answers its first outcome; a new run finds everything there', async () => {
    const { complete, fake, send } = await start()
    const first = await send(part(2), PART_TWO)
    expect(await send(part(2), PART_TWO)).toMatchObject({ message: first.message, outcome: 'imported' })
    await complete()
    expect(fake.activities).toHaveLength(3)

    const again = await start(fake)
    expect(await again.send(part(2), PART_TWO)).toMatchObject({
      message: [
        '0 workouts imported, 1 already in Aurboda',
        '0 mindful sessions imported, 1 already in Aurboda',
        '1 sleep periods listed, stored at the end',
      ].join('; '),
    })
    await again.complete()
    expect(again.items().find((i) => i.key.startsWith('sleep:'))).toMatchObject({
      message: 'Already in Aurboda',
      outcome: 'duplicate',
    })
    expect(fake.activities).toHaveLength(3)
  })

  test('a workout Aurboda has from another source is a duplicate', async () => {
    const fake = fakeArchiveImport()
    fake.activities.push({
      activity_type: 'running',
      end_time: new Date('2024-05-01T05:10:20Z'),
      external_id: 'strava-activity-1',
      id: 'strava-row',
      source: 'strava',
      start_time: new Date('2024-05-01T04:59:50Z'),
    })
    const { items, send } = await start(fake)
    await send(part(1), wrap(RUN))
    expect(items().find((i) => i.key.startsWith('workout:'))).toMatchObject({
      activity_id: 'strava-row',
      message: 'Already in Aurboda from strava',
      outcome: 'duplicate',
    })
  })

  test('a part with nothing this import reads is skipped; one too large fails; one that is not XML fails', async () => {
    const { send } = await start()
    expect(
      await send(
        part(1),
        wrap(rec(`${Q}DietaryWater`, '2024-05-01T08:00:00Z', '2024-05-01T08:00:00Z', '1', 'L')),
      ),
    ).toMatchObject({
      message: 'not read: DietaryWater (1)',
      outcome: 'skipped',
    })
    expect(await send(part(2), `<HealthData>${' '.repeat(MAX_XML_PART_BYTES)}</HealthData>`)).toMatchObject({
      outcome: 'failed',
    })
    expect(await send(part(3), '<HealthData><Record type="a"></HealthData>')).toMatchObject({
      message: expect.stringMatching(/^Not well-formed XML: Expected closing tag 'Record'/),
      outcome: 'failed',
    })
  })
})
