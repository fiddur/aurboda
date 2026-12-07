import { describe, expect, test } from 'vitest'

import { type FfmiInputs, ffmiPoints, type SourcedSample } from './series.ts'

const at = (iso: string) => new Date(iso)

const src = (time: Date, value: number, source = 'scale'): SourcedSample => ({ source, time, value })

const inputsOf = (overrides: Partial<FfmiInputs>): FfmiInputs => ({
  body_fat: [],
  height: [[at('2020-01-01T00:00:00Z'), 1.9]],
  lean_body_mass: [],
  weight: [],
  ...overrides,
})

const rows = (inputs: FfmiInputs, tz = 'UTC', ignored: string[] = []) =>
  ffmiPoints(inputs, tz, ignored).map((p) => [p.metric, p.time.toISOString(), p.value])

describe('ffmiPoints', () => {
  test('body fat and weight the same day', () => {
    const points = ffmiPoints(
      inputsOf({
        body_fat: [src(at('2026-06-01T07:00:00Z'), 20)],
        weight: [[at('2026-06-01T06:59:00Z'), 96]],
      }),
      'UTC',
    )
    expect(points).toEqual([
      { metric: 'ffmi', source: 'aurboda', time: at('2026-06-01T07:00:00Z'), unit: 'kg/m²', value: 21.27 },
      {
        metric: 'ffmi_normalized',
        source: 'aurboda',
        time: at('2026-06-01T07:00:00Z'),
        unit: 'kg/m²',
        value: 20.66,
      },
    ])
  })

  test('the latest body fat sample of a day wins and its time is the point time', () => {
    expect(
      rows(
        inputsOf({
          body_fat: [src(at('2026-06-01T07:00:00Z'), 30), src(at('2026-06-01T19:00:00Z'), 20)],
          weight: [[at('2026-06-01T06:00:00Z'), 96]],
        }),
      ),
    ).toEqual([
      ['ffmi', '2026-06-01T19:00:00.000Z', 21.27],
      ['ffmi_normalized', '2026-06-01T19:00:00.000Z', 20.66],
    ])
  })

  test('a weight 3 days old is used, one 8 days old is not', () => {
    const body_fat = [src(at('2026-06-10T07:00:00Z'), 20)]
    expect(rows(inputsOf({ body_fat, weight: [[at('2026-06-07T07:00:00Z'), 96]] }))).toEqual([
      ['ffmi', '2026-06-10T07:00:00.000Z', 21.27],
      ['ffmi_normalized', '2026-06-10T07:00:00.000Z', 20.66],
    ])
    expect(rows(inputsOf({ body_fat, weight: [[at('2026-06-02T07:00:00Z'), 96]] }))).toEqual([])
  })

  test('a weight at the same instant wins over a later one the same day', () => {
    expect(
      rows(
        inputsOf({
          body_fat: [src(at('2026-06-01T07:00:00Z'), 20)],
          weight: [
            [at('2026-05-31T07:00:00Z'), 80],
            [at('2026-06-01T07:00:00Z'), 96],
            [at('2026-06-01T07:30:00Z'), 120],
          ],
        }),
      ),
    ).toEqual([
      ['ffmi', '2026-06-01T07:00:00.000Z', 21.27],
      ['ffmi_normalized', '2026-06-01T07:00:00.000Z', 20.66],
    ])
  })

  test('a later same-day weight is used when it is the only one', () => {
    expect(
      rows(
        inputsOf({
          body_fat: [src(at('2026-06-01T07:00:00Z'), 20)],
          weight: [
            [at('2026-06-01T20:00:00Z'), 96],
            [at('2026-06-02T07:00:00Z'), 70],
          ],
        }),
      ),
    ).toEqual([
      ['ffmi', '2026-06-01T07:00:00.000Z', 21.27],
      ['ffmi_normalized', '2026-06-01T07:00:00.000Z', 20.66],
    ])
  })

  test('the nearest weight wins, a tie going to the earlier one', () => {
    expect(
      rows(
        inputsOf({
          body_fat: [src(at('2026-06-01T12:00:00Z'), 20)],
          weight: [
            [at('2026-06-01T10:00:00Z'), 96],
            [at('2026-06-01T14:00:00Z'), 120],
          ],
        }),
      ),
    ).toEqual([
      ['ffmi', '2026-06-01T12:00:00.000Z', 21.27],
      ['ffmi_normalized', '2026-06-01T12:00:00.000Z', 20.66],
    ])
  })

  test('body fat and lean body mass from an ignored source are left out', () => {
    const inputs = inputsOf({
      body_fat: [
        src(at('2026-06-01T07:00:00Z'), 20, 'lab_report'),
        src(at('2026-06-02T07:00:00Z'), 25),
        src(at('2026-06-01T19:00:00Z'), 30),
      ],
      lean_body_mass: [src(at('2026-06-03T07:00:00Z'), 70)],
      weight: [
        [at('2026-06-01T07:00:00Z'), 96],
        [at('2026-06-02T07:00:00Z'), 96],
      ],
    })
    expect(rows(inputs, 'UTC', ['scale'])).toEqual([
      ['ffmi', '2026-06-01T07:00:00.000Z', 21.27],
      ['ffmi_normalized', '2026-06-01T07:00:00.000Z', 20.66],
    ])
  })

  test('with every body fat source ignored, a trusted lean body mass that day still gives a value', () => {
    expect(
      rows(
        inputsOf({
          body_fat: [src(at('2026-06-01T07:00:00Z'), 30)],
          lean_body_mass: [src(at('2026-06-01T09:00:00Z'), 76.8, 'lab_report')],
          weight: [[at('2026-06-01T07:00:00Z'), 96]],
        }),
        'UTC',
        ['scale'],
      ),
    ).toEqual([
      ['ffmi', '2026-06-01T09:00:00.000Z', 21.27],
      ['ffmi_normalized', '2026-06-01T09:00:00.000Z', 20.66],
    ])
  })

  test('lean body mass alone, the latest of the day', () => {
    expect(
      rows(
        inputsOf({
          lean_body_mass: [src(at('2026-06-01T07:00:00Z'), 70), src(at('2026-06-01T09:00:00Z'), 76.8)],
        }),
      ),
    ).toEqual([
      ['ffmi', '2026-06-01T09:00:00.000Z', 21.27],
      ['ffmi_normalized', '2026-06-01T09:00:00.000Z', 20.66],
    ])
  })

  test('body fat without a usable weight falls back to the day’s lean body mass', () => {
    expect(
      rows(
        inputsOf({
          body_fat: [src(at('2026-06-01T07:00:00Z'), 20)],
          lean_body_mass: [src(at('2026-06-01T08:00:00Z'), 76.8)],
          weight: [[at('2026-05-20T07:00:00Z'), 96]],
        }),
      ),
    ).toEqual([
      ['ffmi', '2026-06-01T08:00:00.000Z', 21.27],
      ['ffmi_normalized', '2026-06-01T08:00:00.000Z', 20.66],
    ])
  })

  test('body fat with a weight wins over the day’s lean body mass', () => {
    expect(
      rows(
        inputsOf({
          body_fat: [src(at('2026-06-01T07:00:00Z'), 20)],
          lean_body_mass: [src(at('2026-06-01T08:00:00Z'), 50)],
          weight: [[at('2026-06-01T06:00:00Z'), 96]],
        }),
      ),
    ).toEqual([
      ['ffmi', '2026-06-01T07:00:00.000Z', 21.27],
      ['ffmi_normalized', '2026-06-01T07:00:00.000Z', 20.66],
    ])
  })

  test('height: the latest at or before the day, else the earliest there is', () => {
    expect(
      rows(
        inputsOf({
          height: [
            [at('2026-06-05T00:00:00Z'), 1.9],
            [at('2026-06-10T23:00:00Z'), 1.8],
          ],
          lean_body_mass: [
            src(at('2026-06-01T07:00:00Z'), 76.8),
            src(at('2026-06-07T07:00:00Z'), 76.8),
            src(at('2026-06-10T07:00:00Z'), 64.8),
          ],
        }),
      ),
    ).toEqual([
      ['ffmi', '2026-06-01T07:00:00.000Z', 21.27],
      ['ffmi_normalized', '2026-06-01T07:00:00.000Z', 20.66],
      ['ffmi', '2026-06-07T07:00:00.000Z', 21.27],
      ['ffmi_normalized', '2026-06-07T07:00:00.000Z', 20.66],
      ['ffmi', '2026-06-10T07:00:00.000Z', 20],
      ['ffmi_normalized', '2026-06-10T07:00:00.000Z', 20],
    ])
  })

  test('no height gives no points', () => {
    expect(rows(inputsOf({ height: [], lean_body_mass: [src(at('2026-06-01T07:00:00Z'), 76.8)] }))).toEqual(
      [],
    )
  })

  test('unusable inputs are skipped', () => {
    expect(
      rows(
        inputsOf({
          body_fat: [
            src(at('2026-06-01T07:00:00Z'), 100),
            src(at('2026-06-02T07:00:00Z'), -1),
            src(at('2026-06-03T07:00:00Z'), Number.NaN),
            src(at('2026-06-04T07:00:00Z'), 20),
          ],
          lean_body_mass: [
            src(at('2026-06-05T07:00:00Z'), 0),
            src(at('2026-06-06T07:00:00Z'), Number.POSITIVE_INFINITY),
          ],
          weight: [
            [at('2026-05-31T06:00:00Z'), 96],
            [at('2026-06-04T06:00:00Z'), 0],
          ],
        }),
      ),
    ).toEqual([])
    expect(
      rows(
        inputsOf({
          height: [[at('2020-01-01T00:00:00Z'), 0]],
          lean_body_mass: [src(at('2026-06-01T07:00:00Z'), 76.8)],
        }),
      ),
    ).toEqual([])
  })

  test('local days in a non-UTC time zone', () => {
    expect(
      rows(
        {
          body_fat: [src(at('2026-01-15T22:30:00Z'), 20), src(at('2026-01-15T23:20:00Z'), 20)],
          height: [[at('2020-01-01T00:00:00Z'), 1.9]],
          lean_body_mass: [],
          weight: [
            [at('2026-01-14T08:00:00Z'), 96],
            [at('2026-01-15T23:15:00Z'), 120],
          ],
        },
        'Europe/Stockholm',
      ),
    ).toEqual([
      ['ffmi', '2026-01-15T22:30:00.000Z', 21.27],
      ['ffmi_normalized', '2026-01-15T22:30:00.000Z', 20.66],
      ['ffmi', '2026-01-15T23:20:00.000Z', 26.59],
      ['ffmi_normalized', '2026-01-15T23:20:00.000Z', 25.98],
    ])
  })
})
