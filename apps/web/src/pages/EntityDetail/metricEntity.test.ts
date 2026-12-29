import { describe, expect, it } from 'vitest'

import {
  draftChanges,
  metricDraftOf,
  metricEditing,
  parseMetricEntityId,
  pointOfEntity,
} from './metricEntity'

describe('parseMetricEntityId', () => {
  it('reads the time, metric and source', () => {
    expect(parseMetricEntityId('2026-05-03T14:30:41.000Z|weight|withings')).toEqual({
      metric: 'weight',
      source: 'withings',
      time: '2026-05-03T14:30:41.000Z',
    })
    expect(parseMetricEntityId('2026-05-03T14:30:41.000Z|weight')?.source).toBeUndefined()
  })

  it('is null for anything else', () => {
    for (const id of ['', 'weight', 'nope|weight|oura', '2026-05-03T14:30:41.000Z||oura', 'a|b|c|d']) {
      expect(parseMetricEntityId(id)).toBeNull()
    }
  })
})

describe('pointOfEntity', () => {
  const time = new Date('2026-05-03T14:30:41.000Z')
  const points = [
    { source: 'garmin', time: new Date(time.getTime() - 200) },
    { source: 'garmin', time },
    { source: 'oura', time },
  ]
  const entity = { metric: 'weight', time: time.toISOString() }

  it('finds the exact point', () => {
    expect(pointOfEntity(points, { ...entity, source: 'oura' })).toBe(points[2])
    expect(pointOfEntity(points, { ...entity, source: undefined })).toBe(points[1])
  })

  it('does not show another one in its place', () => {
    expect(pointOfEntity(points, { ...entity, source: 'withings' })).toBeNull()
    expect(pointOfEntity(points.slice(0, 1), { ...entity, source: 'garmin' })).toBeNull()
  })
})

describe('metricEditing', () => {
  it('is open for any source of a measured metric', () => {
    expect(metricEditing('weight', 'withings')).toBe('editable')
    expect(metricEditing('mood', 'aurboda')).toBe('editable')
  })

  it('is closed for what Aurboda works out', () => {
    expect(metricEditing('hrv_sleep', 'oura')).toBe('calculated')
    expect(metricEditing('fitness_score', 'aurboda')).toBe('calculated')
  })

  it('leaves a synced value of a metric counted per day to be deleted only', () => {
    expect(metricEditing('steps', 'polar')).toBe('only_deletable')
    expect(metricEditing('distance', 'health_connect_aggregate')).toBe('only_deletable')
    expect(metricEditing('steps', 'aurboda')).toBe('editable')
  })

  it('points at the record a value belongs to', () => {
    expect(metricEditing('ldl_cholesterol', 'lab_report')).toMatchObject({ path: '/reports' })
  })
})

describe('draftChanges', () => {
  const point = { time: new Date(2026, 4, 3, 14, 30, 41), value: 72.456 }
  const draft = metricDraftOf(point)

  it('is nothing for an untouched draft', () => {
    expect(draft).toEqual({ time: '2026-05-03T14:30', value: '72.456' })
    expect(draftChanges(point, draft)).toEqual({ changes: null })
    expect(draftChanges(point, { ...draft, value: '72.4560' })).toEqual({ changes: null })
  })

  it('leaves out the time when only the value changed', () => {
    expect(draftChanges(point, { ...draft, value: '71' })).toEqual({ changes: { new_value: 71 } })
  })

  it('sends a changed time as the local minute', () => {
    expect(draftChanges(point, { ...draft, time: '2026-05-03T15:00' })).toEqual({
      changes: { new_time: new Date(2026, 4, 3, 15, 0).toISOString() },
    })
  })

  it('refuses what is no value or time', () => {
    expect(draftChanges(point, { ...draft, value: ' ' })).toHaveProperty('problem')
    expect(draftChanges(point, { ...draft, time: '' })).toHaveProperty('problem')
  })
})
