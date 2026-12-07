import {
  builtinDashboardMetrics,
  computedMetrics,
  ffmiMetrics,
  fitnessScoreMetrics,
  getMetricAggregation,
  isComputedMetric,
  isValidMetric,
  metricBetterDirections,
  metricLabels,
  metricUnits,
  strengthScoreGroups,
  strengthScoreMetricOf,
  strengthScoreMetrics,
} from '@aurboda/api-spec'
import { describe, expect, test } from 'vitest'

import { isHealthConnectSyncableMetric } from './schema-health-connect.ts'

describe('strength score metrics', () => {
  test('are the overall score and one per score group', () => {
    expect(strengthScoreMetrics).toEqual([
      'strength_score',
      ...strengthScoreGroups.map((g) => `strength_score_${g}`),
    ])
    expect(strengthScoreMetricOf()).toBe('strength_score')
    for (const group of strengthScoreGroups) {
      expect(strengthScoreMetricOf(group)).toBe(`strength_score_${group}`)
    }
  })

  test('each is a built-in level metric with a unit, a label, a better direction and a dashboard entry', () => {
    for (const metric of strengthScoreMetrics) {
      expect(isValidMetric(metric)).toBe(true)
      expect(metricUnits[metric]).toBe('points')
      expect(metricLabels[metric]).toMatch(/^Strength Score/)
      expect(metricBetterDirections[metric]).toBe('higher')
      expect(getMetricAggregation(metric)).toBe('avg')
      expect(builtinDashboardMetrics).toContain(metric)
    }
    expect(metricLabels.strength_score_chest).toBe('Strength Score (Chest)')
  })

  test('are computed, as only they, the fat-free mass index and the fitness score metrics are', () => {
    expect(computedMetrics).toEqual([...strengthScoreMetrics, ...ffmiMetrics, ...fitnessScoreMetrics])
    for (const metric of strengthScoreMetrics) expect(isComputedMetric(metric)).toBe(true)
    expect(isComputedMetric('weight')).toBe(false)
    expect(isComputedMetric('training_impulse')).toBe(false)
    expect(isComputedMetric('mood')).toBe(false)
  })

  test('are never synced to Health Connect', () => {
    for (const metric of strengthScoreMetrics) expect(isHealthConnectSyncableMetric(metric)).toBe(false)
  })
})

describe('fat-free mass index metrics', () => {
  test('each is a built-in level metric with a unit, a label, no better direction and a dashboard entry', () => {
    expect(ffmiMetrics).toEqual(['ffmi', 'ffmi_normalized'])
    for (const metric of ffmiMetrics) {
      expect(isValidMetric(metric)).toBe(true)
      expect(metricUnits[metric]).toBe('kg/m²')
      expect(metricLabels[metric]).toMatch(/^Fat-Free Mass Index/)
      expect(metricBetterDirections[metric]).toBeUndefined()
      expect(getMetricAggregation(metric)).toBe('avg')
      expect(builtinDashboardMetrics).toContain(metric)
    }
  })

  test('are computed and never synced to Health Connect', () => {
    for (const metric of ffmiMetrics) {
      expect(isComputedMetric(metric)).toBe(true)
      expect(isHealthConnectSyncableMetric(metric)).toBe(false)
    }
  })
})

describe('fitness score metric', () => {
  test('is a built-in level metric in points, higher is better, with a dashboard entry', () => {
    expect(fitnessScoreMetrics).toEqual(['fitness_score'])
    expect(isValidMetric('fitness_score')).toBe(true)
    expect(metricUnits.fitness_score).toBe('points')
    expect(metricLabels.fitness_score).toBe('Fitness Score')
    expect(metricBetterDirections.fitness_score).toBe('higher')
    expect(getMetricAggregation('fitness_score')).toBe('avg')
    expect(builtinDashboardMetrics).toContain('fitness_score')
  })

  test('is computed and never synced to Health Connect', () => {
    expect(isComputedMetric('fitness_score')).toBe(true)
    expect(isHealthConnectSyncableMetric('fitness_score')).toBe(false)
  })
})
