import type { ScorecardComputedRow, ScorecardDefinition, ScorecardRow } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import {
  addArea,
  definitionOf,
  exerciseKeysOf,
  findTest,
  levelText,
  metricDisplayName,
  moveArea,
  moveTest,
  newTestId,
  putTest,
  removeArea,
  removeTest,
  renameArea,
  renameScorecard,
  rowDefinition,
  slugId,
  templateTest,
  testReads,
  testSummary,
  uniqueId,
  unitsOf,
} from './editModel'

const row = (id: string, overrides: Partial<ScorecardRow> = {}): ScorecardRow => ({
  better: 'higher',
  id,
  name: id,
  source: { metric: 'vo2_max', pick: 'latest', type: 'metric' },
  window_months: 12,
  ...overrides,
})

const def = (): ScorecardDefinition => ({
  areas: [
    { id: 'a', name: 'A', rows: [row('a1'), row('a2'), row('a3')] },
    { id: 'b', name: 'B', rows: [row('b1')] },
    { id: 'c', name: 'C', rows: [] },
  ],
  name: 'Mine',
})

const ids = (d: ScorecardDefinition) => d.areas.map((a) => [a.id, a.rows.map((r) => r.id)])

describe('rowDefinition', () => {
  test('keeps the definition and drops what the server computed', () => {
    const computed: ScorecardComputedRow = {
      ...row('x', {
        minimum: { value: 1 },
        paired_source: { metric: 'grip_strength_right', pick: 'best', type: 'metric' },
        reference: { value: 2 },
        zero_at: 0,
      }),
      at: '2026-01-01T00:00:00Z',
      below_minimum: false,
      expired: { at: '2025-01-01T00:00:00Z', value: 1 },
      expires_at: '2027-01-01T00:00:00Z',
      minimum_points: 50,
      minimum_value: 1,
      missing: ['sex'],
      points: 100,
      reference_value: 2,
      side_difference_percent: 3,
      sides: [{ at: '2026-01-01T00:00:00Z', expires_at: '2027-01-01T00:00:00Z', side: 'left', value: 2 }],
      unit: 'kg',
      value: 2,
    }
    expect(rowDefinition(computed)).toEqual({
      better: 'higher',
      id: 'x',
      minimum: { value: 1 },
      name: 'x',
      paired_source: { metric: 'grip_strength_right', pick: 'best', type: 'metric' },
      reference: { value: 2 },
      source: { metric: 'vo2_max', pick: 'latest', type: 'metric' },
      window_months: 12,
      zero_at: 0,
    })
  })

  test('leaves out the optional keys a row does not have', () => {
    expect(Object.keys(rowDefinition(row('x'))).toSorted()).toEqual([
      'better',
      'id',
      'name',
      'source',
      'window_months',
    ])
  })

  test('definitionOf keeps the name and the areas in order', () => {
    const d = definitionOf({
      areas: [{ id: 'a', name: 'A', rows: [{ ...row('a1'), points: 5 }], score: 5 }],
      name: 'N',
    })
    expect(d).toEqual({ areas: [{ id: 'a', name: 'A', rows: [row('a1')] }], name: 'N' })
  })
})

describe('ids', () => {
  test('a slug of the name', () => {
    expect(slugId('Push-ups (max)!', 'test')).toBe('push_ups_max')
    expect(slugId('  VO2 max ', 'test')).toBe('vo2_max')
  })

  test('the fallback when nothing is left', () => {
    expect(slugId('—!?', 'test')).toBe('test')
    expect(slugId('', 'area')).toBe('area')
  })

  test('cut to 32 characters', () => {
    const id = slugId('a'.repeat(40), 'test')
    expect(id).toHaveLength(32)
    expect(slugId(`${'a'.repeat(31)} b`, 'test')).toBe('a'.repeat(31))
  })

  test('a suffix while used', () => {
    expect(uniqueId('Jump', ['jump'], 'test')).toBe('jump_2')
    expect(uniqueId('Jump', ['jump', 'jump_2'], 'test')).toBe('jump_3')
    expect(uniqueId('Jump', [], 'test')).toBe('jump')
  })

  test('test ids are unique across the whole scorecard', () => {
    expect(newTestId(def(), 'B1')).toBe('b1_2')
  })

  test('a test named "New" does not take the id of the new-test page', () => {
    expect(newTestId(def(), 'New')).toBe('new_2')
  })
})

describe('transforms', () => {
  test('rename the scorecard and an area', () => {
    expect(renameScorecard(def(), 'New').name).toBe('New')
    expect(renameArea(def(), 'b', 'Bee').areas.map((a) => a.name)).toEqual(['A', 'Bee', 'C'])
  })

  test('add an area last, with an id from its name', () => {
    const d = addArea(def(), 'Power')
    expect(d.areas.at(-1)).toEqual({ id: 'power', name: 'Power', rows: [] })
    expect(addArea(def(), 'a').areas.at(-1)?.id).toBe('a_2')
  })

  test('remove an area with its tests', () => {
    expect(ids(removeArea(def(), 'a'))).toEqual([
      ['b', ['b1']],
      ['c', []],
    ])
  })

  test('move areas, and not past the ends', () => {
    expect(moveArea(def(), 'b', -1).areas.map((a) => a.id)).toEqual(['b', 'a', 'c'])
    expect(moveArea(def(), 'b', 1).areas.map((a) => a.id)).toEqual(['a', 'c', 'b'])
    expect(moveArea(def(), 'a', -1).areas.map((a) => a.id)).toEqual(['a', 'b', 'c'])
    expect(moveArea(def(), 'c', 1).areas.map((a) => a.id)).toEqual(['a', 'b', 'c'])
  })

  test('remove a test, also the last of its area', () => {
    expect(ids(removeTest(def(), 'a2'))[0]).toEqual(['a', ['a1', 'a3']])
    expect(ids(removeTest(def(), 'b1'))[1]).toEqual(['b', []])
  })

  test('move tests within their area, and not past the ends', () => {
    expect(ids(moveTest(def(), 'a2', -1))[0]).toEqual(['a', ['a2', 'a1', 'a3']])
    expect(ids(moveTest(def(), 'a2', 1))[0]).toEqual(['a', ['a1', 'a3', 'a2']])
    expect(ids(moveTest(def(), 'a1', -1))[0]).toEqual(['a', ['a1', 'a2', 'a3']])
    expect(ids(moveTest(def(), 'a3', 1))[0]).toEqual(['a', ['a1', 'a2', 'a3']])
    expect(ids(moveTest(def(), 'b1', 1))[1]).toEqual(['b', ['b1']])
  })

  test('put a test: replace it in place, or add it last to the area', () => {
    const replaced = putTest(def(), 'c', row('a2', { name: 'Changed' }))
    expect(ids(replaced)).toEqual(ids(def()))
    expect(replaced.areas[0].rows[1].name).toBe('Changed')
    expect(ids(putTest(def(), 'c', row('new')))[2]).toEqual(['c', ['new']])
  })

  test('find a test and its area', () => {
    expect(findTest(def(), 'b1')).toEqual({ areaId: 'b', row: row('b1') })
    expect(findTest(def(), 'nope')).toBeNull()
  })

  test('the catalogue keys of record sources, once each', () => {
    const d: ScorecardDefinition = {
      areas: [
        {
          id: 'a',
          name: 'A',
          rows: [
            row('x', {
              paired_source: { exercise_name: 'Hang right', measure: 'max_time', type: 'record' },
              source: { exercise_key: 'dead_hang', measure: 'max_time', type: 'record' },
            }),
            row('y', { source: { exercise_key: 'dead_hang', measure: 'max_reps', type: 'record' } }),
            row('z'),
          ],
        },
      ],
      name: 'N',
    }
    expect(exerciseKeysOf(d)).toEqual(['dead_hang'])
  })
})

describe('testSummary', () => {
  test('a metric, latest, with a plain level', () => {
    expect(testSummary(row('x', { reference: { value: 50 } }))).toBe('VO2 Max, latest · 100 points at 50')
  })

  test('a metric, best of the window, levels by sex', () => {
    expect(
      testSummary(
        row('x', {
          reference: { female: 15, male: 25 },
          source: { metric: 'vo2_max', pick: 'best', type: 'metric' },
          window_months: 6,
        }),
      ),
    ).toBe('VO2 Max, best of 6 months · 100 points at 25 for men, 15 for women')
  })

  test('a paired metric', () => {
    expect(
      testSummary(
        row('x', {
          paired_source: { metric: 'resting_heart_rate', pick: 'best', type: 'metric' },
          source: { metric: 'vo2_max', pick: 'best', type: 'metric' },
        }),
      ),
    ).toBe('VO2 Max, best of 12 months, left and right · no level')
  })

  test('testReads names both sides of a paired test, and the level its points depend on', () => {
    const paired = row('x', {
      paired_source: { metric: 'resting_heart_rate', pick: 'latest', type: 'metric' },
      source: { metric: 'vo2_max', pick: 'best', type: 'metric' },
    })
    expect(testReads(paired)).toBe('VO2 Max, best of 12 months; Resting HR, latest')
    expect(testReads(row('x', { reference: { per: 'height', value: 1 } }))).toBe(
      'VO2 Max, latest · 100 points at 1 × your height',
    )
    const limited: ScorecardRow['source'] = {
      metric: 'vo2_max',
      pick: 'latest',
      sources: ['garmin', 'oura'],
      type: 'metric',
    }
    expect(testReads(row('x', { paired_source: limited, source: limited }))).toBe(
      'VO2 Max, latest; VO2 Max, latest · only from Garmin or Oura',
    )
  })

  test('each record measure, with the catalogue name, the key or the logged name', () => {
    const rec = (measure: 'e1rm' | 'max_reps' | 'max_time' | 'max_weight', exercise: object) =>
      testSummary(row('x', { source: { measure, type: 'record', ...exercise } as ScorecardRow['source'] }), {
        exerciseNames: { push_up: 'Push Up' },
      })
    expect(rec('max_reps', { exercise_key: 'push_up' })).toBe('Most reps of Push Up · no level')
    expect(rec('max_time', { exercise_key: 'plank' })).toBe('Longest time of plank · no level')
    expect(rec('max_weight', { exercise_name: 'My lift' })).toBe('Heaviest weight of My lift · no level')
    expect(rec('e1rm', { exercise_key: 'push_up' })).toBe('Best estimated 1RM of Push Up · no level')
  })

  test('levels per height and per bodyweight, and only the sexes given', () => {
    expect(levelText({ per: 'height', value: 1 })).toBe('1 × your height')
    expect(levelText({ per: 'bodyweight', value: 1.5 })).toBe('1.5 × your bodyweight')
    expect(levelText({ male: 10 })).toBe('10 for men')
    expect(levelText({ female: 0.8, per: 'bodyweight' })).toBe('0.8 × your bodyweight for women')
    expect(levelText({ female: 15, male: 25, value: 20 })).toBe('25 for men, 15 for women, 20 otherwise')
  })
})

describe('metric names and units', () => {
  const custom = [{ description: 'Morning mood', name: 'mood', unit: 'score' }]
  const catalog = [{ display_name: 'Broad Jump', name: 'broad_jump' }]

  test('built-in, custom, catalogue, else the key', () => {
    expect(metricDisplayName('vo2_max', custom, catalog)).toBe('VO2 Max')
    expect(metricDisplayName('mood', custom, catalog)).toBe('Morning mood')
    expect(metricDisplayName('broad_jump', custom, catalog)).toBe('Broad Jump')
    expect(metricDisplayName('unknown_thing', custom, catalog)).toBe('unknown_thing')
  })

  test('the summary names a catalogue and a custom metric with the given function', () => {
    const metricName = (m: string) => metricDisplayName(m, custom, catalog)
    expect(
      testSummary(row('x', { source: { metric: 'broad_jump', pick: 'best', type: 'metric' } }), {
        metricName,
      }),
    ).toBe('Broad Jump, best of 12 months · no level')
    expect(
      testSummary(row('x', { source: { metric: 'mood', pick: 'latest', type: 'metric' } }), { metricName }),
    ).toBe('Morning mood, latest · no level')
  })

  test('a fixed level carries the unit; per height and bodyweight do not', () => {
    expect(testSummary(row('x', { reference: { value: 60 } }), { unit: 'sec' })).toBe(
      'VO2 Max, latest · 100 points at 60 s',
    )
    expect(levelText({ female: 52, male: 61 }, 'cm')).toBe('61 cm for men, 52 cm for women')
    expect(levelText({ per: 'height', value: 1 }, 'cm')).toBe('1 × your height')
    expect(levelText({ per: 'bodyweight', value: 1 }, 'kg')).toBe('1 × your bodyweight')
  })

  test('the units of the computed rows, by id', () => {
    expect(
      unitsOf({
        areas: [{ id: 'a', name: 'A', rows: [{ ...row('x'), unit: 'sec' }, row('y')] }],
      }),
    ).toEqual({ x: 'sec' })
  })
})

describe('templateTest', () => {
  test('the template test of that id, or null', () => {
    const templates = [def()]
    expect(templateTest(templates, 'b1')).toEqual(row('b1'))
    expect(templateTest(templates, 'zz')).toBeNull()
  })
})
