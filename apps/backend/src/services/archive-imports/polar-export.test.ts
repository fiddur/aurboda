import { exerciseTypeNames } from '@aurboda/api-spec'
import { describe, expect, test } from 'vitest'

import {
  parseIsoDurationMs,
  parsePolarSleepResults,
  parsePolarTrainingSession,
  polarActivityType,
  polarDaySteps,
  polarFitnessTestVo2Max,
  polarRouteLocations,
  polarRoutePoints,
  polarSamplePoints,
  polarSessionIdFromPath,
  polarSessionTitle,
  polarSleepStages,
  polarSports,
  polarTimeToUtc,
  polarWeights,
} from './polar-export.ts'

const session = (overrides: Record<string, unknown> = {}) => ({
  durationMillis: 1_800_000,
  exercises: [
    {
      ascentMeters: 42.5,
      descentMeters: 40,
      runningIndex: 51,
      samples: {
        samples: [
          { intervalMillis: 1000, type: 'HEART_RATE', values: ['NaN', 0, 101, 102] },
          { intervalMillis: 1000, type: 'SPEED', values: [0, 9, 'NaN', 10.8] },
          { intervalMillis: 1000, type: 'DISTANCE', values: [0, 2.5, 5, 8] },
        ],
      },
      startTime: '2021-06-01T07:00:05',
      statistics: {
        statistics: [
          { avg: 140, max: 171, min: 90, type: 'STATISTICS_TYPE_HEART_RATE' },
          { avg: 10.8, max: 18, type: 'STATISTICS_TYPE_SPEED' },
          { avg: 82, max: 95, type: 'STATISTICS_TYPE_CADENCE' },
        ],
      },
      timezoneOffsetMinutes: 120,
    },
  ],
  feeling: 0.75,
  hrAvg: 140,
  hrMax: 171,
  identifier: { id: '1234567' },
  note: 'Felt fine',
  product: { modelName: 'Test Watch' },
  sport: { id: '1' },
  startTime: '2021-06-01T07:00:00',
  stopTime: '2021-06-01T07:30:00',
  timezoneOffsetMinutes: 120,
  trainingLoadReport: { cardioLoad: 33.3 },
  ...overrides,
})

describe('polarTimeToUtc', () => {
  test('shifts a local time by its offset from UTC, either way', () => {
    expect(polarTimeToUtc('2021-06-01T07:00:00', 120)).toEqual(new Date('2021-06-01T05:00:00Z'))
    expect(polarTimeToUtc('2021-06-01T07:00:00.250', -300)).toEqual(new Date('2021-06-01T12:00:00.250Z'))
    expect(polarTimeToUtc('2021-06-01T07:00:00', undefined)).toEqual(new Date('2021-06-01T07:00:00Z'))
  })

  test('reads a time with a zone as it says, and nothing else', () => {
    expect(polarTimeToUtc('2021-06-01T07:00:00+02:00', 60)).toEqual(new Date('2021-06-01T05:00:00Z'))
    expect(polarTimeToUtc('2021-06-01T07:00:00Z', 60)).toEqual(new Date('2021-06-01T07:00:00Z'))
    expect(polarTimeToUtc('yesterday', 0)).toBeNull()
    expect(polarTimeToUtc(undefined, 0)).toBeNull()
  })
})

describe('parseIsoDurationMs', () => {
  test('reads hours, minutes and seconds, fractional seconds too', () => {
    expect(parseIsoDurationMs('PT7H8M')).toBe((7 * 60 + 8) * 60_000)
    expect(parseIsoDurationMs('PT30S')).toBe(30_000)
    expect(parseIsoDurationMs('PT4M30S')).toBe(270_000)
    expect(parseIsoDurationMs('PT0S')).toBe(0)
    expect(parseIsoDurationMs('PT1.5S')).toBe(1500)
    expect(parseIsoDurationMs('PT1H')).toBe(3_600_000)
  })

  test('answers null for anything else', () => {
    for (const value of ['', 'P', 'PT', '7H8M', 'PTxS', undefined, 30]) {
      expect(parseIsoDurationMs(value)).toBeNull()
    }
  })
})

describe('polarSessionIdFromPath', () => {
  test('takes the number after the start time of a training session file name', () => {
    expect(
      polarSessionIdFromPath(
        'training-session_2021-06-01T07-00-00_1234567-0f8fad5b-d9cb-469f-a165-70867728950e.json',
      ),
    ).toBe('1234567')
    expect(polarSessionIdFromPath('export/training-session_2021-06-01T07-00-00_42-abc.json')).toBe('42')
    expect(polarSessionIdFromPath('activity-2021-06-01-abc.json')).toBeNull()
    expect(polarSessionIdFromPath('training-target-2021-06-01-42-abc.json')).toBeNull()
  })
})

describe('Polar sports', () => {
  test('map to Aurboda exercise types, unknown and missing ones to other_workout', () => {
    expect(polarActivityType('1')).toBe('running')
    expect(polarActivityType('15')).toBe('strength_training')
    expect(polarActivityType('117')).toBe('rowing_machine')
    expect(polarActivityType('9999')).toBe('other_workout')
    expect(polarActivityType(undefined)).toBe('other_workout')
    for (const { type } of Object.values(polarSports)) expect(exerciseTypeNames).toContain(type)
  })

  test('title a session by its name, else its sport, else Workout', () => {
    expect(polarSessionTitle('Morning lap', '1')).toBe('Morning lap')
    expect(polarSessionTitle(undefined, '33')).toBe('Yoga')
    expect(polarSessionTitle(undefined, '9999')).toBe('Workout')
    expect(polarSessionTitle(undefined, undefined)).toBe('Workout')
  })
})

describe('polarSamplePoints', () => {
  const origin = new Date('2021-06-01T05:00:00Z')
  const at = (seconds: number) => new Date(origin.getTime() + seconds * 1000)
  const values = (stream: unknown) =>
    polarSamplePoints(stream, origin)?.points.map((p) => [p.time.getTime() - origin.getTime(), p.value])

  test('places sample i at the origin plus i intervals, leaving out NaN', () => {
    expect(
      polarSamplePoints({ intervalMillis: 2000, type: 'HEART_RATE', values: [90, 'NaN', 92] }, origin),
    ).toEqual({
      metric: 'heart_rate',
      points: [
        { metric: 'heart_rate', source: 'polar', time: at(0), unit: 'bpm', value: 90 },
        { metric: 'heart_rate', source: 'polar', time: at(4), unit: 'bpm', value: 92 },
      ],
    })
  })

  test('drops heart rate and cadence of zero, keeps a speed of zero in m/s', () => {
    expect(values({ intervalMillis: 1000, type: 'HEART_RATE', values: [0, 95, 0] })).toEqual([[1000, 95]])
    expect(values({ intervalMillis: 1000, type: 'CADENCE', values: [0, 80, -1] })).toEqual([[1000, 80]])
    expect(values({ intervalMillis: 1000, type: 'SPEED', values: [0, 3.6, 18] })).toEqual([
      [0, 0],
      [1000, 1],
      [2000, 5],
    ])
  })

  test('drops an altitude of exactly zero wherever it is, keeps one below sea level', () => {
    expect(values({ intervalMillis: 1000, type: 'ALTITUDE', values: [0, 'NaN', 0, 12, 0, -3] })).toEqual([
      [3000, 12],
      [5000, -3],
    ])
    expect(values({ intervalMillis: 1000, type: 'ALTITUDE', values: [0, 0] })).toEqual([])
  })

  test('reads no other stream, nor one without an interval', () => {
    expect(polarSamplePoints({ intervalMillis: 1000, type: 'DISTANCE', values: [1] }, origin)).toBeNull()
    expect(polarSamplePoints({ type: 'HEART_RATE', values: [1] }, origin)).toBeNull()
  })
})

describe('Polar routes', () => {
  test('time each waypoint from the route start, a missing elapsed time being 0, and leave out bad fixes', () => {
    const points = polarRoutePoints(
      {
        startTime: '2021-06-01T07:00:05.500',
        wayPoints: [
          { latitude: 10.5, longitude: 20.25 },
          { altitude: 31, elapsedMillis: 1000, latitude: 10.5001, longitude: 20.2501 },
          { altitude: 31, elapsedMillis: 2000, latitude: 0, longitude: 0 },
          { elapsedMillis: 3000, latitude: 95, longitude: 20 },
        ],
      },
      120,
      new Date('2000-01-01T00:00:00Z'),
    )
    expect(points).toEqual([
      { alt: undefined, lat: 10.5, lon: 20.25, time: new Date('2021-06-01T05:00:05.500Z') },
      { alt: 31, lat: 10.5001, lon: 20.2501, time: new Date('2021-06-01T05:00:06.500Z') },
    ])
  })

  test('keep one location a minute', () => {
    const start = Date.parse('2021-06-01T05:00:00Z')
    const route = [0, 30, 60, 90, 125].map((seconds, i) => ({
      alt: i,
      lat: 10 + i / 1000,
      lon: 20,
      time: new Date(start + seconds * 1000),
    }))
    expect(polarRouteLocations(route).map((l) => [(l.time.getTime() - start) / 1000, l.altitude])).toEqual([
      [0, 0],
      [60, 2],
      [125, 4],
    ])
    expect(polarRouteLocations(route)[0]).toMatchObject({ lat: 10, lon: 20, source: 'polar' })
  })
})

describe('parsePolarTrainingSession', () => {
  test('reads a session: UTC times, type, title, totals, samples and route', () => {
    const parsed = parsePolarTrainingSession(
      session({
        exercises: [
          {
            ...session().exercises[0],
            routes: {
              route: {
                startTime: '2021-06-01T07:00:05.000',
                wayPoints: [
                  { latitude: 10.5, longitude: 20.25 },
                  { elapsedMillis: 1000, latitude: 10.5001, longitude: 20.2501 },
                ],
              },
            },
          },
        ],
      }),
    )
    if (!parsed || !('session' in parsed)) throw new Error('not a session')
    const { session: s } = parsed

    expect(s).toMatchObject({
      activity_type: 'running',
      data: {
        average_cadence: 82,
        average_hr: 140,
        average_speed: 3,
        device: 'Test Watch',
        elevation_gain: 42.5,
        elevation_loss: 40,
        feeling: 0.75,
        max_hr: 171,
        max_speed: 5,
        notes: 'Felt fine',
        running_index: 51,
        sport_id: '1',
        training_load: 33.3,
      },
      end: new Date('2021-06-01T05:30:00Z'),
      session_id: '1234567',
      start: new Date('2021-06-01T05:00:00Z'),
      title: 'Running',
    })
    expect(s.data).not.toHaveProperty('calories')
    expect(
      s.series.map(({ metric, points }) => [metric, points.map((p) => [p.time.toISOString(), p.value])]),
    ).toEqual([
      [
        'heart_rate',
        [
          ['2021-06-01T05:00:07.000Z', 101],
          ['2021-06-01T05:00:08.000Z', 102],
        ],
      ],
      [
        'speed',
        [
          ['2021-06-01T05:00:05.000Z', 0],
          ['2021-06-01T05:00:06.000Z', 2.5],
          ['2021-06-01T05:00:08.000Z', 3],
        ],
      ],
    ])
    expect(s.route.map((p) => p.time.toISOString())).toEqual([
      '2021-06-01T05:00:05.000Z',
      '2021-06-01T05:00:06.000Z',
    ])
  })

  test("times an exercise by its own offset, falling back to the session's", () => {
    const parse = (exercise: Record<string, unknown>) => {
      const parsed = parsePolarTrainingSession(
        session({
          exercises: [
            {
              samples: { samples: [{ intervalMillis: 1000, type: 'HEART_RATE', values: [100] }] },
              ...exercise,
            },
          ],
        }),
      )
      if (!parsed || !('session' in parsed)) throw new Error('not a session')
      return parsed.session.series[0].points[0].time.toISOString()
    }
    expect(parse({ startTime: '2021-06-01T06:10:00', timezoneOffsetMinutes: 60 })).toBe(
      '2021-06-01T05:10:00.000Z',
    )
    expect(parse({ startTime: '2021-06-01T07:10:00' })).toBe('2021-06-01T05:10:00.000Z')
  })

  describe('with pauses, whose time the samples and waypoints leave out', () => {
    const paused = (pauseTimes: { startTime: string; endTime: string }[], elapsed: number[]) => {
      const parsed = parsePolarTrainingSession({
        durationMillis: 600_000,
        exercises: [
          {
            pauseTimes,
            routes: {
              route: {
                startTime: '2021-06-01T10:00:00.500',
                wayPoints: elapsed.map((ms, i) => ({
                  elapsedMillis: ms,
                  latitude: 10 + i / 1000,
                  longitude: 20,
                })),
              },
            },
            samples: {
              samples: [
                {
                  intervalMillis: 60_000,
                  type: 'HEART_RATE',
                  values: Array.from({ length: 11 }, (_, i) => 100 + i),
                },
              ],
            },
            startTime: '2021-06-01T10:00:00',
            timezoneOffsetMinutes: 0,
          },
        ],
        identifier: { id: '1' },
        startTime: '2021-06-01T10:00:00',
        stopTime: '2021-06-01T10:20:00',
        timezoneOffsetMinutes: 0,
      })
      if (!parsed || !('session' in parsed)) throw new Error('not a session')
      const clock = (time: Date) => time.toISOString().slice(11, 19)
      return {
        end: clock(parsed.session.end),
        route: parsed.session.route.map((p) => clock(p.time)),
        samples: parsed.session.series[0].points.map((p) => `${clock(p.time)} ${p.value}`),
      }
    }
    const PAUSE_1 = { endTime: '2021-06-01T10:03:30.000', startTime: '2021-06-01T10:02:00.000' }
    const PAUSE_2 = { endTime: '2021-06-01T10:07:00.000', startTime: '2021-06-01T10:06:30.000' }

    test('one pause: what comes at or after where it began moves past it, and the end is later by it', () => {
      expect(paused([PAUSE_1], [59_500, 119_500, 179_500])).toEqual({
        end: '10:11:30',
        route: ['10:01:00', '10:03:30', '10:04:30'],
        samples: [
          '10:00:00 100',
          '10:01:00 101',
          '10:03:30 102',
          '10:04:30 103',
          '10:05:30 104',
          '10:06:30 105',
          '10:07:30 106',
          '10:08:30 107',
          '10:09:30 108',
          '10:10:30 109',
          '10:11:30 110',
        ],
      })
    })

    test('two pauses, in any order: each counts from where it began in active time', () => {
      expect(paused([PAUSE_2, PAUSE_1], [59_500, 119_500, 239_500, 299_500, 359_500])).toEqual({
        end: '10:12:00',
        route: ['10:01:00', '10:03:30', '10:05:30', '10:07:00', '10:08:00'],
        samples: [
          '10:00:00 100',
          '10:01:00 101',
          '10:03:30 102',
          '10:04:30 103',
          '10:05:30 104',
          '10:07:00 105',
          '10:08:00 106',
          '10:09:00 107',
          '10:10:00 108',
          '10:11:00 109',
          '10:12:00 110',
        ],
      })
    })
  })

  test('leaves out samples and waypoints more than a minute outside the session', () => {
    const parsed = parsePolarTrainingSession(
      session({
        durationMillis: 120_000,
        exercises: [
          {
            routes: {
              route: {
                startTime: '2021-06-01T06:58:00.000',
                wayPoints: [0, 61_000, 400_000].map((ms) => ({
                  elapsedMillis: ms,
                  latitude: 10,
                  longitude: 20,
                })),
              },
            },
            samples: {
              samples: [
                { intervalMillis: 1000, type: 'HEART_RATE', values: Array.from({ length: 300 }, () => 90) },
              ],
            },
            startTime: '2021-06-01T07:00:00',
          },
        ],
      }),
    )
    if (!parsed || !('session' in parsed)) throw new Error('not a session')
    const heartRate = parsed.session.series[0].points
    expect(heartRate).toHaveLength(181)
    expect(heartRate.at(-1)?.time).toEqual(new Date('2021-06-01T05:03:00Z'))
    expect(parsed.session.route.map((p) => p.time.toISOString())).toEqual(['2021-06-01T04:59:01.000Z'])
  })

  test('ends at the start plus the duration, else at the stop time', () => {
    const parsed = parsePolarTrainingSession(
      session({ durationMillis: undefined, stopTime: '2021-06-01T07:45:00' }),
    )
    expect(parsed).toMatchObject({ session: { end: new Date('2021-06-01T05:45:00Z') } })
  })

  test('without a sport or name it is a Workout of other_workout; with several exercises totals are summed', () => {
    const parsed = parsePolarTrainingSession({
      durationMillis: 60_000,
      exercises: [
        { ascentMeters: 5, distanceMeters: 100, runningIndex: 50 },
        { ascentMeters: 7, distanceMeters: 50 },
      ],
      identifier: { id: '9' },
      startTime: '2021-06-01T07:00:00',
      timezoneOffsetMinutes: 0,
    })
    expect(parsed).toMatchObject({
      session: {
        activity_type: 'other_workout',
        data: { distance: 150, elevation_gain: 12 },
        title: 'Workout',
      },
    })
    if (!parsed || !('session' in parsed)) throw new Error('not a session')
    expect(parsed.session.data).not.toHaveProperty('running_index')
    expect(parsed.session.data).not.toHaveProperty('sport_id')
  })

  test('takes the name over the sport, and the first exercise sport when the session has none', () => {
    expect(parsePolarTrainingSession(session({ name: '  Intervals ' }))).toMatchObject({
      session: { title: 'Intervals' },
    })
    const parsed = parsePolarTrainingSession(
      session({ exercises: [{ ...session().exercises[0], sport: { id: '33' } }], sport: undefined }),
    )
    expect(parsed).toMatchObject({ session: { activity_type: 'yoga', title: 'Yoga' } })
  })

  test('skips one without a start time, and is null for what is not a session', () => {
    expect(parsePolarTrainingSession(session({ startTime: undefined }))).toEqual({ skipped: 'No start time' })
    expect(parsePolarTrainingSession(session({ durationMillis: undefined, stopTime: undefined }))).toEqual({
      skipped: 'No end time',
    })
    expect(parsePolarTrainingSession({ weights: [] })).toBeNull()
    expect(parsePolarTrainingSession([])).toBeNull()
  })
})

describe('polarDaySteps', () => {
  const minutes = (count: number, value = (i: number) => i % 7) =>
    Array.from({ length: count }, (_, i) => ({
      localTime: `${String(Math.floor(i / 60) % 24).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}:00.000`,
      value: value(i),
    }))

  test('writes the minutes with steps at their local time in the timezone', () => {
    const day = polarDaySteps(
      {
        date: '2021-06-01',
        samples: {
          steps: [
            { localTime: '00:00:00.000', value: 0 },
            { localTime: '08:15:00.000', value: 40 },
            { localTime: '08:16:00.000', value: 12 },
          ],
        },
      },
      'Europe/Stockholm',
    )
    expect(day).toEqual({
      date: '2021-06-01',
      points: [
        { metric: 'steps', source: 'polar', time: new Date('2021-06-01T06:15:00Z'), value: 40 },
        { metric: 'steps', source: 'polar', time: new Date('2021-06-01T06:16:00Z'), value: 12 },
      ],
      samples: 3,
      untimed: 0,
    })
  })

  test('a time earlier than the one before has passed midnight: the 1441st minute is the next day', () => {
    const steps = [...minutes(1440, () => 0), { localTime: '00:00:00.000', value: 5 }]
    const day = polarDaySteps({ date: '2021-06-01', samples: { steps } }, 'UTC')
    expect(day?.points).toEqual([
      { metric: 'steps', source: 'polar', time: new Date('2021-06-02T00:00:00Z'), value: 5 },
    ])
  })

  test('a day with a minute missing keeps the others where they are', () => {
    const steps = minutes(1440, () => 1).filter((s) => s.localTime !== '12:00:00.000')
    const day = polarDaySteps({ date: '2021-06-01', samples: { steps } }, 'UTC')
    expect(day?.points).toHaveLength(1439)
    expect(day?.points.at(-1)?.time).toEqual(new Date('2021-06-01T23:59:00Z'))
    expect(day?.points.map((p) => p.time.toISOString())).not.toContain('2021-06-01T12:00:00.000Z')
  })

  test('across the switch to summer time, a minute of the skipped hour joins the hour after', () => {
    const steps = ['01:59', '02:30', '03:00', '03:30'].map((time, i) => ({
      localTime: `${time}:00.000`,
      value: i + 1,
    }))
    const day = polarDaySteps({ date: '2019-03-31', samples: { steps } }, 'Europe/Stockholm')
    expect(day?.points.map((p) => [p.time.toISOString(), p.value])).toEqual([
      ['2019-03-31T00:59:00.000Z', 1],
      ['2019-03-31T01:30:00.000Z', 6],
      ['2019-03-31T01:00:00.000Z', 3],
    ])
  })

  test('across the switch to winter time, a minute of the repeated hour is its first occurrence', () => {
    const steps = ['01:59', '02:30', '03:00'].map((time) => ({ localTime: `${time}:00.000`, value: 1 }))
    const day = polarDaySteps({ date: '2019-10-27', samples: { steps } }, 'Europe/Stockholm')
    expect(day?.points.map((p) => p.time.toISOString())).toEqual([
      '2019-10-26T23:59:00.000Z',
      '2019-10-27T00:30:00.000Z',
      '2019-10-27T02:00:00.000Z',
    ])
  })

  test('a day of 1440 samples without times holds one per minute from local midnight', () => {
    const steps = Array.from({ length: 1440 }, (_, i) => ({
      value: i === 0 || i === 61 || i === 1439 ? 9 : 0,
    }))
    const day = polarDaySteps({ date: '2021-06-01', samples: { steps } }, 'Europe/Stockholm')
    expect(day).toMatchObject({ samples: 1440, untimed: 0 })
    expect(day?.points.map((p) => [p.time.toISOString(), p.value])).toEqual([
      ['2021-05-31T22:00:00.000Z', 9],
      ['2021-05-31T23:01:00.000Z', 9],
      ['2021-06-01T21:59:00.000Z', 9],
    ])
  })

  test('so does one of 1439, and of 1441 whose last sample is the next midnight', () => {
    const short = Array.from({ length: 1439 }, (_, i) => ({ value: i === 1438 ? 4 : 0 }))
    expect(
      polarDaySteps({ date: '2021-06-01', samples: { steps: short } }, 'UTC')?.points.map((p) => p.time),
    ).toEqual([new Date('2021-06-01T23:58:00Z')])
    const long = Array.from({ length: 1441 }, (_, i) => ({ value: i === 1440 ? 2 : 0 }))
    expect(polarDaySteps({ date: '2021-06-01', samples: { steps: long } }, 'UTC')?.points).toEqual([
      { metric: 'steps', source: 'polar', time: new Date('2021-06-02T00:00:00Z'), value: 2 },
    ])
  })

  test('by position, the skipped hour of the switch to summer time joins the hour after', () => {
    const steps = Array.from({ length: 1440 }, (_, i) => ({ value: i === 150 || i === 210 ? 1 : 0 }))
    const day = polarDaySteps({ date: '2019-03-31', samples: { steps } }, 'Europe/Stockholm')
    expect(day?.points.map((p) => [p.time.toISOString(), p.value])).toEqual([['2019-03-31T01:30:00.000Z', 2]])
  })

  test('a day of untimed samples that is not a day of minutes, or mixes timed ones, leaves them out', () => {
    const odd = Array.from({ length: 457 }, () => ({ value: 3 }))
    expect(polarDaySteps({ date: '2021-06-01', samples: { steps: odd } }, 'UTC')).toEqual({
      date: '2021-06-01',
      points: [],
      samples: 457,
      untimed: 457,
    })
    const mixed = [
      { localTime: '00:00:00.000', value: 1 },
      ...Array.from({ length: 1439 }, () => ({ value: 3 })),
    ]
    expect(polarDaySteps({ date: '2021-06-01', samples: { steps: mixed } }, 'UTC')).toMatchObject({
      points: [{ time: new Date('2021-06-01T00:00:00Z'), value: 1 }],
      untimed: 1439,
    })
  })

  test('counts samples without a time, and is null for what is not a day', () => {
    const day = polarDaySteps({ date: '2021-06-01', samples: { steps: [{ value: 5 }, { value: 0 }] } }, 'UTC')
    expect(day).toEqual({ date: '2021-06-01', points: [], samples: 2, untimed: 2 })
    expect(polarDaySteps({ date: '2021-06-01', samples: { mets: [] } }, 'UTC')).toMatchObject({ samples: 0 })
    expect(polarDaySteps({ samples: {} }, 'UTC')).toBeNull()
  })
})

describe('polarWeights and polarFitnessTestVo2Max', () => {
  test('a weight is at 12:00 UTC of its date, whatever the timezone', () => {
    expect(
      polarWeights({
        feelings: [{ date: '2021-06-01', value: 'x' }],
        weights: [
          { date: '2021-06-01', weight: 71.5 },
          { date: '2021-06-02', weight: 0 },
          { date: 'soon', weight: 70 },
          { date: '2021-02-30', weight: 70 },
          { date: '2021-13-01', weight: 70 },
        ],
      }),
    ).toEqual([
      { metric: 'weight', source: 'polar', time: new Date('2021-06-01T12:00:00Z'), unit: 'kg', value: 71.5 },
    ])
    expect(polarWeights({ notes: [] })).toBeNull()
  })

  test('a fitness test gives its VO2max at its start', () => {
    expect(
      polarFitnessTestVo2Max({
        fitnessTestResult: { ownIndex: 47, timezoneOffsetMinutes: 60 },
        startTime: '2021-06-01T07:00:00.000',
      }),
    ).toEqual({
      metric: 'vo2_max',
      source: 'polar',
      time: new Date('2021-06-01T06:00:00Z'),
      unit: 'mL/kg/min',
      value: 47,
    })
    expect(polarFitnessTestVo2Max({ fitnessTestResult: {}, startTime: '2021-06-01T07:00:00.000' })).toBeNull()
    expect(polarFitnessTestVo2Max({})).toBeNull()
  })
})

describe('Polar sleep', () => {
  const start = new Date('2021-06-01T22:00:00Z')
  const end = new Date('2021-06-02T06:00:00Z')
  const changes = [
    { offsetFromStart: 'PT0S', state: 'WAKE' },
    { offsetFromStart: 'PT10M', state: 'NONREM1' },
    { offsetFromStart: 'PT40M', state: 'NONREM2' },
    { offsetFromStart: 'PT1H', state: 'NONREM3' },
    { offsetFromStart: 'PT2H', state: 'REM' },
    { offsetFromStart: 'PT2H30M', state: 'UNKNOWN_STATE' },
    { offsetFromStart: 'PT7H50M', state: 'WAKE' },
  ]
  const stage = (from: string, to: string, code: number) => ({
    endTime: new Date(to).toISOString(),
    stage: code,
    startTime: new Date(from).toISOString(),
  })

  test('Sleep Plus tells only awake from asleep: NONREM3 is asleep, not deep', () => {
    expect(
      polarSleepStages('SLEEP_PLUS', start, end, [
        { offsetFromStart: 'PT0S', state: 'WAKE' },
        { offsetFromStart: 'PT30S', state: 'NONREM3' },
        { offsetFromStart: 'PT7H', state: 'WAKE' },
        { offsetFromStart: 'PT7H4M30S', state: 'NONREM3' },
      ]),
    ).toEqual([
      stage('2021-06-01T22:00:00Z', '2021-06-01T22:00:30Z', 1),
      stage('2021-06-01T22:00:30Z', '2021-06-02T05:00:00Z', 2),
      stage('2021-06-02T05:00:00Z', '2021-06-02T05:04:30Z', 1),
      stage('2021-06-02T05:04:30Z', '2021-06-02T06:00:00Z', 2),
    ])
  })

  test('with stages, NONREM1 and 2 are light, NONREM3 deep, REM REM, another state asleep', () => {
    expect(polarSleepStages('SLEEP_PLUS_STAGES', start, end, changes)).toEqual([
      stage('2021-06-01T22:00:00Z', '2021-06-01T22:10:00Z', 1),
      stage('2021-06-01T22:10:00Z', '2021-06-01T22:40:00Z', 4),
      stage('2021-06-01T22:40:00Z', '2021-06-01T23:00:00Z', 4),
      stage('2021-06-01T23:00:00Z', '2021-06-02T00:00:00Z', 5),
      stage('2021-06-02T00:00:00Z', '2021-06-02T00:30:00Z', 6),
      stage('2021-06-02T00:30:00Z', '2021-06-02T05:50:00Z', 2),
      stage('2021-06-02T05:50:00Z', '2021-06-02T06:00:00Z', 1),
    ])
  })

  test('a change without a state is left out', () => {
    expect(
      polarSleepStages('SLEEP_PLUS_STAGES', start, end, [
        { offsetFromStart: 'PT0S', state: 'REM' },
        { offsetFromStart: 'PT1H' },
      ]),
    ).toEqual([stage('2021-06-01T22:00:00Z', '2021-06-01T23:00:00Z', 6)])
  })

  test('reads every night with its evaluation; one without a start and end is left out', () => {
    const parsed = parsePolarSleepResults([
      {
        evaluation: {
          analysis: { continuityClass: 3, continuityIndex: 3.2, efficiencyPercent: 91.5 },
          asleepDuration: 'PT7H30M',
          interruptions: { totalCount: 12, totalDuration: 'PT20M' },
          sleepSpan: 'PT8H',
          sleepType: 'SLEEP_PLUS',
        },
        night: '2021-06-02',
        sleepResult: {
          hypnogram: {
            batteryRanOut: false,
            deviceId: 'ABCD1234',
            rating: 'SLEPT_WELL',
            sleepEnd: '2021-06-02T08:00:00.000+02:00',
            sleepStart: '2021-06-02T00:00:00+02:00',
            sleepStateChanges: [
              { offsetFromStart: 'PT0S', state: 'WAKE' },
              { offsetFromStart: 'PT5M', state: 'NONREM3' },
            ],
          },
        },
      },
      { night: '2021-06-03', sleepResult: { hypnogram: {} } },
    ])
    expect(parsed).toEqual({
      left_out: 1,
      nights: [
        {
          asleep_seconds: 27_000,
          battery_ran_out: false,
          continuity_index: 3.2,
          device_id: 'ABCD1234',
          efficiency_percent: 91.5,
          end: '2021-06-02T06:00:00.000Z',
          interruptions: 12,
          night: '2021-06-02',
          rating: 'SLEPT_WELL',
          sleep_type: 'SLEEP_PLUS',
          stages: [
            stage('2021-06-01T22:00:00Z', '2021-06-01T22:05:00Z', 1),
            stage('2021-06-01T22:05:00Z', '2021-06-02T06:00:00Z', 2),
          ],
          start: '2021-06-01T22:00:00.000Z',
        },
      ],
    })
    expect(parsePolarSleepResults({ nights: [] })).toBeNull()
  })
})
