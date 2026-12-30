import { scorecardDefinitionSchema } from '@aurboda/api-spec'
import { describe, expect, test, vi } from 'vitest'

import {
  definition,
  fakeScorecardService,
  memoryScorecardStore,
  SCORECARD_NOW as NOW,
} from '../../test/fake-scorecard-deps.ts'
import { loadExerciseCatalog } from '../exercise-catalog.ts'
import { definitionError } from './index.ts'

const withRow = (row: Record<string, unknown>) =>
  definition({ areas: [{ id: 'a', name: 'A', rows: [{ id: 'r', name: 'R', ...row }] }] })

const metricSource = { metric: 'vo2_max', type: 'metric' }

describe('definitionError', () => {
  const catalog = loadExerciseCatalog()

  test('a valid definition passes', () => {
    expect(definitionError(definition(), catalog)).toBeNull()
  })

  test('duplicate area ids, and row ids across areas', () => {
    const row = { id: 'r', name: 'R', source: metricSource }
    expect(
      definitionError(
        definition({
          areas: [
            { id: 'a', name: 'A', rows: [] },
            { id: 'a', name: 'B', rows: [] },
          ],
        }),
        catalog,
      ),
    ).toBe('Duplicate area id "a"')
    expect(
      definitionError(
        definition({
          areas: [
            { id: 'a', name: 'A', rows: [row] },
            { id: 'b', name: 'B', rows: [row] },
          ],
        }),
        catalog,
      ),
    ).toBe('Duplicate row id "r"')
  })

  test('an unknown exercise_key, also on the paired side', () => {
    expect(
      definitionError(
        withRow({ source: { exercise_key: 'nope', measure: 'max_time', type: 'record' } }),
        catalog,
      ),
    ).toContain('unknown exercise catalogue key "nope"')
    expect(
      definitionError(
        withRow({
          paired_source: { exercise_key: 'nope', measure: 'max_time', type: 'record' },
          source: { exercise_key: 'plank', measure: 'max_time', type: 'record' },
        }),
        catalog,
      ),
    ).toContain('"nope"')
  })

  test('a paired source of another type', () => {
    expect(
      definitionError(
        withRow({
          paired_source: { exercise_key: 'plank', measure: 'max_time', type: 'record' },
          source: metricSource,
        }),
        catalog,
      ),
    ).toContain('same type')
  })

  test('a row reading the fitness score itself, also on the paired side', () => {
    const fitness = { metric: 'fitness_score', type: 'metric' }
    expect(definitionError(withRow({ source: fitness }), catalog)).toBe(
      'Row "r": a row cannot read the fitness score itself',
    )
    expect(definitionError(withRow({ paired_source: fitness, source: metricSource }), catalog)).toBe(
      'Row "r": a row cannot read the fitness score itself',
    )
  })

  test('zero_at on the better side of a fixed reference, or equal to it', () => {
    const row = (extra: Record<string, unknown>) => withRow({ source: metricSource, ...extra })
    expect(definitionError(row({ reference: { value: 60 }, zero_at: 60 }), catalog)).toBe(
      'Row "r": zero_at must be below the reference',
    )
    expect(definitionError(row({ reference: { value: 60 }, zero_at: 100 }), catalog)).toBe(
      'Row "r": zero_at must be below the reference',
    )
    expect(definitionError(row({ reference: { female: 52, male: 61 }, zero_at: 55 }), catalog)).toBe(
      'Row "r": zero_at must be below the reference',
    )
    expect(definitionError(row({ better: 'lower', reference: { value: 60 }, zero_at: 40 }), catalog)).toBe(
      'Row "r": zero_at must be above the reference',
    )
    expect(definitionError(row({ reference: { value: 60 }, zero_at: 20 }), catalog)).toBeNull()
    expect(
      definitionError(row({ better: 'lower', reference: { value: 60 }, zero_at: 100 }), catalog),
    ).toBeNull()
    expect(definitionError(row({ reference: { per: 'height', value: 1 }, zero_at: 100 }), catalog)).toBeNull()
  })

  test('remind_days_before not shorter than the window', () => {
    const row = (extra: Record<string, unknown>) => withRow({ source: metricSource, ...extra })
    expect(definitionError(row({ remind_days_before: 30, window_months: 1 }), catalog)).toBe(
      'Row "r": remind_days_before must be shorter than the window',
    )
    expect(definitionError(row({ remind_days_before: 29, window_months: 1 }), catalog)).toBeNull()
    expect(definitionError(row({ window_months: 1 }), catalog)).toBeNull()
    expect(definitionError(row({ remind_days_before: 180, window_months: 12 }), catalog)).toBeNull()
  })

  test('a record row where lower is better', () => {
    const source = { exercise_key: 'dead_hang', measure: 'max_time', type: 'record' }
    expect(definitionError(withRow({ better: 'lower', source }), catalog)).toBe(
      'Row "r": a strength record is always the highest, so better must be higher',
    )
    expect(definitionError(withRow({ source }), catalog)).toBeNull()
  })

  test('the schema wants exactly one of exercise_key and exercise_name', () => {
    const parse = (source: Record<string, unknown>) =>
      scorecardDefinitionSchema.safeParse({
        areas: [{ id: 'a', name: 'A', rows: [{ id: 'r', name: 'R', source }] }],
        name: 'X',
      }).success
    expect(parse({ measure: 'max_time', type: 'record' })).toBe(false)
    expect(
      parse({ exercise_key: 'plank', exercise_name: 'Plank', measure: 'max_time', type: 'record' }),
    ).toBe(false)
    expect(parse({ exercise_name: 'Plank', measure: 'max_time', type: 'record' })).toBe(true)
  })
})

describe('scorecard service', () => {
  test('none until set; set answers the computed scorecard', async () => {
    const service = fakeScorecardService()
    expect(await service.get('alice')).toBeNull()
    const result = await service.set('alice', definition())
    expect(result.success).toBe(true)
    if (!result.success) return
    expect(result.data).toMatchObject({
      areas: [
        {
          id: 'aerobic',
          rows: [{ points: 90, reference_value: 50, unit: 'mL/kg/min', value: 45 }],
          score: 90,
        },
      ],
      areas_scored: 1,
      areas_total: 1,
      at: NOW.toISOString(),
      name: 'Mine',
      score: 90,
    })
    expect(await service.get('alice')).toEqual(result.data)
  })

  test('get evaluates at the given moment', async () => {
    const service = fakeScorecardService()
    await service.set('alice', definition())
    const at = new Date('2026-05-02T00:00:00Z')
    expect((await service.get('alice', at))?.at).toBe(at.toISOString())
  })

  test('set refuses an invalid definition with 400 and stores nothing', async () => {
    const store = memoryScorecardStore()
    const save = vi.spyOn(store, 'save')
    const result = await fakeScorecardService(store).set(
      'alice',
      definition({
        areas: [
          { id: 'a', name: 'A', rows: [] },
          { id: 'a', name: 'B', rows: [] },
        ],
      }),
    )
    expect(result).toEqual({ error: 'Duplicate area id "a"', status: 400, success: false })
    expect(save).not.toHaveBeenCalled()
  })

  test('delete 404s without a scorecard; restore 404s without a deleted one and 409s with a live one', async () => {
    const service = fakeScorecardService()
    expect(await service.remove('alice')).toMatchObject({ status: 404, success: false })
    expect(await service.restore('alice')).toMatchObject({ status: 404, success: false })
    await service.set('alice', definition())
    expect(await service.restore('alice')).toMatchObject({ status: 409, success: false })
    expect(await service.remove('alice')).toEqual({ data: null, success: true })
    expect(await service.get('alice')).toBeNull()
    const restored = await service.restore('alice')
    expect(restored).toMatchObject({ data: { name: 'Mine' }, success: true })
    expect(await service.get('alice')).not.toBeNull()
  })

  test('restorable only without a live scorecard and with a deleted one', async () => {
    const service = fakeScorecardService()
    expect(await service.restorable('alice')).toBe(false)
    await service.set('alice', definition())
    expect(await service.restorable('alice')).toBe(false)
    await service.remove('alice')
    expect(await service.restorable('alice')).toBe(true)
    await service.restore('alice')
    expect(await service.restorable('alice')).toBe(false)
  })
})

describe('local_only', () => {
  test('marks a custom metric and an exercise given by name, not a catalogue metric', async () => {
    const row = (id: string, source: object) => ({ id, name: id, source })
    const areas = [
      {
        id: 'a',
        name: 'A',
        rows: [
          row('built_in', metricSource),
          row('catalogue', { metric: 'broad_jump', type: 'metric' }),
          row('custom', { metric: 'my_own_metric', type: 'metric' }),
          row('named', { exercise_name: 'My lift', measure: 'max_reps', type: 'record' }),
        ],
      },
    ]
    const result = await fakeScorecardService().set('alice', definition({ areas }))
    const marked = result.success ? result.data.areas[0].rows.filter((r) => r.local_only) : []
    expect(marked.map(({ id }) => id)).toEqual(['custom', 'named'])
  })
})
