import { effectiveSyncStaleDays } from '@aurboda/api-spec'
import { describe, expect, it, vi } from 'vitest'

import type { HealthConnectStream } from '../db/index.ts'

import { shiftDayKey } from './day-keys.ts'
import {
  type HealthConnectStreamAlertDeps,
  raiseHealthConnectStreamAlerts,
  type StoppedStreams,
  stoppedStreamsNotification,
  stoppedStreams,
} from './health-connect-stream-alerts.ts'

const TODAY = '2026-12-20'
const SAMSUNG = 'com.sec.android.app.shealth'
const PHONE = 'com.android.healthconnect.phone'
const N = 7

const ago = (days: number) => shiftDayKey(TODAY, -days)

/** A stream with a record every `every` days, `count` of them, the last one `last` days ago. */
const stream = (
  record_type: string,
  last: number,
  {
    app = SAMSUNG,
    count = 20,
    every = 1,
    received = last,
  }: { app?: string; count?: number; every?: number; received?: number | null } = {},
): HealthConnectStream => ({
  app,
  days: Array.from({ length: count }, (_, i) => ago(last + (count - 1 - i) * every)),
  last_received_day: received === null ? null : ago(received),
  record_type,
})

const everyDay = Array.from({ length: 60 }, (_, i) => ago(59 - i))

const stopped = (
  streams: HealthConnectStream[],
  { arrivalDays = everyDay, days = N, today = TODAY } = {},
): StoppedStreams[] => stoppedStreams({ arrivalDays, days, streams, today })

const types = (groups: StoppedStreams[]) => groups.map(({ record_types }) => record_types)

describe('stoppedStreams', () => {
  it('reports a stream once it has been quiet for the set days', () => {
    expect(stopped([stream('HeartRateRecord', 6)])).toEqual([])
    expect(stopped([stream('HeartRateRecord', 7)])).toEqual([
      {
        app: SAMSUNG,
        days: 7,
        earliest_last_day: ago(7),
        last_day: ago(7),
        quiet_since: ago(7),
        record_types: ['HeartRateRecord'],
      },
    ])
  })

  it('gives an occasional type twice the days', () => {
    expect(stopped([stream('WeightRecord', 13)])).toEqual([])
    expect(types(stopped([stream('WeightRecord', 14)]))).toEqual([['WeightRecord']])
  })

  it('waits twice the longest gap the stream had before', () => {
    const everyFifthDay = { count: 10, every: 5 }
    expect(stopped([stream('HeartRateRecord', 9, everyFifthDay)])).toEqual([])
    expect(types(stopped([stream('HeartRateRecord', 10, everyFifthDay)]))).toEqual([['HeartRateRecord']])
  })

  it('takes a type an app only writes during workouts as occasional', () => {
    const everyFourth = { app: 'com.strava', count: 10, every: 4 }
    const distance = stream('DistanceRecord', 8, everyFourth)
    const workouts = stream('ExerciseSessionRecord', 8, everyFourth)
    expect(types(stopped([distance]))).toEqual([['DistanceRecord']])
    expect(stopped([distance, workouts])).toEqual([])
    expect(types(stopped([distance, { ...workouts, app: SAMSUNG }]))).toEqual([['DistanceRecord']])
    expect(
      types(
        stopped([
          stream('DistanceRecord', 14, everyFourth),
          stream('ExerciseSessionRecord', 14, everyFourth),
        ]),
      ),
    ).toEqual([['DistanceRecord', 'ExerciseSessionRecord']])
  })

  it('takes the day after a workout as part of it, for one that goes past UTC midnight', () => {
    const everyFourth = { app: 'com.strava', count: 10, every: 4 }
    const distance = stream('DistanceRecord', 8, everyFourth)
    const pastMidnight = { ...distance, days: [...distance.days, ago(7)], last_received_day: ago(7) }
    const tomorrow = shiftDayKey(TODAY, 1)
    const nextDay = { arrivalDays: [...everyDay, tomorrow], today: tomorrow }
    expect(types(stopped([pastMidnight], nextDay))).toEqual([['DistanceRecord']])
    expect(stopped([pastMidnight, stream('ExerciseSessionRecord', 8, everyFourth)], nextDay)).toEqual([])
  })

  it('keeps a type with data every day daily, also with a workout every day', () => {
    expect(types(stopped([stream('HeartRateRecord', 7), stream('ExerciseSessionRecord', 7)]))).toEqual([
      ['HeartRateRecord'],
    ])
  })

  it('forgets a gap from before the 60 days up to the last record', () => {
    const recent = stream('HeartRateRecord', 7, { count: 60 })
    const withDay = (days: number) => ({ ...recent, days: [ago(days), ...recent.days.slice(20)] })
    expect(types(stopped([withDay(67)]))).toEqual([['HeartRateRecord']])
    expect(stopped([withDay(66)])).toEqual([])
  })

  it('watches only a stream with records on 7 days or more', () => {
    expect(stopped([stream('HeartRateRecord', 7, { count: 6 })])).toEqual([])
    expect(types(stopped([stream('HeartRateRecord', 7, { count: 7 })]))).toEqual([['HeartRateRecord']])
  })

  it('counts from the newest arrival when that is later than the newest record', () => {
    expect(stopped([stream('HeartRateRecord', 9, { received: 6 })])).toEqual([])
    expect(stopped([stream('HeartRateRecord', 9, { received: 7 })])).toEqual([
      {
        app: SAMSUNG,
        days: 7,
        earliest_last_day: ago(9),
        last_day: ago(9),
        quiet_since: ago(7),
        record_types: ['HeartRateRecord'],
      },
    ])
  })

  it('counts from the newest record when it is not known when it arrived', () => {
    expect(types(stopped([stream('HeartRateRecord', 7, { received: null })]))).toEqual([['HeartRateRecord']])
  })

  it('ignores a history import, which was over when it arrived', () => {
    expect(types(stopped([stream('HeartRateRecord', 14, { received: 7 })]))).toEqual([['HeartRateRecord']])
    expect(stopped([stream('HeartRateRecord', 15, { received: 7 })])).toEqual([])
  })

  it('ignores a stream that has been quiet for more than twice the days and a month', () => {
    expect(types(stopped([stream('HeartRateRecord', 44)]))).toEqual([['HeartRateRecord']])
    expect(stopped([stream('HeartRateRecord', 45)])).toEqual([])
  })

  it('needs Health Connect data to have arrived on 3 later days', () => {
    const heartRate = [stream('HeartRateRecord', 7)]
    expect(stopped(heartRate, { arrivalDays: [ago(8), ago(7), ago(6), ago(0)] })).toEqual([])
    expect(types(stopped(heartRate, { arrivalDays: [ago(6), ago(2), ago(0)] }))).toEqual([
      ['HeartRateRecord'],
    ])
  })

  it('raises nothing once Health Connect data has stopped arriving', () => {
    const weekly = [stream('WeightRecord', 14, { count: 9, every: 7 }), stream('HeartRateRecord', 8)]
    const arrivedUntil = (day: number) => ({ arrivalDays: everyDay.filter((key) => key <= ago(day)) })
    expect(stopped(weekly, arrivedUntil(8))).toEqual([])
    expect(stopped(weekly, arrivedUntil(2))).toEqual([])
    expect(types(stopped(weekly, arrivedUntil(1)))).toEqual([['WeightRecord'], ['HeartRateRecord']])
    expect(stopped(weekly, { arrivalDays: [] })).toEqual([])
  })

  it('never watches Aurboda, a missing app or a type without a label', () => {
    expect(
      stopped([
        stream('HeartRateRecord', 7, { app: 'net.aurboda' }),
        stream('HeartRateRecord', 7, { app: 'net.aurboda.debug' }),
        stream('HeartRateRecord', 7, { app: '' }),
        stream('MenstruationFlowRecord', 7),
        stream('SomethingNewRecord', 7),
      ]),
    ).toEqual([])
    expect(types(stopped([stream('HeartRateRecord', 7, { app: 'net.aurbodana' })]))).toEqual([
      ['HeartRateRecord'],
    ])
  })

  describe('the id Android gives the phone', () => {
    it('is left out, so a new id goes on where the old one stopped', () => {
      const streams = [
        stream('StepsRecord', 10, { app: `${PHONE}.abc` }),
        stream('StepsRecord', 0, { app: `${PHONE}.def`, count: 10 }),
      ]
      expect(stopped(streams)).toEqual([])
    })

    it('goes on from the name Android used before', () => {
      const streams = [
        stream('StepsRecord', 10, { app: 'android' }),
        stream('StepsRecord', 0, { app: `${PHONE}.def`, count: 10 }),
      ]
      expect(stopped(streams)).toEqual([])
      expect(stopped([stream('StepsRecord', 7, { app: 'android' })])).toMatchObject([{ app: PHONE }])
    })

    it('joins the days and takes the later arrival', () => {
      const streams = [
        stream('StepsRecord', 8, { app: `${PHONE}.def`, count: 4, received: 7 }),
        stream('StepsRecord', 11, { app: `${PHONE}.abc`, count: 4, received: null }),
      ]
      expect(stopped(streams)).toEqual([
        {
          app: PHONE,
          days: 7,
          earliest_last_day: ago(8),
          last_day: ago(8),
          quiet_since: ago(7),
          record_types: ['StepsRecord'],
        },
      ])
    })
  })

  describe('types that stopped together', () => {
    it('are one group, in the order of the table, with the fewest quiet days', () => {
      expect(
        stopped([
          stream('SleepSessionRecord', 8),
          stream('OxygenSaturationRecord', 9),
          stream('StepsRecord', 11),
        ]),
      ).toEqual([
        {
          app: SAMSUNG,
          days: 8,
          earliest_last_day: ago(11),
          last_day: ago(8),
          quiet_since: ago(8),
          record_types: ['StepsRecord', 'OxygenSaturationRecord', 'SleepSessionRecord'],
        },
      ])
    })

    it('split where more than 2 days lie between', () => {
      expect(types(stopped([stream('HeartRateRecord', 11), stream('StepsRecord', 8)]))).toEqual([
        ['HeartRateRecord'],
        ['StepsRecord'],
      ])
    })

    it('are apart per app', () => {
      const other = stream('StepsRecord', 8, { app: 'com.strava' })
      expect(stopped([stream('HeartRateRecord', 8), other]).map(({ app }) => app)).toEqual([
        SAMSUNG,
        'com.strava',
      ])
    })

    it('wait for a type that went quiet up to 2 days later', () => {
      const heartRate = stream('HeartRateRecord', 8)
      expect(stopped([heartRate, stream('StepsRecord', 6)])).toEqual([])
      expect(types(stopped([heartRate, stream('StepsRecord', 5)]))).toEqual([['HeartRateRecord']])
      expect(types(stopped([heartRate, stream('StepsRecord', 6, { app: 'com.strava' })]))).toEqual([
        ['HeartRateRecord'],
      ])
    })

    it('do not wait for a history import', () => {
      const imported = stream('StepsRecord', 40, { received: 6 })
      expect(types(stopped([stream('HeartRateRecord', 8), imported]))).toEqual([['HeartRateRecord']])
    })

    it('keep their day when an occasional type that stopped no later passes its longer limit', () => {
      const streams = [stream('HeartRateRecord', 7), stream('WeightRecord', 8)]
      expect(stopped(streams)).toMatchObject([{ quiet_since: ago(7), record_types: ['HeartRateRecord'] }])
      expect(
        stopped(streams, {
          arrivalDays: [...everyDay, shiftDayKey(TODAY, 6)],
          today: shiftDayKey(TODAY, 6),
        }),
      ).toMatchObject([{ quiet_since: ago(7), record_types: ['HeartRateRecord', 'WeightRecord'] }])
    })

    it('name a daily type whose own limit is a little longer', () => {
      const oneLongGap = (last: number) => {
        const recent = stream('OxygenSaturationRecord', last)
        return { ...recent, days: [ago(last + 23), ...recent.days] }
      }
      const both = { record_types: ['HeartRateRecord', 'OxygenSaturationRecord'] }
      expect(stopped([oneLongGap(7)])).toEqual([])
      expect(stopped([oneLongGap(7), stream('HeartRateRecord', 7)])).toMatchObject([both])
      expect(stopped([oneLongGap(7), stream('HeartRateRecord', 8)])).toMatchObject([both])
    })

    it('leave out a daily type that is often away for longer', () => {
      const irregular = stream('OxygenSaturationRecord', 7, { count: 8, every: 8 })
      expect(types(stopped([irregular, stream('HeartRateRecord', 7)]))).toEqual([['HeartRateRecord']])
    })

    it('keep their day whether or not a weekly type between two records is quiet too', () => {
      const heartRate = stream('HeartRateRecord', 9)
      const weekly = { count: 9, every: 7 }
      const expected = [{ quiet_since: ago(9), record_types: ['HeartRateRecord'] }]
      expect(stopped([heartRate, stream('WeightRecord', 7, weekly)])).toMatchObject(expected)
      expect(stopped([heartRate, stream('WeightRecord', 0, weekly)])).toMatchObject(expected)
    })
  })
})

describe('stoppedStreamsNotification', () => {
  const group = (record_types: string[], app = SAMSUNG): StoppedStreams => ({
    app,
    days: 7,
    earliest_last_day: '2026-12-10',
    last_day: '2026-12-10',
    quiet_since: '2026-12-11',
    record_types,
  })
  const checks =
    'Check that Samsung Health still syncs and may write to Health Connect, and that Aurboda may read it. You can change or turn off this alert on the Aurboda Android page.'

  it('names two types', () => {
    expect(stoppedStreamsNotification(group(['HeartRateRecord', 'OxygenSaturationRecord']))).toEqual({
      body: `Its last heart rate and blood oxygen through Health Connect are from 2026-12-10, while other data still arrives. ${checks}`,
      data: {
        app: SAMSUNG,
        days: 7,
        last_day: '2026-12-10',
        record_types: ['HeartRateRecord', 'OxygenSaturationRecord'],
        source: 'android_app',
      },
      dedupe_key: `sync_stale:health_connect:${SAMSUNG}:2026-12-11`,
      link: '/data-sources/android-app',
      title: 'Samsung Health has sent no heart rate or blood oxygen for 7 days',
      type: 'sync_stale',
    })
  })

  it('names one type, in the singular or the plural', () => {
    expect(stoppedStreamsNotification(group(['HeartRateRecord']))).toMatchObject({
      body: `Its last heart rate through Health Connect is from 2026-12-10, while other data still arrives. ${checks}`,
      title: 'Samsung Health has sent no heart rate for 7 days',
    })
    expect(stoppedStreamsNotification(group(['ExerciseSessionRecord'])).body).toContain(
      'Its last workouts through Health Connect are from 2026-12-10',
    )
  })

  it('says so when the types ended on different days', () => {
    const { body } = stoppedStreamsNotification({
      ...group(['HeartRateRecord', 'OxygenSaturationRecord']),
      earliest_last_day: '2026-12-09',
    })
    expect(body).toContain('are from 2026-12-10 or earlier, while other data still arrives.')
  })

  it('counts three types and more in the title and names them in the text', () => {
    expect(
      stoppedStreamsNotification(group(['StepsRecord', 'HeartRateRecord', 'SleepSessionRecord'])),
    ).toMatchObject({
      body: expect.stringContaining('Its last steps, heart rate and sleep through Health Connect are from'),
      title: 'Samsung Health has sent none of 3 kinds of data for 7 days',
    })
  })

  it('points to Android itself for the phone', () => {
    expect(stoppedStreamsNotification(group(['StepsRecord'], PHONE))).toMatchObject({
      body: 'Its last steps through Health Connect are from 2026-12-10, while other data still arrives. Android writes these itself: check that Health Connect still counts them, and that Aurboda may read them. You can change or turn off this alert on the Aurboda Android page.',
      title: 'Your phone has sent no steps for 7 days',
    })
  })

  it('shows the package name of an app it does not know, and cuts it in the key', () => {
    const app = `com.example.${'a'.repeat(250)}`
    expect(stoppedStreamsNotification(group(['StepsRecord'], app))).toMatchObject({
      dedupe_key: `sync_stale:health_connect:${app.slice(0, 200)}:2026-12-11`,
      title: `${app} has sent no steps for 7 days`,
    })
  })
})

describe('raiseHealthConnectStreamAlerts', () => {
  const NOW = new Date(`${TODAY}T06:37:00Z`)
  const makeDeps = (patch: Partial<HealthConnectStreamAlertDeps> = {}): HealthConnectStreamAlertDeps => ({
    getHealthConnectStreams: vi
      .fn()
      .mockResolvedValue({ arrival_days: everyDay, streams: [stream('HeartRateRecord', 7)] }),
    isReadOnly: vi.fn().mockResolvedValue(false),
    loadSettings: vi.fn().mockResolvedValue({ sync_stale_days: effectiveSyncStaleDays({}) }),
    logError: vi.fn(),
    now: () => NOW,
    raiseBestEffort: vi.fn().mockResolvedValue(undefined),
    ...patch,
  })

  it('raises what stopped, looking back over the baseline of the longest quiet period', async () => {
    const deps = makeDeps()
    await raiseHealthConnectStreamAlerts(deps)('alice')

    expect(deps.getHealthConnectStreams).toHaveBeenCalledWith('alice', {
      now: NOW,
      since: new Date(`${ago(2 * N + 30 + 60)}T00:00:00Z`),
    })
    expect(vi.mocked(deps.raiseBestEffort).mock.calls).toEqual([
      ['alice', stoppedStreamsNotification(stopped([stream('HeartRateRecord', 7)])[0]!)],
    ])
  })

  it('does nothing for a read-only account', async () => {
    const deps = makeDeps({ isReadOnly: vi.fn().mockResolvedValue(true) })
    await raiseHealthConnectStreamAlerts(deps)('alice')
    expect(deps.loadSettings).not.toHaveBeenCalled()
    expect(deps.getHealthConnectStreams).not.toHaveBeenCalled()
  })

  it('reads nothing when the Aurboda Android alert is off', async () => {
    const deps = makeDeps({
      loadSettings: vi
        .fn()
        .mockResolvedValue({ sync_stale_days: effectiveSyncStaleDays({ android_app: 0 }) }),
    })
    await raiseHealthConnectStreamAlerts(deps)('alice')
    expect(deps.getHealthConnectStreams).not.toHaveBeenCalled()
    expect(deps.raiseBestEffort).not.toHaveBeenCalled()
  })

  it('logs a failing dependency and does not throw', async () => {
    const deps = makeDeps({ getHealthConnectStreams: vi.fn().mockRejectedValue(new Error('db down')) })
    await expect(raiseHealthConnectStreamAlerts(deps)('alice')).resolves.toBeUndefined()
    expect(deps.logError).toHaveBeenCalledWith(expect.stringContaining('alice'), expect.any(Error))
  })
})
