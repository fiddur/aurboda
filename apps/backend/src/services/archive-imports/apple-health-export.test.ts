import { describe, expect, test } from 'vitest'

import {
  childrenOf,
  cumulativeMinutePoints,
  groupInBedSamples,
  groupSleepSamples,
  healthInBedData,
  healthMetricSample,
  healthMetricSpecs,
  healthMindfulSession,
  healthSleepData,
  healthSleepSample,
  healthWorkout,
  healthWorkoutTitle,
  healthWorkoutType,
  mergeSleepPeriods,
  parseHealthTime,
  readHealthXml,
  shortTypeName,
  sleepExternalId,
  spreadOverMinutes,
} from './apple-health-export.ts'

const Q = 'HKQuantityTypeIdentifier'

const record = (attributes: Record<string, string>, children = '') => {
  const attrs = Object.entries(attributes)
    .map(([key, value]) => `${key}="${value}"`)
    .join(' ')
  const xml = children ? `<Record ${attrs}>${children}</Record>` : `<Record ${attrs}/>`
  return childrenOf(readHealthXml(`<HealthData>${xml}</HealthData>`)!, 'Record')[0]
}

const quantity = (
  type: string,
  value: string,
  unit: string,
  start = '2024-05-01 08:00:00 +0200',
  end = start,
) => record({ endDate: end, sourceName: 'Watch', startDate: start, type: `${Q}${type}`, unit, value })

const valueOf = (type: string, value: string, unit: string) =>
  healthMetricSample(quantity(type, value, unit), healthMetricSpecs[`${Q}${type}`])?.value ?? null

describe('readHealthXml', () => {
  test('reads the elements under the root, past the declaration and the DTD, decoding entities', () => {
    const root = readHealthXml(`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE HealthData [
<!-- HealthKit Export Version: 14 -->
<!ELEMENT HealthData (ExportDate,Me,(Record|Correlation|Workout|ActivitySummary)*)>
<!ATTLIST HealthData
  locale CDATA #REQUIRED
>
]>
<HealthData locale="en_SE">
 <ExportDate value="2024-05-01 10:00:00 +0200"/>
 <Record type="${Q}HeartRate" sourceName="Fredrik&#8217;s Apple&#160;Watch &amp; co" unit="count/min" startDate="2024-05-01 09:59:00 +0200" endDate="2024-05-01 09:59:00 +0200" value="61">
  <MetadataEntry key="HKMetadataKeyHeartRateMotionContext" value="0"/>
 </Record>
</HealthData>`)!
    const [heartRate] = childrenOf(root, 'Record')
    expect(heartRate['@']).toMatchObject({ sourceName: 'Fredrik’s Apple Watch & co', value: '61' })
    expect(childrenOf(root, 'ExportDate')).toHaveLength(1)
  })

  test('answers null without a root element', () => {
    expect(readHealthXml('')).toBeNull()
  })
})

describe('parseHealthTime', () => {
  test('reads the export time with its offset', () => {
    expect(parseHealthTime('2024-05-01 07:00:00 +0200')?.toISOString()).toBe('2024-05-01T05:00:00.000Z')
    expect(parseHealthTime('2024-05-01 07:00:00 -0530')?.toISOString()).toBe('2024-05-01T12:30:00.000Z')
    expect(parseHealthTime('2024-05-01T07:00:00Z')?.toISOString()).toBe('2024-05-01T07:00:00.000Z')
    expect(parseHealthTime('2024-05-01 07:00:00')?.toISOString()).toBe('2024-05-01T07:00:00.000Z')
    expect(parseHealthTime('yesterday')).toBeNull()
    expect(parseHealthTime(undefined)).toBeNull()
  })
})

describe('healthMetricSample', () => {
  test('converts to the units Aurboda stores', () => {
    expect(valueOf('HeartRate', '61', 'count/min')).toBe(61)
    expect(valueOf('HeartRate', '1', 'count/s')).toBe(60)
    expect(valueOf('BodyMass', '176.37', 'lb')).toBe(80)
    expect(valueOf('BodyMass', '80000', 'g')).toBe(80)
    expect(valueOf('Height', '180', 'cm')).toBe(1.8)
    expect(valueOf('Height', '72', 'in')).toBe(1.829)
    expect(valueOf('BodyFatPercentage', '0.215', '%')).toBe(21.5)
    expect(valueOf('OxygenSaturation', '0.97', '%')).toBe(97)
    expect(valueOf('OxygenSaturation', '1', '%')).toBe(100)
    expect(valueOf('BodyTemperature', '98.6', 'degF')).toBe(37)
    expect(valueOf('BodyTemperature', '36.6', 'degC')).toBe(36.6)
    expect(valueOf('DistanceWalkingRunning', '1.5', 'km')).toBe(1500)
    expect(valueOf('DistanceWalkingRunning', '1', 'mi')).toBe(1609.344)
    expect(valueOf('HeartRateVariabilitySDNN', '45.2', 'ms')).toBe(45.2)
    expect(valueOf('VO2Max', '45.1', 'mL/min·kg')).toBe(45.1)
    expect(valueOf('BloodPressureSystolic', '121', 'mmHg')).toBe(121)
    expect(valueOf('RespiratoryRate', '14.5', 'count/min')).toBe(14.5)
  })

  test('maps each read type to the metric Health Connect data is stored as', () => {
    expect(
      Object.fromEntries(
        Object.entries(healthMetricSpecs).map(([type, spec]) => [shortTypeName(type), spec.metric]),
      ),
    ).toEqual({
      BloodPressureDiastolic: 'blood_pressure_diastolic',
      BloodPressureSystolic: 'blood_pressure_systolic',
      BodyFatPercentage: 'body_fat',
      BodyMass: 'weight',
      BodyTemperature: 'body_temperature',
      DistanceWalkingRunning: 'distance',
      HeartRate: 'heart_rate',
      HeartRateVariabilitySDNN: 'hrv_sdnn',
      Height: 'height',
      LeanBodyMass: 'lean_body_mass',
      OxygenSaturation: 'spo2',
      RespiratoryRate: 'respiratory_rate',
      RestingHeartRate: 'resting_heart_rate',
      StepCount: 'steps',
      VO2Max: 'vo2_max',
    })
  })

  test('leaves out an unknown unit, a value of 0 or none, a fraction above 1 and unreadable times', () => {
    expect(valueOf('BodyMass', '80', 'stone-ish')).toBeNull()
    expect(valueOf('HeartRate', '0', 'count/min')).toBeNull()
    expect(valueOf('HeartRate', '', 'count/min')).toBeNull()
    expect(valueOf('BodyFatPercentage', '21.5', '%')).toBeNull()
    const spec = healthMetricSpecs[`${Q}HeartRate`]
    expect(healthMetricSample(quantity('HeartRate', '61', 'count/min', 'soon'), spec)).toBeNull()
  })

  test('keeps the source, the start and the end', () => {
    const sample = healthMetricSample(
      quantity('StepCount', '120', 'count', '2024-05-01 08:00:00 +0200', '2024-05-01 08:02:00 +0200'),
      healthMetricSpecs[`${Q}StepCount`],
    )
    expect(sample).toEqual({
      end: new Date('2024-05-01T06:02:00Z'),
      source_name: 'Watch',
      start: new Date('2024-05-01T06:00:00Z'),
      type: `${Q}StepCount`,
      value: 120,
    })
  })
})

describe('cumulative samples', () => {
  const at = (iso: string) => new Date(iso)

  test('spreads a sample over the minutes it covers', () => {
    expect(spreadOverMinutes(at('2024-05-01T06:00:30Z'), at('2024-05-01T06:02:00Z'), 90)).toEqual([
      { time: Date.parse('2024-05-01T06:00:00Z'), value: 30 },
      { time: Date.parse('2024-05-01T06:01:00Z'), value: 60 },
    ])
    expect(spreadOverMinutes(at('2024-05-01T06:00:30Z'), at('2024-05-01T06:00:30Z'), 5)).toEqual([
      { time: Date.parse('2024-05-01T06:00:00Z'), value: 5 },
    ])
    expect(spreadOverMinutes(at('2024-05-01T00:00:00Z'), at('2024-05-03T00:00:00Z'), 9000)).toEqual([
      { time: Date.parse('2024-05-01T00:00:00Z'), value: 9000 },
    ])
  })

  test('adds up a device within a minute, and keeps the largest count of several devices', () => {
    const sample = (source: string, start: string, end: string, value: number) => ({
      end: at(end),
      metric: 'steps',
      source_name: source,
      start: at(start),
      type: `${Q}StepCount`,
      value,
    })
    const points = cumulativeMinutePoints([
      sample('Watch', '2024-05-01T06:00:00Z', '2024-05-01T06:00:30Z', 40),
      sample('Watch', '2024-05-01T06:00:30Z', '2024-05-01T06:01:00Z', 30),
      sample('iPhone', '2024-05-01T06:00:00Z', '2024-05-01T06:02:00Z', 100),
    ])
    expect(points.map((p) => [p.time.toISOString(), p.value, p.source, p.metric])).toEqual([
      ['2024-05-01T06:00:00.000Z', 70, 'apple_health', 'steps'],
      ['2024-05-01T06:01:00.000Z', 50, 'apple_health', 'steps'],
    ])
  })
})

describe('sleep', () => {
  const sleepRecord = (value: string, start: string, end: string, source = 'Watch') =>
    record({
      endDate: end,
      sourceName: source,
      startDate: start,
      type: 'HKCategoryTypeIdentifierSleepAnalysis',
      value,
    })
  const V = 'HKCategoryValueSleepAnalysis'

  test('reads the stages as Health Connect codes, in bed apart', () => {
    const stage = (value: string) =>
      healthSleepSample(sleepRecord(value, '2024-05-01 23:00:00 +0200', '2024-05-01 23:30:00 +0200'))
    expect(stage(`${V}AsleepCore`)).toMatchObject({ source_name: 'Watch', stage: 4 })
    expect(stage(`${V}AsleepDeep`)).toMatchObject({ stage: 5 })
    expect(stage(`${V}AsleepREM`)).toMatchObject({ stage: 6 })
    expect(stage(`${V}Awake`)).toMatchObject({ stage: 1 })
    expect(stage(`${V}AsleepUnspecified`)).toMatchObject({ stage: 2 })
    expect(stage(`${V}Asleep`)).toMatchObject({ stage: 2 })
    expect(stage('4')).toMatchObject({ stage: 5 })
    expect(stage(`${V}InBed`)).toMatchObject({ in_bed: true, source_name: 'Watch', stage: 0 })
    expect(stage('0')).toMatchObject({ in_bed: true })
    expect(stage(`${V}AsleepCore`)).not.toHaveProperty('in_bed')
    expect(stage('dozing')).toBeNull()
  })

  test('groups each source into periods, a gap of over an hour starting the next', () => {
    const samples = [
      ['AsleepCore', '2024-05-01 23:00:00 +0200', '2024-05-02 01:00:00 +0200'],
      ['Awake', '2024-05-02 01:00:00 +0200', '2024-05-02 01:10:00 +0200'],
      ['AsleepDeep', '2024-05-02 02:00:00 +0200', '2024-05-02 03:00:00 +0200'],
      ['AsleepREM', '2024-05-02 14:00:00 +0200', '2024-05-02 14:30:00 +0200'],
    ].map(([value, start, end]) => healthSleepSample(sleepRecord(`${V}${value}`, start, end)))
    const other = healthSleepSample(
      sleepRecord(
        `${V}AsleepUnspecified`,
        '2024-05-01 23:30:00 +0200',
        '2024-05-02 06:00:00 +0200',
        'AutoSleep',
      ),
    )
    const periods = groupSleepSamples([...samples, other].filter((s) => s !== null))
    expect(
      periods.map((p) => [
        p.source_name,
        new Date(p.start_ms).toISOString(),
        new Date(p.end_ms).toISOString(),
        p.stages.length,
      ]),
    ).toEqual([
      ['Watch', '2024-05-01T21:00:00.000Z', '2024-05-02T01:00:00.000Z', 3],
      ['AutoSleep', '2024-05-01T21:30:00.000Z', '2024-05-02T04:00:00.000Z', 1],
      ['Watch', '2024-05-02T12:00:00.000Z', '2024-05-02T12:30:00.000Z', 1],
    ])
  })

  test('joins the parts of a night, and stores its stages and minutes', () => {
    const [first] = groupSleepSamples([
      {
        end: new Date('2024-05-01T23:00:00Z'),
        source_name: 'Watch',
        stage: 4,
        start: new Date('2024-05-01T22:00:00Z'),
      },
    ])
    const [second] = groupSleepSamples([
      {
        end: new Date('2024-05-02T00:00:00Z'),
        source_name: 'Watch',
        stage: 1,
        start: new Date('2024-05-01T23:00:00Z'),
      },
      {
        end: new Date('2024-05-02T00:30:00Z'),
        source_name: 'Watch',
        stage: 6,
        start: new Date('2024-05-02T00:00:00Z'),
      },
    ])
    const night = mergeSleepPeriods([second, first])
    expect(night).toMatchObject({
      end_ms: Date.parse('2024-05-02T00:30:00Z'),
      source_name: 'Watch',
      start_ms: Date.parse('2024-05-01T22:00:00Z'),
    })
    expect(healthSleepData(night)).toEqual({
      minutes_asleep: 90,
      minutes_awake: 60,
      source_name: 'Watch',
      stages: [
        { endTime: '2024-05-01T23:00:00.000Z', stage: 4, startTime: '2024-05-01T22:00:00.000Z' },
        { endTime: '2024-05-02T00:00:00.000Z', stage: 1, startTime: '2024-05-01T23:00:00.000Z' },
        { endTime: '2024-05-02T00:30:00.000Z', stage: 6, startTime: '2024-05-02T00:00:00.000Z' },
      ],
    })
    expect(sleepExternalId(night)).toBe(sleepExternalId({ ...first, stages: [] }))
    expect(sleepExternalId(night)).not.toBe(sleepExternalId(second))
    expect(healthSleepData(second)).not.toBeNull()
    expect(healthSleepData({ ...second, stages: second.stages.slice(0, 1) })).toBeNull()
  })

  test('reads time in bed as periods stored with no stages and no time asleep, its id apart', () => {
    const samples = [
      ['2017-03-01 23:00:00 +0100', '2017-03-02 06:00:00 +0100'],
      ['2017-03-02 05:30:00 +0100', '2017-03-02 07:00:00 +0100'],
    ].map(([start, end]) => healthSleepSample(sleepRecord(`${V}InBed`, start, end, 'iPhone')))
    expect(samples[0]).toMatchObject({ in_bed: true, source_name: 'iPhone' })

    const [period, ...rest] = groupInBedSamples(samples.filter((s) => s !== null))
    expect(rest).toEqual([])
    expect(period).toMatchObject({
      end_ms: Date.parse('2017-03-02T06:00:00Z'),
      in_bed: true,
      source_name: 'iPhone',
      start_ms: Date.parse('2017-03-01T22:00:00Z'),
    })
    expect(healthInBedData(period)).toEqual({ source_name: 'iPhone' })
    expect(mergeSleepPeriods([period]).in_bed).toBe(true)
    expect(sleepExternalId(period)).toMatch(/^apple-health-sleep-[0-9a-f]{24}$/)
    expect(sleepExternalId(period)).not.toBe(sleepExternalId({ ...period, in_bed: undefined }))
  })
})

describe('workouts and mindful sessions', () => {
  const workoutXml = `<HealthData>
 <Workout workoutActivityType="HKWorkoutActivityTypeRunning" duration="30" durationUnit="min" totalDistance="5.2" totalDistanceUnit="km" totalEnergyBurned="350" totalEnergyBurnedUnit="kcal" sourceName="Fredrik’s Apple Watch" startDate="2024-05-01 07:00:00 +0200" endDate="2024-05-01 07:30:00 +0200">
  <MetadataEntry key="HKIndoorWorkout" value="0"/>
  <MetadataEntry key="HKElevationAscended" value="2850 cm"/>
  <WorkoutEvent type="HKWorkoutEventTypeSegment" date="2024-05-01 07:10:00 +0200" duration="10" durationUnit="min"/>
  <WorkoutStatistics type="${Q}HeartRate" startDate="2024-05-01 07:00:00 +0200" endDate="2024-05-01 07:30:00 +0200" average="141.4" minimum="90" maximum="171" unit="count/min"/>
  <WorkoutRoute sourceName="Fredrik’s Apple Watch" startDate="2024-05-01 07:00:00 +0200" endDate="2024-05-01 07:30:00 +0200">
   <FileReference path="/workout-routes/route_2024-05-01_7.00am.gpx"/>
  </WorkoutRoute>
 </Workout>
 <Workout workoutActivityType="HKWorkoutActivityTypeCycling" sourceName="Zwift" startDate="2024-05-02 18:00:00 +0200" endDate="2024-05-02 19:00:00 +0200">
  <MetadataEntry key="HKIndoorWorkout" value="1"/>
  <WorkoutActivity startDate="2024-05-02 18:00:00 +0200" endDate="2024-05-02 19:00:00 +0200">
   <WorkoutStatistics type="${Q}DistanceCycling" startDate="2024-05-02 18:00:00 +0200" endDate="2024-05-02 19:00:00 +0200" sum="30" unit="km"/>
   <WorkoutStatistics type="${Q}ActiveEnergyBurned" startDate="2024-05-02 18:00:00 +0200" endDate="2024-05-02 19:00:00 +0200" sum="2092" unit="kJ"/>
  </WorkoutActivity>
 </Workout>
 <Workout workoutActivityType="HKWorkoutActivityTypeCurling" sourceName="Watch" startDate="later" endDate="2024-05-02 19:00:00 +0200"/>
</HealthData>`

  test('reads a workout with its totals, statistics and metadata', () => {
    const [running, cycling, unreadable] = childrenOf(readHealthXml(workoutXml)!, 'Workout').map(
      healthWorkout,
    )
    expect(running).toMatchObject({
      activity_type: 'running',
      data: {
        average_hr: 141,
        calories: 350,
        distance: 5200,
        elevation_gain: 28.5,
        indoor: false,
        max_hr: 171,
        source_name: 'Fredrik’s Apple Watch',
        workout_type: 'HKWorkoutActivityTypeRunning',
      },
      end_time: new Date('2024-05-01T05:30:00Z'),
      key: 'workout:2024-05-01T05:00:00.000Z:Running:Fredrik’s Apple Watch',
      start_time: new Date('2024-05-01T05:00:00Z'),
      title: 'Running',
    })
    expect(running?.external_id).toMatch(/^apple-health-workout-[0-9a-f]{24}$/)
    expect(cycling).toMatchObject({
      activity_type: 'biking_stationary',
      data: { calories: 500, distance: 30000, indoor: true, source_name: 'Zwift' },
      title: 'Cycling',
    })
    expect(unreadable).toBeNull()
  })

  describe('the end of a workout', () => {
    const workout = (attributes: string) =>
      healthWorkout(
        childrenOf(
          readHealthXml(
            `<HealthData><Workout workoutActivityType="HKWorkoutActivityTypeCycling" sourceName="Strava" startDate="2016-06-27 06:32:58 +0200" ${attributes}/></HealthData>`,
          ) ?? {},
          'Workout',
        )[0],
      )
    const zeroLength = 'endDate="2016-06-27 06:32:58 +0200"'
    const start = Date.parse('2016-06-27T04:32:58Z')

    test.each([
      ['59.2', 'min', 3_552_000],
      ['3552', 's', 3_552_000],
      ['1.5', 'h', 5_400_000],
      ['1.5', 'hr', 5_400_000],
    ])('is its start plus its duration, %s %s, when the export ends it at its start', (value, unit, ms) => {
      expect(workout(`${zeroLength} duration="${value}" durationUnit="${unit}"`)?.end_time).toEqual(
        new Date(start + ms),
      )
    })

    test('is its start plus its duration when the export has no end', () => {
      expect(workout('duration="10" durationUnit="min"')?.end_time).toEqual(new Date(start + 600_000))
    })

    test('is the export end when that is after the start, whatever the duration', () => {
      expect(
        workout('endDate="2016-06-27 07:00:00 +0200" duration="59.2" durationUnit="min"')?.end_time,
      ).toEqual(new Date('2016-06-27T05:00:00Z'))
    })

    test('stays at the start without a duration, or with one in a unit not read', () => {
      expect(workout(zeroLength)?.end_time).toEqual(new Date(start))
      expect(workout(`${zeroLength} duration="3" durationUnit="d"`)?.end_time).toEqual(new Date(start))
    })

    test.each([
      ['-59.2', 'min'],
      ['0', 'min'],
      ['NaN', 'min'],
      ['1e300', 'hr'],
      ['169', 'hr'],
    ])('stays at the start with an unusable duration, %s %s', (value, unit) => {
      expect(workout(`${zeroLength} duration="${value}" durationUnit="${unit}"`)?.end_time).toEqual(
        new Date(start),
      )
      expect(workout(`duration="${value}" durationUnit="${unit}"`)).toBeNull()
    })

    test('takes a duration of up to a week', () => {
      expect(workout(`${zeroLength} duration="168" durationUnit="hr"`)?.end_time).toEqual(
        new Date(start + 7 * 86_400_000),
      )
    })

    test('keeps the id and the key of the workout as the export ends it', () => {
      const fixed = workout(`${zeroLength} duration="59.2" durationUnit="min"`)
      const before = workout(zeroLength)
      expect(fixed?.external_id).toBe(before?.external_id)
      expect(fixed?.external_id).toBe('apple-health-workout-13df809e035115eb4f831991')
      expect(fixed?.key).toBe('workout:2016-06-27T04:32:58.000Z:Cycling:Strava')
    })
  })

  test('types workouts as Aurboda does, indoors and in open water', () => {
    expect(healthWorkoutType('HKWorkoutActivityTypeTraditionalStrengthTraining')).toBe('weightlifting')
    expect(healthWorkoutType('HKWorkoutActivityTypeHighIntensityIntervalTraining')).toBe(
      'high_intensity_interval_training',
    )
    expect(healthWorkoutType('HKWorkoutActivityTypeRunning', { HKIndoorWorkout: '1' })).toBe(
      'running_treadmill',
    )
    expect(healthWorkoutType('HKWorkoutActivityTypeWalking', { HKIndoorWorkout: '1' })).toBe('walking')
    expect(healthWorkoutType('HKWorkoutActivityTypeSwimming', { HKSwimmingLocationType: '1' })).toBe(
      'swimming_pool',
    )
    expect(healthWorkoutType('HKWorkoutActivityTypeSwimming', { HKSwimmingLocationType: '2' })).toBe(
      'swimming_open_water',
    )
    expect(healthWorkoutType('HKWorkoutActivityTypeCurling')).toBe('other_workout')
    expect(healthWorkoutTitle('HKWorkoutActivityTypeTraditionalStrengthTraining')).toBe(
      'Traditional strength training',
    )
    expect(healthWorkoutTitle('')).toBe('Workout')
  })

  test('reads a mindful session as a meditation', () => {
    const session = healthMindfulSession(
      record({
        endDate: '2024-05-01 21:10:00 +0200',
        sourceName: 'Breathe',
        startDate: '2024-05-01 21:00:00 +0200',
        type: 'HKCategoryTypeIdentifierMindfulSession',
      }),
    )
    expect(session).toMatchObject({
      activity_type: 'meditation',
      data: { source_name: 'Breathe' },
      end_time: new Date('2024-05-01T19:10:00Z'),
      key: 'mindful:2024-05-01T19:00:00.000Z:Breathe',
      start_time: new Date('2024-05-01T19:00:00Z'),
    })
    expect(session?.external_id).toMatch(/^apple-health-mindful-/)
  })
})
