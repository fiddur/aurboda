import { aurbodaOnlySources, cumulativeSources, energySourceOptions, energySources } from '@aurboda/api-spec'
import { describe, expect, test, vi } from 'vitest'

import { querySplitByCumulative, splitMetricsByCumulative } from './cumulative-query.ts'

describe('splitMetricsByCumulative', () => {
  test('splits metrics into cumulative and non-cumulative', () => {
    const { cumulative, nonCumulative } = splitMetricsByCumulative([
      'heart_rate',
      'steps',
      'distance',
      'hrv_rmssd',
      'floors_climbed',
    ])

    expect(cumulative).toEqual(['steps', 'distance', 'floors_climbed'])
    expect(nonCumulative).toEqual(['heart_rate', 'hrv_rmssd'])
  })

  test('handles empty metrics', () => {
    const { cumulative, nonCumulative } = splitMetricsByCumulative([])
    expect(cumulative).toEqual([])
    expect(nonCumulative).toEqual([])
  })

  test('handles all cumulative', () => {
    const { cumulative, nonCumulative } = splitMetricsByCumulative(['steps', 'distance'])
    expect(cumulative).toEqual(['steps', 'distance'])
    expect(nonCumulative).toEqual([])
  })

  test('puts the calorie metrics in their own group, apart from the other cumulative ones', () => {
    const { aurbodaOnly, cumulative } = splitMetricsByCumulative([
      'calories_active',
      'steps',
      'calories_total',
    ])
    expect(aurbodaOnly).toEqual(['calories_active', 'calories_total'])
    expect(cumulative).toEqual(['steps'])
  })

  test('handles all non-cumulative', () => {
    const { cumulative, nonCumulative } = splitMetricsByCumulative(['heart_rate', 'hrv_rmssd'])
    expect(cumulative).toEqual([])
    expect(nonCumulative).toEqual(['heart_rate', 'hrv_rmssd'])
  })
})

describe('querySplitByCumulative', () => {
  test('runs queries for both cumulative and non-cumulative metrics', async () => {
    const queryFn = vi.fn()

    // Cumulative query result
    queryFn.mockResolvedValueOnce({
      rows: [{ metric: 'steps', value: 10000 }],
    })
    // Non-cumulative query result
    queryFn.mockResolvedValueOnce({
      rows: [{ metric: 'heart_rate', value: 72 }],
    })

    const results = await querySplitByCumulative({
      mapRow: (row) => ({ metric: row.metric as string, value: row.value as number }),
      metrics: ['steps', 'heart_rate'],
      params: [new Date('2024-01-15'), new Date('2024-01-16')],
      queryFn,
      sqlCumulative: `SELECT metric, value FROM time_series WHERE metric = ANY($1) AND time >= $2 AND time <= $3 AND source = 'health_connect_aggregate'`,
      sqlNonCumulative: `SELECT metric, value FROM time_series WHERE metric = ANY($1) AND time >= $2 AND time <= $3`,
    })

    expect(results).toEqual([
      { metric: 'steps', value: 10000 },
      { metric: 'heart_rate', value: 72 },
    ])

    expect(queryFn).toHaveBeenCalledTimes(2)
    // Cumulative query
    expect(queryFn).toHaveBeenCalledWith(
      `SELECT metric, value FROM time_series WHERE metric = ANY($1) AND time >= $2 AND time <= $3 AND source = 'health_connect_aggregate'`,
      [['steps'], new Date('2024-01-15'), new Date('2024-01-16')],
    )
    // Non-cumulative query
    expect(queryFn).toHaveBeenCalledWith(
      `SELECT metric, value FROM time_series WHERE metric = ANY($1) AND time >= $2 AND time <= $3`,
      [['heart_rate'], new Date('2024-01-15'), new Date('2024-01-16')],
    )
  })

  test('skips cumulative query when no cumulative metrics', async () => {
    const queryFn = vi.fn().mockResolvedValueOnce({
      rows: [{ metric: 'heart_rate', value: 72 }],
    })

    const results = await querySplitByCumulative({
      mapRow: (row) => ({ metric: row.metric as string, value: row.value as number }),
      metrics: ['heart_rate'],
      params: [new Date('2024-01-15'), new Date('2024-01-16')],
      queryFn,
      sqlCumulative: 'CUMULATIVE SQL',
      sqlNonCumulative: 'NON-CUMULATIVE SQL',
    })

    expect(results).toEqual([{ metric: 'heart_rate', value: 72 }])
    expect(queryFn).toHaveBeenCalledTimes(1)
    expect(queryFn).toHaveBeenCalledWith('NON-CUMULATIVE SQL', [
      ['heart_rate'],
      new Date('2024-01-15'),
      new Date('2024-01-16'),
    ])
  })

  test('skips non-cumulative query when no non-cumulative metrics', async () => {
    const queryFn = vi.fn().mockResolvedValueOnce({
      rows: [{ metric: 'steps', value: 5000 }],
    })

    const results = await querySplitByCumulative({
      mapRow: (row) => ({ metric: row.metric as string, value: row.value as number }),
      metrics: ['steps'],
      params: [new Date('2024-01-15'), new Date('2024-01-16')],
      queryFn,
      sqlCumulative: 'CUMULATIVE SQL',
      sqlNonCumulative: 'NON-CUMULATIVE SQL',
    })

    expect(results).toEqual([{ metric: 'steps', value: 5000 }])
    expect(queryFn).toHaveBeenCalledTimes(1)
    expect(queryFn).toHaveBeenCalledWith('CUMULATIVE SQL', [
      ['steps'],
      new Date('2024-01-15'),
      new Date('2024-01-16'),
    ])
  })

  test('handles very large result sets without a stack overflow', async () => {
    // Regression: `results.push(...rows.map(...))` overflows the call stack once a query
    // returns ~100k+ rows (spread passes each element as a function argument). A multi-day
    // per-second heart_rate query easily exceeds that.
    const rowCount = 500_000
    const bigRows = Array.from({ length: rowCount }, (_, i) => ({ metric: 'heart_rate', value: i }))
    const queryFn = vi.fn().mockResolvedValueOnce({ rows: bigRows })

    const results = await querySplitByCumulative({
      mapRow: (row) => ({ metric: row.metric as string, value: row.value as number }),
      metrics: ['heart_rate'],
      params: [new Date('2024-01-15'), new Date('2024-01-23')],
      queryFn,
      sqlCumulative: 'CUMULATIVE SQL',
      sqlNonCumulative: 'NON-CUMULATIVE SQL',
    })

    expect(results).toHaveLength(rowCount)
    expect(results[0]).toEqual({ metric: 'heart_rate', value: 0 })
    expect(results.at(-1)).toEqual({ metric: 'heart_rate', value: rowCount - 1 })
  })

  test('returns empty when no metrics', async () => {
    const queryFn = vi.fn()

    const results = await querySplitByCumulative({
      mapRow: (row) => row,
      metrics: [],
      params: [],
      queryFn,
      sqlCumulative: 'SQL',
      sqlNonCumulative: 'SQL',
    })

    expect(results).toEqual([])
    expect(queryFn).not.toHaveBeenCalled()
  })

  test('sends time-weighted metrics to sqlTimeWeighted when it is given', async () => {
    const queryFn = vi.fn().mockResolvedValue({ rows: [] })

    await querySplitByCumulative({
      mapRow: (row) => row,
      metrics: ['heart_rate', 'weight', 'stress_level', 'steps'],
      params: ['start'],
      queryFn,
      sqlCumulative: 'CUMULATIVE SQL',
      sqlNonCumulative: 'PLAIN SQL',
      sqlTimeWeighted: 'TIME-WEIGHTED SQL',
    })

    expect(queryFn.mock.calls.map(([sql, params]) => [sql, params[0]])).toEqual([
      ['CUMULATIVE SQL', ['steps']],
      ['TIME-WEIGHTED SQL', ['heart_rate', 'stress_level']],
      ['PLAIN SQL', ['weight']],
    ])
  })

  test('reads the calorie metrics from aurbodaOnlySources by default, the rest from the cumulative sources', async () => {
    const queryFn = vi.fn().mockResolvedValue({ rows: [] })

    await querySplitByCumulative({
      cumulativeExtraParams: [cumulativeSources],
      mapRow: (row) => row,
      metrics: ['calories_total', 'steps'],
      params: ['start', 'end'],
      queryFn,
      sqlCumulative: 'CUMULATIVE SQL',
      sqlNonCumulative: 'PLAIN SQL',
    })

    expect(queryFn.mock.calls).toEqual([
      ['CUMULATIVE SQL', [['steps'], 'start', 'end', cumulativeSources]],
      ['CUMULATIVE SQL', [['calories_total'], 'start', 'end', aurbodaOnlySources]],
    ])
  })

  test.each(energySources)('reads the calorie metrics from the %s choice', async (choice) => {
    const queryFn = vi.fn().mockResolvedValue({ rows: [] })

    await querySplitByCumulative({
      cumulativeExtraParams: [cumulativeSources, 'extra'],
      energySources: energySourceOptions[choice],
      mapRow: (row) => row,
      metrics: ['calories_active', 'distance'],
      params: ['start'],
      queryFn,
      sqlCumulative: 'CUMULATIVE SQL',
      sqlNonCumulative: 'PLAIN SQL',
    })

    expect(queryFn.mock.calls).toEqual([
      ['CUMULATIVE SQL', [['distance'], 'start', cumulativeSources, 'extra']],
      ['CUMULATIVE SQL', [['calories_active'], 'start', energySourceOptions[choice], 'extra']],
    ])
  })
})
