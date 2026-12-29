import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import type * as TimeSeriesModule from '../db/time-series.ts'
import type { Activity } from '../db/types.ts'

import * as db from '../db/index.ts'
import { parseMetricEntityId, toMetricEntityId } from './metric-entity-id.ts'
import {
  addActivity,
  addCustomMetric,
  addMetric,
  bulkAddMetrics,
  deleteActivity,
  deleteCustomMetric,
  deleteMetric,
  deleteMetricData,
  enqueueMetricOutboundDelete,
  getCustomMetrics,
  isInProgress,
  mergeActivities,
  updateActivity,
  updateCustomMetric,
} from './mutations.ts'
import { reanalyseActivities, reanalyseOverrideTargets } from './track-analyse.ts'
import { markWorkoutHoursDirty } from './training-load/dirty.ts'

const TX = vi.hoisted(() => ({ tx: true }))

vi.mock('../db', async () => ({
  activityTypeExists: vi.fn().mockResolvedValue(true),
  adoptCatalogMetric: vi.fn((_db: unknown, definition: { unit: string }) => Promise.resolve(definition.unit)),
  ensureActivityType: vi.fn().mockResolvedValue(true),
  checkActivityConflict: vi.fn().mockResolvedValue(false),
  getActivityTypeDefinition: vi.fn().mockResolvedValue(null),
  deleteActivity: vi.fn(),
  deleteCustomMetricDefinition: vi.fn(),
  deleteHealthBridgeStreamSamplesAt: vi.fn().mockResolvedValue(0),
  deleteTimeSeriesMetric: vi.fn(),
  deleteTimeSeriesPoint: vi.fn(),
  enqueueOutboundSync: vi.fn().mockResolvedValue(undefined),
  enqueueOutboundSyncDeletes: vi.fn().mockResolvedValue({ cancelled: 0, deleted: 0 }),
  fetchCategoryMap: vi.fn().mockResolvedValue(new Map()),
  findHcRecordId: vi.fn().mockResolvedValue(null),
  findSameInstantManualActivities: vi.fn().mockResolvedValue([]),
  findMergeableActivity: vi.fn().mockResolvedValue(null),
  getActivityById: vi.fn(),
  getActivitySourcesByIds: vi.fn().mockResolvedValue([]),
  getCustomMetricByName: vi.fn(),
  getCustomMetricDefinitions: vi.fn().mockResolvedValue([]),
  getOverrideForActivity: vi.fn().mockResolvedValue(null),
  // Pull the real source-filter rules through so the test can't drift from production.
  getSourceFilter: (await vi.importActual<typeof TimeSeriesModule>('../db/time-series.ts')).getSourceFilter,
  getStrengthPlan: vi.fn().mockResolvedValue(null),
  getUserNotesJoined: vi.fn().mockResolvedValue(undefined),
  getUserSettings: vi.fn(),
  insertCustomMetricDefinition: vi.fn(),
  insertMergedActivity: vi.fn().mockResolvedValue('new-id'),
  insertOverride: vi.fn(),
  insertTimeSeries: vi.fn(),
  listItemValueAliases: vi.fn().mockResolvedValue([]),
  materializeSuperseded: vi.fn().mockResolvedValue(undefined),
  reanchorNotes: vi.fn().mockResolvedValue(undefined),
  replaceUserNotes: vi.fn().mockResolvedValue(undefined),
  resolveOrCreateActivityType: vi
    .fn()
    .mockImplementation((_user: string, tagName: string) =>
      Promise.resolve(tagName.toLowerCase().replaceAll(/\s+/g, '_')),
    ),
  updateActivity: vi.fn(),
  upsertActivity: vi.fn(),
  updateCustomMetricDefinition: vi.fn(),
  upsertUserSettings: vi.fn(),
  withUserTransaction: vi.fn((_user: string, fn: (tx: unknown) => Promise<unknown>) => fn(TX)),
}))

vi.mock('./training-load/dirty.ts', () => ({
  markWorkoutHoursDirty: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('./track-analyse.ts', () => ({
  reanalyseActivities: vi.fn().mockResolvedValue(undefined),
  reanalyseOverrideTargets: vi.fn().mockResolvedValue(undefined),
}))

// Mock notes service to avoid testing note-sync behavior here
vi.mock('./notes', () => ({
  syncNoteTimesForEntity: vi.fn().mockResolvedValue(undefined),
}))

describe('addMetric', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('creates a metric measurement', async () => {
    vi.mocked(db.insertTimeSeries).mockResolvedValue(undefined)

    const result = await addMetric('testuser', {
      metric: 'weight',
      time: new Date('2024-01-15T08:00:00Z'),
      value: 75.5,
    })

    expect(result.success).toBe(true)
    expect(result.metric).toBe('weight')
    expect(result.value).toBe(75.5)
    expect(result.unit).toBe('kg')
    expect(result.time).toBe('2024-01-15T08:00:00.000Z')

    expect(db.insertTimeSeries).toHaveBeenCalledWith(
      TX,
      [
        {
          metric: 'weight',
          source: 'aurboda',
          time: new Date('2024-01-15T08:00:00Z'),
          unit: 'kg',
          value: 75.5,
        },
      ],
      { revive_deleted: true },
    )
  })

  test('returns correct unit for different metrics', async () => {
    vi.mocked(db.insertTimeSeries).mockResolvedValue(undefined)

    const hrResult = await addMetric('testuser', {
      metric: 'heart_rate',
      time: new Date('2024-01-15T10:00:00Z'),
      value: 72,
    })
    expect(hrResult.unit).toBe('bpm')

    const hrvResult = await addMetric('testuser', {
      metric: 'hrv_rmssd',
      time: new Date('2024-01-15T10:00:00Z'),
      value: 45,
    })
    expect(hrvResult.unit).toBe('ms')

    const stepsResult = await addMetric('testuser', {
      metric: 'steps',
      time: new Date('2024-01-15T10:00:00Z'),
      value: 5000,
    })
    expect(stepsResult.unit).toBe('count')
  })
})

describe('isInProgress', () => {
  test('is true only for data with in_progress exactly true', () => {
    expect(isInProgress({ in_progress: true })).toBe(true)
    expect(isInProgress({ in_progress: false })).toBe(false)
    expect(isInProgress({ in_progress: 'true' })).toBe(false)
    expect(isInProgress({ sets: [] })).toBe(false)
    expect(isInProgress(undefined)).toBe(false)
    expect(isInProgress(null)).toBe(false)
  })
})

describe('addActivity', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('marks the training load hours of the new session dirty', async () => {
    vi.mocked(db.upsertActivity).mockResolvedValue({ changed: true, id: 'test-id' })
    const start_time = new Date('2024-03-15T10:30:00Z')

    await addActivity('testuser', { activity_type: 'running', start_time })

    expect(markWorkoutHoursDirty).toHaveBeenCalledExactlyOnceWith('testuser', [
      expect.objectContaining({ activity_type: 'running', start_time }),
    ])
  })

  test('enqueues no Health Connect insert for an activity in progress', async () => {
    vi.mocked(db.upsertActivity).mockResolvedValue({ changed: true, id: 'test-id' })

    const result = await addActivity('testuser', {
      activity_type: 'exercise',
      data: { in_progress: true },
      start_time: new Date('2024-03-15T10:30:00Z'),
    })

    expect(result.success).toBe(true)
    expect(db.enqueueOutboundSync).not.toHaveBeenCalled()
  })

  test('answers with the id the database stored, not the one it proposed', async () => {
    vi.mocked(db.upsertActivity).mockResolvedValue({ changed: false, id: 'existing-id' })

    const result = await addActivity('testuser', {
      activity_type: 'exercise',
      start_time: new Date('2024-03-15T10:30:00Z'),
    })

    expect(result).toMatchObject({ id: 'existing-id', success: true })
  })

  describe('with a client-chosen id', () => {
    const ID = '6f1c3b2a-4d5e-4f60-8a7b-9c0d1e2f3a4b'
    const start_time = new Date('2024-03-15T10:30:00Z')

    test('stores the activity under that id when it is free', async () => {
      vi.mocked(db.getActivityById).mockResolvedValue(null)
      vi.mocked(db.upsertActivity).mockResolvedValue({ changed: true, id: ID })

      const result = await addActivity('testuser', { activity_type: 'exercise', id: ID, start_time })

      expect(db.getActivityById).toHaveBeenCalledWith('testuser', ID, true)
      expect(vi.mocked(db.upsertActivity).mock.calls[0]?.[1]).toMatchObject({ id: ID })
      expect(result).toMatchObject({ id: ID, success: true })
    })

    test('answers the activity already stored under it, unchanged', async () => {
      vi.mocked(db.getActivityById).mockResolvedValue({
        activity_type: 'meditation',
        id: ID,
        source: 'aurboda',
        start_time,
        title: 'Sit',
      })

      const result = await addActivity('testuser', {
        activity_type: 'exercise',
        end_time: new Date('2024-03-15T11:00:00Z'),
        id: ID,
        start_time: new Date('2024-03-15T10:45:00Z'),
      })

      expect(result).toEqual({
        activity_type: 'meditation',
        end_time: undefined,
        id: ID,
        start_time: start_time.toISOString(),
        success: true,
        title: 'Sit',
      })
      expect(db.upsertActivity).not.toHaveBeenCalled()
    })

    test('refuses an id whose activity was deleted with activity_deleted', async () => {
      vi.mocked(db.getActivityById).mockResolvedValue({
        activity_type: 'exercise',
        deleted_at: new Date('2024-03-15T12:00:00Z'),
        id: ID,
        source: 'aurboda',
        start_time,
      })

      const result = await addActivity('testuser', { activity_type: 'exercise', id: ID, start_time })

      expect(result).toMatchObject({ error_code: 'activity_deleted', success: false })
      expect(db.upsertActivity).not.toHaveBeenCalled()
    })
  })

  test('fails when nothing was stored', async () => {
    vi.mocked(db.upsertActivity).mockResolvedValue({ changed: false, id: undefined })

    const result = await addActivity('testuser', {
      activity_type: 'exercise',
      notes: 'kept out',
      start_time: new Date('2024-03-15T10:30:00Z'),
    })

    expect(result.success).toBe(false)
    expect(db.replaceUserNotes).not.toHaveBeenCalled()
    expect(db.enqueueOutboundSync).not.toHaveBeenCalled()
  })

  test('creates an exercise activity with required fields', async () => {
    vi.mocked(db.upsertActivity).mockResolvedValue({ changed: true, id: 'test-id' })

    const result = await addActivity('testuser', {
      activity_type: 'exercise',
      end_time: new Date('2024-03-15T11:45:00Z'),
      start_time: new Date('2024-03-15T10:30:00Z'),
    })

    expect(result.success).toBe(true)
    expect(result.activity_type).toBe('exercise')
    expect(result.start_time).toBe('2024-03-15T10:30:00.000Z')
    expect(result.end_time).toBe('2024-03-15T11:45:00.000Z')
    expect(result.id).toBeDefined()

    expect(db.upsertActivity).toHaveBeenCalledWith('testuser', {
      activity_type: 'exercise',
      data: undefined,
      end_time: new Date('2024-03-15T11:45:00Z'),
      id: expect.any(String),
      notes: undefined,
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:30:00Z'),
      title: undefined,
    })
  })

  test('creates an activity with all fields', async () => {
    vi.mocked(db.upsertActivity).mockResolvedValue({ changed: true, id: 'test-id' })

    const result = await addActivity('testuser', {
      activity_type: 'exercise',
      data: { exerciseType: 79 },
      end_time: new Date('2024-03-15T11:45:00Z'),
      notes: 'Dumbbell Bench Press: 12×30kg, 8×35kg',
      start_time: new Date('2024-03-15T10:30:00Z'),
      title: 'Upper body',
    })

    expect(result.success).toBe(true)
    expect(result.title).toBe('Upper body')
    expect(result.id).toBeDefined()

    expect(db.upsertActivity).toHaveBeenCalledWith('testuser', {
      activity_type: 'exercise',
      data: { exerciseType: 79 },
      end_time: new Date('2024-03-15T11:45:00Z'),
      id: expect.any(String),
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:30:00Z'),
      title: 'Upper body',
    })
    // Notes now persist as a notes-table row, not on the activities row.
    expect(db.replaceUserNotes).toHaveBeenCalledWith(
      'testuser',
      'activity',
      expect.any(String),
      'Dumbbell Bench Press: 12×30kg, 8×35kg',
      new Date('2024-03-15T10:30:00Z'),
      new Date('2024-03-15T11:45:00Z'),
    )
  })

  test('stores items carrying an alias under the merged value', async () => {
    vi.mocked(db.listItemValueAliases).mockResolvedValueOnce([
      {
        alias: 'Dumbbell Bicep Curl',
        created_at: new Date('2026-10-01T00:00:00Z'),
        field: 'sets.exercise',
        id: 'alias-1',
        value: 'Dumbbell Curl',
      },
    ])

    const result = await addActivity('testuser', {
      activity_type: 'strength_training',
      data: {
        sets: [
          { exercise: 'dumbbell bicep curl', reps: 10 },
          { exercise: 'Bench Press', reps: 5 },
        ],
      },
      start_time: new Date('2024-03-15T10:30:00Z'),
    })

    expect(result.success).toBe(true)
    expect(db.upsertActivity).toHaveBeenCalledWith(
      'testuser',
      expect.objectContaining({
        data: {
          sets: [
            { exercise: 'Dumbbell Curl', reps: 10 },
            { exercise: 'Bench Press', reps: 5 },
          ],
        },
      }),
    )
  })

  test('returns error when endTime is before startTime', async () => {
    const result = await addActivity('testuser', {
      activity_type: 'exercise',
      end_time: new Date('2024-03-15T09:00:00Z'),
      start_time: new Date('2024-03-15T10:30:00Z'),
    })

    expect(result.success).toBe(false)
    expect(result.error).toBe('end_time must not be before start_time')
    expect(db.upsertActivity).not.toHaveBeenCalled()
  })

  test('allows endTime equal to startTime', async () => {
    vi.mocked(db.upsertActivity).mockResolvedValue({ changed: true, id: 'test-id' })

    const result = await addActivity('testuser', {
      activity_type: 'exercise',
      end_time: new Date('2024-03-15T10:30:00Z'),
      start_time: new Date('2024-03-15T10:30:00Z'),
    })

    expect(result.success).toBe(true)
    expect(db.upsertActivity).toHaveBeenCalled()
  })

  test('creates meditation activity', async () => {
    vi.mocked(db.upsertActivity).mockResolvedValue({ changed: true, id: 'test-id' })

    const result = await addActivity('testuser', {
      activity_type: 'meditation',
      end_time: new Date('2024-03-15T07:30:00Z'),
      start_time: new Date('2024-03-15T07:00:00Z'),
      title: 'Morning meditation',
    })

    expect(result.success).toBe(true)
    expect(result.activity_type).toBe('meditation')

    expect(db.upsertActivity).toHaveBeenCalledWith('testuser', {
      activity_type: 'meditation',
      data: undefined,
      end_time: new Date('2024-03-15T07:30:00Z'),
      id: expect.any(String),
      notes: undefined,
      source: 'aurboda',
      start_time: new Date('2024-03-15T07:00:00Z'),
      title: 'Morning meditation',
    })
  })

  test('creates nap activity', async () => {
    vi.mocked(db.upsertActivity).mockResolvedValue({ changed: true, id: 'test-id' })

    const result = await addActivity('testuser', {
      activity_type: 'nap',
      end_time: new Date('2024-03-15T14:30:00Z'),
      start_time: new Date('2024-03-15T14:00:00Z'),
    })

    expect(result.success).toBe(true)
    expect(result.activity_type).toBe('nap')
  })

  test('calls onMutated callback after successful insert', async () => {
    vi.mocked(db.upsertActivity).mockResolvedValue({ changed: true, id: 'test-id' })
    const onMutated = vi.fn()

    await addActivity(
      'testuser',
      {
        activity_type: 'exercise',
        end_time: new Date('2024-03-15T11:00:00Z'),
        start_time: new Date('2024-03-15T10:00:00Z'),
      },
      onMutated,
    )

    expect(onMutated).toHaveBeenCalledWith(
      'testuser',
      'exercise',
      new Date('2024-03-15T10:00:00Z'),
      new Date('2024-03-15T11:00:00Z'),
    )
  })

  test('calls onMutated callback after merge-span extension', async () => {
    vi.mocked(db.findMergeableActivity).mockResolvedValue({
      activity_type: 'computer_active',
      id: 'existing-id',
      start_time: new Date('2024-03-15T10:00:00Z'),
    } as never)
    vi.mocked(db.updateActivity).mockResolvedValue({} as never)
    const onMutated = vi.fn()

    await addActivity(
      'testuser',
      {
        activity_type: 'computer_active',
        merge_span: 120,
        start_time: new Date('2024-03-15T10:05:00Z'),
      },
      onMutated,
    )

    expect(onMutated).toHaveBeenCalledWith(
      'testuser',
      'computer_active',
      new Date('2024-03-15T10:00:00Z'),
      new Date('2024-03-15T10:05:00Z'),
    )
  })

  test('does not call onMutated on validation failure', async () => {
    vi.mocked(db.activityTypeExists).mockResolvedValueOnce(false)
    const onMutated = vi.fn()

    await addActivity(
      'testuser',
      {
        activity_type: 'nonexistent',
        start_time: new Date('2024-03-15T10:00:00Z'),
      },
      onMutated,
    )

    expect(onMutated).not.toHaveBeenCalled()
  })
})

describe('addCustomMetric', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('creates a custom metric definition', async () => {
    vi.mocked(db.getCustomMetricByName).mockResolvedValue(null)

    const result = await addCustomMetric('testuser', {
      name: 'mood',
      unit: 'score',
    })

    expect(result.success).toBe(true)
    expect(result.data).toEqual({ name: 'mood', unit: 'score' })
    expect(db.insertCustomMetricDefinition).toHaveBeenCalledWith('testuser', {
      name: 'mood',
      unit: 'score',
    })
  })

  test('creates a custom metric with all fields', async () => {
    vi.mocked(db.getCustomMetricByName).mockResolvedValue(null)

    const result = await addCustomMetric('testuser', {
      description: 'Daily mood rating',
      max_value: 10,
      min_value: 1,
      name: 'mood',
      unit: 'score',
    })

    expect(result.success).toBe(true)
    expect(result.data?.description).toBe('Daily mood rating')
    expect(result.data?.min_value).toBe(1)
    expect(result.data?.max_value).toBe(10)
  })

  test('rejects name conflicting with built-in metric', async () => {
    const result = await addCustomMetric('testuser', {
      name: 'heart_rate',
      unit: 'bpm',
    })

    expect(result.success).toBe(false)
    expect(result.error).toContain('conflicts with a built-in metric')
    expect(db.insertCustomMetricDefinition).not.toHaveBeenCalled()
  })

  test('rejects duplicate custom metric name', async () => {
    vi.mocked(db.getCustomMetricByName).mockResolvedValue({
      name: 'mood',
      unit: 'score',
    })

    const result = await addCustomMetric('testuser', {
      name: 'mood',
      unit: 'points',
    })

    expect(result.success).toBe(false)
    expect(result.error).toContain('already exists')
    expect(db.insertCustomMetricDefinition).not.toHaveBeenCalled()
  })

  test('works when no metrics exist yet', async () => {
    vi.mocked(db.getCustomMetricByName).mockResolvedValue(null)

    const result = await addCustomMetric('testuser', {
      name: 'mood',
      unit: 'score',
    })

    expect(result.success).toBe(true)
    expect(db.insertCustomMetricDefinition).toHaveBeenCalledWith('testuser', {
      name: 'mood',
      unit: 'score',
    })
  })

  test('refuses an alias of a catalogue metric with a pointer to it', async () => {
    vi.mocked(db.getCustomMetricByName).mockResolvedValue(null)

    const result = await addCustomMetric('testuser', { name: 'ldl', unit: 'mg/dL' })

    expect(result).toEqual({
      error:
        '"ldl" is the built-in metric "ldl_cholesterol" (stored in mmol/L): add values under that name, which adds it on first use. Pass separate_metric: true to create a separate custom metric anyway.',
      success: false,
    })
    expect(db.insertCustomMetricDefinition).not.toHaveBeenCalled()
  })

  test('creates an alias-named metric with separate_metric, which is not stored', async () => {
    vi.mocked(db.getCustomMetricByName).mockResolvedValue(null)

    const result = await addCustomMetric('testuser', { name: 'ldl', separate_metric: true, unit: 'mg/dL' })

    expect(result).toEqual({ data: { name: 'ldl', unit: 'mg/dL' }, success: true })
    expect(db.insertCustomMetricDefinition).toHaveBeenCalledWith('testuser', { name: 'ldl', unit: 'mg/dL' })
  })

  test('takes a catalogue name without separate_metric', async () => {
    vi.mocked(db.getCustomMetricByName).mockResolvedValue(null)

    const result = await addCustomMetric('testuser', { name: 'ldl_cholesterol', unit: 'mg/dL' })

    expect(result.success).toBe(true)
  })
})

describe('deleteCustomMetric', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('deletes an existing custom metric', async () => {
    vi.mocked(db.deleteCustomMetricDefinition).mockResolvedValue(true)

    const result = await deleteCustomMetric('testuser', 'mood')

    expect(result.success).toBe(true)
    expect(result.deleted).toBe(true)
    expect(db.deleteCustomMetricDefinition).toHaveBeenCalledWith('testuser', 'mood')
  })

  test('returns false when metric not found', async () => {
    vi.mocked(db.deleteCustomMetricDefinition).mockResolvedValue(false)

    const result = await deleteCustomMetric('testuser', 'nonexistent')

    expect(result.success).toBe(false)
    expect(result.deleted).toBe(false)
  })
})

describe('getCustomMetrics', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('returns custom metrics from database', async () => {
    vi.mocked(db.getCustomMetricDefinitions).mockResolvedValue([
      { name: 'mood', unit: 'score' },
      { name: 'caffeine_mg', unit: 'mg' },
    ])

    const result = await getCustomMetrics('testuser')

    expect(result).toEqual([
      { name: 'mood', unit: 'score' },
      { name: 'caffeine_mg', unit: 'mg' },
    ])
  })

  test('returns empty array when no custom metrics', async () => {
    vi.mocked(db.getCustomMetricDefinitions).mockResolvedValue([])

    const result = await getCustomMetrics('testuser')

    expect(result).toEqual([])
  })
})

describe('addMetric with custom metrics', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('adds a custom metric measurement', async () => {
    vi.mocked(db.insertTimeSeries).mockResolvedValue(undefined)
    vi.mocked(db.getCustomMetricDefinitions).mockResolvedValue([{ name: 'mood', unit: 'score' }])

    const result = await addMetric('testuser', {
      metric: 'mood',
      time: new Date('2024-01-15T08:00:00Z'),
      value: 8,
    })

    expect(result.success).toBe(true)
    expect(result.metric).toBe('mood')
    expect(result.unit).toBe('score')
    expect(result.value).toBe(8)

    expect(db.insertTimeSeries).toHaveBeenCalledWith(
      TX,
      [
        {
          metric: 'mood',
          source: 'aurboda',
          time: new Date('2024-01-15T08:00:00Z'),
          unit: 'score',
          value: 8,
        },
      ],
      { revive_deleted: true },
    )
  })

  test('rejects unknown metric name', async () => {
    vi.mocked(db.getCustomMetricDefinitions).mockResolvedValue([])

    const result = await addMetric('testuser', {
      metric: 'unknown_metric',
      time: new Date('2024-01-15T08:00:00Z'),
      value: 42,
    })

    expect(result.success).toBe(false)
    expect(result.error).toContain('Invalid metric')
    expect(db.insertTimeSeries).not.toHaveBeenCalled()
  })

  test('validates custom metric value against min/max', async () => {
    vi.mocked(db.getCustomMetricDefinitions).mockResolvedValue([
      { max_value: 10, min_value: 1, name: 'mood', unit: 'score' },
    ])

    const result = await addMetric('testuser', {
      metric: 'mood',
      time: new Date('2024-01-15T08:00:00Z'),
      value: 15,
    })

    expect(result.success).toBe(false)
    expect(result.error).toContain('exceeds maximum')
    expect(db.insertTimeSeries).not.toHaveBeenCalled()
  })

  test('validates custom metric value against min', async () => {
    vi.mocked(db.getCustomMetricDefinitions).mockResolvedValue([
      { max_value: 10, min_value: 1, name: 'mood', unit: 'score' },
    ])

    const result = await addMetric('testuser', {
      metric: 'mood',
      time: new Date('2024-01-15T08:00:00Z'),
      value: 0,
    })

    expect(result.success).toBe(false)
    expect(result.error).toContain('below minimum')
    expect(db.insertTimeSeries).not.toHaveBeenCalled()
  })
})

describe('addMetric with the metric catalogue', () => {
  const time = new Date('2024-01-15T08:00:00Z')

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(db.insertTimeSeries).mockResolvedValue(undefined)
    vi.mocked(db.getCustomMetricDefinitions).mockResolvedValue([])
  })

  test('an alias adopts the catalogue metric and writes under its name', async () => {
    const result = await addMetric('testuser', { metric: 'LDL', time, value: 3.1 })

    expect(result).toMatchObject({ metric: 'ldl_cholesterol', success: true, unit: 'mmol/L', value: 3.1 })
    expect(result.entity_id).toBe('2024-01-15T08:00:00.000Z|ldl_cholesterol|aurboda')
    expect(db.adoptCatalogMetric).toHaveBeenCalledWith(TX, {
      aggregation: 'avg',
      description: 'LDL cholesterol',
      include_in_daily_summary: false,
      name: 'ldl_cholesterol',
      unit: 'mmol/L',
    })
    expect(db.insertTimeSeries).toHaveBeenCalledWith(
      TX,
      [{ metric: 'ldl_cholesterol', source: 'aurboda', time, unit: 'mmol/L', value: 3.1 }],
      { revive_deleted: true },
    )
  })

  test('writes nothing when a metric of the name was created meanwhile in another unit', async () => {
    vi.mocked(db.adoptCatalogMetric).mockResolvedValueOnce('mg/dL')

    const result = await addMetric('testuser', { metric: 'ldl', time, unit: 'mg/dL', value: 100 })

    expect(result).toMatchObject({
      error: 'Metric "ldl_cholesterol" was just added in mg/dL, not mmol/L: nothing was written. Try again.',
      success: false,
    })
    expect(db.insertTimeSeries).not.toHaveBeenCalled()
  })

  test('a failed insert fails the transaction the adoption ran in', async () => {
    vi.mocked(db.insertTimeSeries).mockRejectedValueOnce(new Error('insert failed'))

    await expect(addMetric('testuser', { metric: 'ldl', time, value: 3.1 })).rejects.toThrow('insert failed')
    expect(db.withUserTransaction).toHaveBeenCalledTimes(1)
    expect(db.adoptCatalogMetric).toHaveBeenCalledWith(
      TX,
      expect.objectContaining({ name: 'ldl_cholesterol' }),
    )
  })

  test('a given unit converts to the stored unit', async () => {
    const result = await addMetric('testuser', { metric: 'ldl', time, unit: 'mg/dL', value: 100 })

    expect(result).toMatchObject({ metric: 'ldl_cholesterol', success: true, unit: 'mmol/L', value: 2.586 })
    expect(db.insertTimeSeries).toHaveBeenCalledWith(
      TX,
      [expect.objectContaining({ unit: 'mmol/L', value: 2.586 })],
      { revive_deleted: true },
    )
  })

  test('the user’s own metric of the same name keeps its unit and gets the value converted to it', async () => {
    vi.mocked(db.getCustomMetricDefinitions).mockResolvedValue([{ name: 'ldl_cholesterol', unit: 'mg/dL' }])

    const result = await addMetric('testuser', {
      metric: 'ldl_cholesterol',
      time,
      unit: 'mmol/L',
      value: 2.586,
    })

    expect(result).toMatchObject({ metric: 'ldl_cholesterol', success: true, unit: 'mg/dL', value: 100 })
    expect(db.adoptCatalogMetric).not.toHaveBeenCalled()
  })

  test('a unit that cannot be converted is refused and nothing is adopted or inserted', async () => {
    const result = await addMetric('testuser', { metric: 'ferritin', time, unit: 'mmol/L', value: 50 })

    expect(result.success).toBe(false)
    expect(result.error).toBe(
      'Unit "mmol/L" is not accepted for "ferritin", which is stored in µg/L. Accepted units: µg/L, ng/mL.',
    )
    expect(db.adoptCatalogMetric).not.toHaveBeenCalled()
    expect(db.insertTimeSeries).not.toHaveBeenCalled()
  })

  test('no unit behaves as before', async () => {
    const result = await addMetric('testuser', { metric: 'weight', time, value: 80 })

    expect(result).toMatchObject({ metric: 'weight', success: true, unit: 'kg', value: 80 })
    expect(db.adoptCatalogMetric).not.toHaveBeenCalled()
  })

  test('a built-in metric accepts a matching unit spelling and refuses another unit', async () => {
    expect(await addMetric('testuser', { metric: 'body_fat', time, unit: '%', value: 20 })).toMatchObject({
      success: true,
      unit: 'percent',
      value: 20,
    })

    const refused = await addMetric('testuser', { metric: 'weight', time, unit: 'lb', value: 176 })
    expect(refused.success).toBe(false)
    expect(refused.error).toBe('Unit "lb" does not match "weight", which is stored in kg.')
  })

  test('an unknown metric is still refused with the same message', async () => {
    const result = await addMetric('testuser', { metric: 'no_such_metric', time, unit: 'mg', value: 1 })

    expect(result.error).toBe('Invalid metric "no_such_metric". Not a built-in or registered custom metric.')
    expect(db.adoptCatalogMetric).not.toHaveBeenCalled()
  })
})

describe('bulkAddMetrics with the metric catalogue', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(db.insertTimeSeries).mockResolvedValue(undefined)
    vi.mocked(db.getCustomMetricDefinitions).mockResolvedValue([])
  })

  test('adopts a catalogue metric once and converts each item', async () => {
    const result = await bulkAddMetrics('testuser', [
      { metric: 'waist', time: new Date('2024-01-15T08:00:00Z'), unit: 'in', value: 34 },
      { metric: 'waist_circumference', time: new Date('2024-01-16T08:00:00Z'), value: 86 },
      { metric: 'waist', time: new Date('2024-01-17T08:00:00Z'), unit: 'kg', value: 1 },
    ])

    expect(result.inserted).toBe(2)
    expect(result.errors).toEqual([
      {
        error:
          'Unit "kg" is not accepted for "waist_circumference", which is stored in cm. Accepted units: cm, in, mm, m.',
        index: 2,
      },
    ])
    expect(db.adoptCatalogMetric).toHaveBeenCalledTimes(1)
    expect(db.insertTimeSeries).toHaveBeenCalledWith(TX, [
      expect.objectContaining({ metric: 'waist_circumference', unit: 'cm', value: 86.36 }),
      expect.objectContaining({ metric: 'waist_circumference', unit: 'cm', value: 86 }),
    ])
  })

  test('refuses every item when a catalogue metric was created meanwhile in another unit', async () => {
    vi.mocked(db.adoptCatalogMetric).mockResolvedValueOnce('mm')

    const result = await bulkAddMetrics('testuser', [
      { metric: 'heart_rate', time: new Date('2024-01-15T08:00:00Z'), value: 60 },
      { metric: 'waist', time: new Date('2024-01-15T08:00:00Z'), unit: 'kg', value: 1 },
      { metric: 'waist', time: new Date('2024-01-16T08:00:00Z'), value: 86 },
    ])

    const race = 'Metric "waist_circumference" was just added in mm, not cm: nothing was written. Try again.'
    expect(result.inserted).toBe(0)
    expect(result.errors.map(({ index }) => index)).toEqual([0, 1, 2])
    expect(result.errors[0]).toEqual({ error: race, index: 0 })
    expect(result.errors[2]).toEqual({ error: race, index: 2 })
    expect(db.insertTimeSeries).not.toHaveBeenCalled()
  })

  test('a phone sensor reading is stored under phone_sensors and adopts the catalogue metric', async () => {
    const result = await bulkAddMetrics(
      'testuser',
      [{ metric: 'ambient_light', time: new Date('2024-01-15T08:00:00Z'), value: 120.5 }],
      'phone_sensors',
    )

    expect(result.inserted).toBe(1)
    expect(db.adoptCatalogMetric).toHaveBeenCalledWith(
      TX,
      expect.objectContaining({ name: 'ambient_light', unit: 'lx' }),
    )
    expect(db.insertTimeSeries).toHaveBeenCalledWith(TX, [
      expect.objectContaining({ metric: 'ambient_light', source: 'phone_sensors', unit: 'lx', value: 120.5 }),
    ])
  })

  test('a reaction time test result is stored under aurboda_tests and adopts the catalogue metric', async () => {
    const result = await bulkAddMetrics(
      'testuser',
      [{ metric: 'reaction_time_median_ms_keyboard', time: new Date('2024-01-15T08:00:00Z'), value: 287.5 }],
      'aurboda_tests',
    )

    expect(result.inserted).toBe(1)
    expect(db.adoptCatalogMetric).toHaveBeenCalledWith(
      TX,
      expect.objectContaining({ name: 'reaction_time_median_ms_keyboard', unit: 'ms' }),
    )
    expect(db.insertTimeSeries).toHaveBeenCalledWith(TX, [
      expect.objectContaining({
        metric: 'reaction_time_median_ms_keyboard',
        source: 'aurboda_tests',
        unit: 'ms',
        value: 287.5,
      }),
    ])
  })

  test('adopts nothing when every item of the metric is refused', async () => {
    const result = await bulkAddMetrics('testuser', [
      { metric: 'ferritin', time: new Date('2024-01-15T08:00:00Z'), unit: 'mmol/L', value: 1 },
    ])

    expect(result.inserted).toBe(0)
    expect(db.adoptCatalogMetric).not.toHaveBeenCalled()
    expect(db.insertTimeSeries).not.toHaveBeenCalled()
  })
})

describe('bulkAddMetrics', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('takes grade as a percent slope, flat and downhill included', async () => {
    vi.mocked(db.insertTimeSeries).mockResolvedValue(undefined)
    vi.mocked(db.getCustomMetricDefinitions).mockResolvedValue([])

    const result = await bulkAddMetrics('testuser', [
      { metric: 'grade', time: new Date('2024-01-15T08:00:00Z'), value: 4.8 },
      { metric: 'grade', time: new Date('2024-01-15T08:00:01Z'), unit: 'percent', value: 0 },
      { metric: 'grade', time: new Date('2024-01-15T08:00:02Z'), unit: '%', value: -2.5 },
      { metric: 'grade', time: new Date('2024-01-15T08:00:03Z'), unit: 'deg', value: 3 },
    ])

    expect(result.inserted).toBe(3)
    expect(result.errors).toEqual([
      { error: 'Unit "deg" does not match "grade", which is stored in %.', index: 3 },
    ])
    expect(db.insertTimeSeries).toHaveBeenCalledWith(TX, [
      expect.objectContaining({ metric: 'grade', unit: '%', value: 4.8 }),
      expect.objectContaining({ metric: 'grade', unit: '%', value: 0 }),
      expect.objectContaining({ metric: 'grade', unit: '%', value: -2.5 }),
    ])
  })

  test('inserts multiple built-in metrics in a single batch', async () => {
    vi.mocked(db.insertTimeSeries).mockResolvedValue(undefined)
    vi.mocked(db.getCustomMetricDefinitions).mockResolvedValue([])

    const result = await bulkAddMetrics('testuser', [
      {
        metric: 'heart_rate',
        time: new Date('2024-01-15T10:00:00Z'),
        value: 72,
      },
      {
        metric: 'heart_rate',
        time: new Date('2024-01-15T10:05:00Z'),
        value: 75,
      },
      { metric: 'weight', time: new Date('2024-01-15T08:00:00Z'), value: 75.5 },
    ])

    expect(result.success).toBe(true)
    expect(result.inserted).toBe(3)
    expect(result.errors).toHaveLength(0)

    expect(db.insertTimeSeries).toHaveBeenCalledTimes(1)
    expect(db.insertTimeSeries).toHaveBeenCalledWith(TX, [
      {
        metric: 'heart_rate',
        source: 'aurboda',
        time: new Date('2024-01-15T10:00:00Z'),
        unit: 'bpm',
        value: 72,
      },
      {
        metric: 'heart_rate',
        source: 'aurboda',
        time: new Date('2024-01-15T10:05:00Z'),
        unit: 'bpm',
        value: 75,
      },
      {
        metric: 'weight',
        source: 'aurboda',
        time: new Date('2024-01-15T08:00:00Z'),
        unit: 'kg',
        value: 75.5,
      },
    ])
  })

  test('collects per-item errors without failing the batch', async () => {
    vi.mocked(db.insertTimeSeries).mockResolvedValue(undefined)
    vi.mocked(db.getCustomMetricDefinitions).mockResolvedValue([])

    const result = await bulkAddMetrics('testuser', [
      {
        metric: 'heart_rate',
        time: new Date('2024-01-15T10:00:00Z'),
        value: 72,
      },
      {
        metric: 'invalid_metric',
        time: new Date('2024-01-15T10:05:00Z'),
        value: 42,
      },
      { metric: 'weight', time: new Date('2024-01-15T08:00:00Z'), value: 75.5 },
    ])

    expect(result.success).toBe(true)
    expect(result.inserted).toBe(2)
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0]).toEqual({
      error: 'Invalid metric "invalid_metric"',
      index: 1,
    })
  })

  test('validates custom metric ranges', async () => {
    vi.mocked(db.insertTimeSeries).mockResolvedValue(undefined)
    vi.mocked(db.getCustomMetricDefinitions).mockResolvedValue([
      { max_value: 10, min_value: 1, name: 'mood', unit: 'score' },
    ])

    const result = await bulkAddMetrics('testuser', [
      { metric: 'mood', time: new Date('2024-01-15T10:00:00Z'), value: 5 },
      { metric: 'mood', time: new Date('2024-01-15T11:00:00Z'), value: 15 },
      { metric: 'mood', time: new Date('2024-01-15T12:00:00Z'), value: 0 },
    ])

    expect(result.success).toBe(true)
    expect(result.inserted).toBe(1)
    expect(result.errors).toHaveLength(2)
    expect(result.errors[0].index).toBe(1)
    expect(result.errors[0].error).toContain('exceeds maximum')
    expect(result.errors[1].index).toBe(2)
    expect(result.errors[1].error).toContain('below minimum')
  })

  test('uses default source when no per-item source specified', async () => {
    vi.mocked(db.insertTimeSeries).mockResolvedValue(undefined)
    vi.mocked(db.getCustomMetricDefinitions).mockResolvedValue([])

    await bulkAddMetrics(
      'testuser',
      [
        {
          metric: 'heart_rate',
          time: new Date('2024-01-15T10:00:00Z'),
          value: 72,
        },
      ],
      'oura',
    )

    expect(db.insertTimeSeries).toHaveBeenCalledWith(TX, [expect.objectContaining({ source: 'oura' })])
  })

  test('per-item source overrides default source', async () => {
    vi.mocked(db.insertTimeSeries).mockResolvedValue(undefined)
    vi.mocked(db.getCustomMetricDefinitions).mockResolvedValue([])

    await bulkAddMetrics(
      'testuser',
      [
        {
          metric: 'heart_rate',
          source: 'garmin',
          time: new Date('2024-01-15T10:00:00Z'),
          value: 72,
        },
        {
          metric: 'heart_rate',
          time: new Date('2024-01-15T10:05:00Z'),
          value: 75,
        },
      ],
      'oura',
    )

    expect(db.insertTimeSeries).toHaveBeenCalledWith(TX, [
      expect.objectContaining({ source: 'garmin' }),
      expect.objectContaining({ source: 'oura' }),
    ])
  })

  test('defaults source to aurboda when not specified', async () => {
    vi.mocked(db.insertTimeSeries).mockResolvedValue(undefined)
    vi.mocked(db.getCustomMetricDefinitions).mockResolvedValue([])

    await bulkAddMetrics('testuser', [
      {
        metric: 'heart_rate',
        time: new Date('2024-01-15T10:00:00Z'),
        value: 72,
      },
    ])

    expect(db.insertTimeSeries).toHaveBeenCalledWith(TX, [expect.objectContaining({ source: 'aurboda' })])
  })

  test('does not call insertTimeSeries when all items are invalid', async () => {
    vi.mocked(db.getCustomMetricDefinitions).mockResolvedValue([])

    const result = await bulkAddMetrics('testuser', [
      { metric: 'unknown1', time: new Date('2024-01-15T10:00:00Z'), value: 1 },
      { metric: 'unknown2', time: new Date('2024-01-15T10:05:00Z'), value: 2 },
    ])

    expect(result.success).toBe(true)
    expect(result.inserted).toBe(0)
    expect(result.errors).toHaveLength(2)
    expect(db.insertTimeSeries).not.toHaveBeenCalled()
  })

  test('rejects cumulative metrics written from an unqueryable source (#802)', async () => {
    vi.mocked(db.insertTimeSeries).mockResolvedValue(undefined)
    vi.mocked(db.getCustomMetricDefinitions).mockResolvedValue([])

    const result = await bulkAddMetrics('testuser', [
      // steps from an arbitrary source would never be queryable → rejected.
      {
        metric: 'steps',
        source: 'tryout',
        time: new Date('2026-05-27T00:00:00Z'),
        value: 5000,
      },
      // resting_heart_rate is unrestricted → accepted from any source.
      {
        metric: 'resting_heart_rate',
        source: 'tryout',
        time: new Date('2026-05-27T00:00:00Z'),
        value: 55,
      },
    ])

    expect(result.inserted).toBe(1)
    expect(result.errors).toHaveLength(1)
    expect(result.errors[0].index).toBe(0)
    expect(result.errors[0].error).toContain('cumulative/derived')
    // Only the RHR point reaches the DB.
    expect(db.insertTimeSeries).toHaveBeenCalledWith(TX, [
      expect.objectContaining({
        metric: 'resting_heart_rate',
        source: 'tryout',
      }),
    ])
  })

  test('accepts cumulative metrics from an allowed source', async () => {
    vi.mocked(db.insertTimeSeries).mockResolvedValue(undefined)
    vi.mocked(db.getCustomMetricDefinitions).mockResolvedValue([])

    const result = await bulkAddMetrics('testuser', [
      // Default source 'aurboda' is allowed for cumulative metrics.
      { metric: 'steps', time: new Date('2026-05-27T00:00:00Z'), value: 5000 },
      {
        metric: 'steps',
        source: 'health_connect_aggregate',
        time: new Date('2026-05-28T00:00:00Z'),
        value: 6000,
      },
    ])

    expect(result.inserted).toBe(2)
    expect(result.errors).toHaveLength(0)
  })

  test('calls getCustomMetricDefinitions only once for the entire batch', async () => {
    vi.mocked(db.insertTimeSeries).mockResolvedValue(undefined)
    vi.mocked(db.getCustomMetricDefinitions).mockResolvedValue([{ name: 'mood', unit: 'score' }])

    await bulkAddMetrics('testuser', [
      { metric: 'mood', time: new Date('2024-01-15T10:00:00Z'), value: 5 },
      { metric: 'mood', time: new Date('2024-01-15T11:00:00Z'), value: 7 },
      {
        metric: 'heart_rate',
        time: new Date('2024-01-15T10:00:00Z'),
        value: 72,
      },
    ])

    expect(db.getCustomMetricDefinitions).toHaveBeenCalledTimes(1)
  })
})

describe('deleteActivity', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('deletes activity and returns success when found', async () => {
    vi.mocked(db.deleteActivity).mockResolvedValue(true)

    const result = await deleteActivity('testuser', 'activity-123')

    expect(result.success).toBe(true)
    expect(result.deleted).toBe(true)
    expect(result.id).toBe('activity-123')
    expect(db.deleteActivity).toHaveBeenCalledWith('testuser', 'activity-123')
  })

  test('returns success false when activity not found', async () => {
    vi.mocked(db.deleteActivity).mockResolvedValue(false)

    const result = await deleteActivity('testuser', 'nonexistent-activity')

    expect(result.success).toBe(false)
    expect(result.deleted).toBe(false)
    expect(result.id).toBe('nonexistent-activity')
    expect(reanalyseOverrideTargets).not.toHaveBeenCalled()
  })

  test('deleting an override re-analyses its targets', async () => {
    const override: Activity = {
      activity_type: 'running',
      id: 'override-1',
      override_target_ids: ['garmin-1'],
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
    }
    vi.mocked(db.getActivityById).mockResolvedValue(override)
    vi.mocked(db.deleteActivity).mockResolvedValue(true)

    await deleteActivity('testuser', 'override-1')

    expect(reanalyseOverrideTargets).toHaveBeenCalledExactlyOnceWith('testuser', override)
    expect(markWorkoutHoursDirty).toHaveBeenCalledExactlyOnceWith('testuser', [override])
  })
})

describe('updateActivity', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('marks the training load hours of the session as it was and as it is dirty', async () => {
    const before: Activity = {
      activity_type: 'running',
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
    }
    const after: Activity = { ...before, activity_type: 'sauna' }
    vi.mocked(db.getActivityById).mockResolvedValue(before)
    vi.mocked(db.updateActivity).mockResolvedValue(after)

    await updateActivity('testuser', 'activity-123', { activity_type: 'sauna' })

    expect(markWorkoutHoursDirty).toHaveBeenCalledExactlyOnceWith('testuser', [before, after])
  })

  test('a title change marks nothing dirty', async () => {
    const row: Activity = {
      activity_type: 'running',
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
    }
    vi.mocked(db.getActivityById).mockResolvedValue(row)
    vi.mocked(db.updateActivity).mockResolvedValue({ ...row, title: 'Evening run' })

    await updateActivity('testuser', 'activity-123', { title: 'Evening run' })

    expect(markWorkoutHoursDirty).not.toHaveBeenCalled()
  })

  test('updates activity times successfully', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue({
      activity_type: 'exercise',
      end_time: new Date('2024-03-15T11:00:00Z'),
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
    })
    vi.mocked(db.updateActivity).mockResolvedValue({
      activity_type: 'exercise',
      end_time: new Date('2024-03-15T12:00:00Z'),
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T09:00:00Z'),
    })

    const result = await updateActivity('testuser', 'activity-123', {
      end_time: new Date('2024-03-15T12:00:00Z'),
      start_time: new Date('2024-03-15T09:00:00Z'),
    })

    expect(result.success).toBe(true)
    expect(result.start_time).toBe('2024-03-15T09:00:00.000Z')
    expect(result.end_time).toBe('2024-03-15T12:00:00.000Z')
    expect(db.updateActivity).toHaveBeenCalledWith('testuser', 'activity-123', {
      activity_type: undefined,
      end_time: new Date('2024-03-15T12:00:00Z'),
      notes: undefined,
      start_time: new Date('2024-03-15T09:00:00Z'),
      title: undefined,
    })
  })

  test('updates activity title and notes', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue({
      activity_type: 'exercise',
      end_time: new Date('2024-03-15T11:00:00Z'),
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
    })
    vi.mocked(db.updateActivity).mockResolvedValue({
      activity_type: 'exercise',
      end_time: new Date('2024-03-15T11:00:00Z'),
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
      title: 'Morning workout',
    })

    const result = await updateActivity('testuser', 'activity-123', {
      notes: 'Felt great!',
      title: 'Morning workout',
    })

    expect(result.success).toBe(true)
    expect(result.title).toBe('Morning workout')
  })

  test('returns error when activity not found', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue(null)

    const result = await updateActivity('testuser', 'nonexistent-activity', {
      title: 'New title',
    })

    expect(result.success).toBe(false)
    expect(result.error).toBe('Activity not found')
    expect(result.id).toBe('nonexistent-activity')
    expect(db.updateActivity).not.toHaveBeenCalled()
  })

  test('returns error when new end_time is before existing start_time', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue({
      activity_type: 'exercise',
      end_time: new Date('2024-03-15T11:00:00Z'),
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
    })

    const result = await updateActivity('testuser', 'activity-123', {
      end_time: new Date('2024-03-15T09:00:00Z'), // Before existing start_time
    })

    expect(result.success).toBe(false)
    expect(result.error).toBe('end_time must not be before start_time')
    expect(db.updateActivity).not.toHaveBeenCalled()
  })

  test('returns error when new start_time is after existing end_time', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue({
      activity_type: 'exercise',
      end_time: new Date('2024-03-15T11:00:00Z'),
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
    })

    const result = await updateActivity('testuser', 'activity-123', {
      start_time: new Date('2024-03-15T12:00:00Z'), // After existing end_time
    })

    expect(result.success).toBe(false)
    expect(result.error).toBe('end_time must not be before start_time')
    expect(db.updateActivity).not.toHaveBeenCalled()
  })

  test('validates both new start and end times together', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue({
      activity_type: 'exercise',
      end_time: new Date('2024-03-15T11:00:00Z'),
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
    })

    const result = await updateActivity('testuser', 'activity-123', {
      end_time: new Date('2024-03-15T08:00:00Z'),
      start_time: new Date('2024-03-15T09:00:00Z'), // end_time before start_time
    })

    expect(result.success).toBe(false)
    expect(result.error).toBe('end_time must not be before start_time')
    expect(db.updateActivity).not.toHaveBeenCalled()
  })

  test('merges data with existing activity data', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue({
      activity_type: 'exercise',
      data: { exerciseType: 70, exerciseTypeName: 'strength_training' },
      end_time: new Date('2024-03-15T11:00:00Z'),
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
    })
    vi.mocked(db.updateActivity).mockResolvedValue({
      activity_type: 'exercise',
      data: { exerciseType: 81, exerciseTypeName: 'weightlifting' },
      end_time: new Date('2024-03-15T11:00:00Z'),
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
    })

    await updateActivity('testuser', 'activity-123', {
      data: { exerciseType: 81, exerciseTypeName: 'weightlifting' },
    })

    expect(db.updateActivity).toHaveBeenCalledWith('testuser', 'activity-123', {
      activity_type: undefined,
      data: { exerciseType: 81, exerciseTypeName: 'weightlifting' },
      end_time: undefined,
      notes: undefined,
      start_time: undefined,
      title: undefined,
    })
  })

  test('merges new data fields while preserving existing ones', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue({
      activity_type: 'exercise',
      data: {
        calories: 300,
        exerciseType: 70,
        exerciseTypeName: 'strength_training',
      },
      end_time: new Date('2024-03-15T11:00:00Z'),
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
    })
    vi.mocked(db.updateActivity).mockResolvedValue({
      activity_type: 'exercise',
      data: {
        calories: 300,
        exerciseType: 81,
        exerciseTypeName: 'weightlifting',
      },
      end_time: new Date('2024-03-15T11:00:00Z'),
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
    })

    await updateActivity('testuser', 'activity-123', {
      data: { exerciseType: 81, exerciseTypeName: 'weightlifting' },
    })

    // Should merge: existing {calories, exerciseType, exerciseTypeName} + new {exerciseType, exerciseTypeName}
    expect(db.updateActivity).toHaveBeenCalledWith('testuser', 'activity-123', {
      activity_type: undefined,
      data: {
        calories: 300,
        exerciseType: 81,
        exerciseTypeName: 'weightlifting',
      },
      end_time: undefined,
      notes: undefined,
      start_time: undefined,
      title: undefined,
    })
  })

  test('an edit that sends only the sets keeps the plan the session was started from', async () => {
    const activity = {
      activity_type: 'exercise',
      end_time: new Date('2024-03-15T11:00:00Z'),
      id: 'activity-123',
      source: 'aurboda' as const,
      start_time: new Date('2024-03-15T10:00:00Z'),
    }
    const kept = { last_set_at: '2024-03-15T10:50:00.000Z', plan_id: 'plan-1' }
    vi.mocked(db.getActivityById).mockResolvedValue({
      ...activity,
      data: { ...kept, sets: [{ exercise: 'Squat', reps: 5, weight: 80 }] },
    })
    vi.mocked(db.updateActivity).mockResolvedValue(activity)

    const sets = [{ exercise: 'Squat', reps: 5, weight: 82.5 }]
    await updateActivity('testuser', 'activity-123', { data: { sets } })

    expect(db.updateActivity).toHaveBeenCalledWith(
      'testuser',
      'activity-123',
      expect.objectContaining({ data: { ...kept, sets } }),
    )
  })

  test('sets data on activity with no existing data', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue({
      activity_type: 'exercise',
      end_time: new Date('2024-03-15T11:00:00Z'),
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
    })
    vi.mocked(db.updateActivity).mockResolvedValue({
      activity_type: 'exercise',
      data: { exerciseType: 56, exerciseTypeName: 'running' },
      end_time: new Date('2024-03-15T11:00:00Z'),
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
    })

    await updateActivity('testuser', 'activity-123', {
      data: { exerciseType: 56, exerciseTypeName: 'running' },
    })

    expect(db.updateActivity).toHaveBeenCalledWith('testuser', 'activity-123', {
      activity_type: undefined,
      data: { exerciseType: 56, exerciseTypeName: 'running' },
      end_time: undefined,
      notes: undefined,
      start_time: undefined,
      title: undefined,
    })
  })

  test('maps aliased items in the data it merges in', async () => {
    vi.mocked(db.listItemValueAliases).mockResolvedValueOnce([
      {
        alias: 'Dumbbell Bicep Curl',
        created_at: new Date('2026-10-01T00:00:00Z'),
        field: 'sets.exercise',
        id: 'alias-1',
        value: 'Dumbbell Curl',
      },
    ])
    vi.mocked(db.getActivityById).mockResolvedValue({
      activity_type: 'strength_training',
      data: { note: 'kept' },
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
    })
    vi.mocked(db.updateActivity).mockResolvedValue({
      activity_type: 'strength_training',
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
    })

    await updateActivity('testuser', 'activity-123', {
      data: { sets: [{ exercise: 'Dumbbell Bicep Curl' }] },
    })

    expect(db.updateActivity).toHaveBeenCalledWith(
      'testuser',
      'activity-123',
      expect.objectContaining({ data: { note: 'kept', sets: [{ exercise: 'Dumbbell Curl' }] } }),
    )
  })

  test('does not pass data when input has no data field', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue({
      activity_type: 'exercise',
      data: { exerciseType: 70 },
      end_time: new Date('2024-03-15T11:00:00Z'),
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
    })
    vi.mocked(db.updateActivity).mockResolvedValue({
      activity_type: 'exercise',
      data: { exerciseType: 70 },
      end_time: new Date('2024-03-15T11:00:00Z'),
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
    })

    await updateActivity('testuser', 'activity-123', {
      notes: 'Updated notes',
    })

    // data should be undefined (not touched) when not provided in input;
    // notes go to the notes table via replaceUserNotes, not on the activity row.
    expect(db.updateActivity).toHaveBeenCalledWith('testuser', 'activity-123', {
      activity_type: undefined,
      data: undefined,
      end_time: undefined,
      start_time: undefined,
      title: undefined,
    })
    expect(db.replaceUserNotes).toHaveBeenCalledWith(
      'testuser',
      'activity',
      'activity-123',
      'Updated notes',
      new Date('2024-03-15T10:00:00Z'),
      new Date('2024-03-15T11:00:00Z'),
    )
  })

  test('updates data and other fields together', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue({
      activity_type: 'exercise',
      end_time: new Date('2024-03-15T11:00:00Z'),
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
    })
    vi.mocked(db.updateActivity).mockResolvedValue({
      activity_type: 'exercise',
      data: { exerciseType: 81, exerciseTypeName: 'weightlifting' },
      end_time: new Date('2024-03-15T11:00:00Z'),
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
      title: 'Heavy lifting',
    })

    const result = await updateActivity('testuser', 'activity-123', {
      data: { exerciseType: 81, exerciseTypeName: 'weightlifting' },
      title: 'Heavy lifting',
    })

    expect(result.success).toBe(true)
    expect(result.title).toBe('Heavy lifting')
    expect(db.updateActivity).toHaveBeenCalledWith('testuser', 'activity-123', {
      activity_type: undefined,
      data: { exerciseType: 81, exerciseTypeName: 'weightlifting' },
      end_time: undefined,
      notes: undefined,
      start_time: undefined,
      title: 'Heavy lifting',
    })
  })

  test('updates activity_type successfully (synced source → creates override per #715)', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue({
      activity_type: 'exercise',
      end_time: new Date('2024-03-15T11:00:00Z'),
      id: 'activity-123',
      source: 'garmin',
      start_time: new Date('2024-03-15T10:00:00Z'),
    })
    vi.mocked(db.getOverrideForActivity).mockResolvedValue(null)
    vi.mocked(db.checkActivityConflict).mockResolvedValue(false)
    vi.mocked(db.insertOverride).mockResolvedValue({
      activity_type: 'meditation',
      end_time: new Date('2024-03-15T11:00:00Z'),
      id: 'override-1',
      override_target_ids: ['activity-123'],
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
    })

    const result = await updateActivity('testuser', 'activity-123', {
      activity_type: 'meditation',
    })

    expect(result.success).toBe(true)
    expect(result.activity_type).toBe('meditation')
    expect(db.insertOverride).toHaveBeenCalledWith(
      'testuser',
      ['activity-123'],
      expect.objectContaining({ activity_type: 'meditation' }),
    )
    expect(db.updateActivity).not.toHaveBeenCalled()
  })

  test('a type change re-analyses the edited row, its override and every override target', async () => {
    const rows: Record<string, Activity> = {
      'garmin-1': {
        activity_type: 'walking',
        end_time: new Date('2024-03-15T11:00:00Z'),
        id: 'garmin-1',
        source: 'garmin',
        start_time: new Date('2024-03-15T10:00:00Z'),
      },
      'strava-1': {
        activity_type: 'walking',
        end_time: new Date('2024-03-15T10:58:00Z'),
        id: 'strava-1',
        source: 'strava',
        start_time: new Date('2024-03-15T10:01:00Z'),
      },
    }
    vi.mocked(db.getActivityById).mockImplementation(async (_user, id) => rows[id] ?? null)
    vi.mocked(db.getOverrideForActivity).mockResolvedValue(null)
    vi.mocked(db.insertOverride).mockResolvedValue({
      activity_type: 'running',
      end_time: new Date('2024-03-15T11:00:00Z'),
      id: 'override-1',
      override_target_ids: ['garmin-1', 'strava-1'],
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
    })

    const result = await updateActivity('testuser', 'garmin-1', {
      activity_type: 'running',
      override_target_ids: ['strava-1'],
    })

    expect(result.success).toBe(true)
    expect(reanalyseActivities).toHaveBeenCalledExactlyOnceWith('testuser', [
      'garmin-1',
      'override-1',
      'strava-1',
    ])
  })

  test('rejects override targets that do not merge with the edited activity', async () => {
    const rows: Record<string, Activity> = {
      'garmin-1': {
        activity_type: 'walking',
        end_time: new Date('2024-03-15T11:00:00Z'),
        id: 'garmin-1',
        source: 'garmin',
        start_time: new Date('2024-03-15T10:00:00Z'),
      },
      'strava-1': {
        activity_type: 'walking',
        end_time: new Date('2024-03-15T18:00:00Z'),
        id: 'strava-1',
        source: 'strava',
        start_time: new Date('2024-03-15T17:00:00Z'),
      },
    }
    vi.mocked(db.getActivityById).mockImplementation(async (_user, id) => rows[id] ?? null)
    vi.mocked(db.getOverrideForActivity).mockResolvedValue(null)
    vi.mocked(db.getActivitySourcesByIds).mockResolvedValue([
      { id: 'garmin-1', source: 'garmin' },
      { id: 'strava-1', source: 'strava' },
    ])

    const result = await updateActivity('testuser', 'garmin-1', {
      notes: 'Evening walk',
      override_target_ids: ['strava-1'],
    })

    expect(result).toEqual({
      error: 'override targets must merge into one activity; strava-1 do not overlap garmin-1',
      id: 'garmin-1',
      success: false,
    })
    expect(db.insertOverride).not.toHaveBeenCalled()
  })

  test('re-analyses before notifying, so the rules read the recomputed features', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue({
      activity_type: 'walking',
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
    })
    vi.mocked(db.updateActivity).mockResolvedValue({
      activity_type: 'running',
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
    })
    const order: string[] = []
    vi.mocked(reanalyseActivities).mockImplementationOnce(async () => {
      order.push('reanalyse')
    })

    const result = await updateActivity('testuser', 'activity-123', { activity_type: 'running' }, () =>
      order.push('notify'),
    )

    expect(result.success).toBe(true)
    expect(order).toEqual(['reanalyse', 'notify', 'notify'])
  })

  test('a title-only change does not re-match routes', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue({
      activity_type: 'running',
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
    })
    vi.mocked(db.updateActivity).mockResolvedValue({
      activity_type: 'running',
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
      title: 'Renamed',
    })

    expect((await updateActivity('testuser', 'activity-123', { title: 'Renamed' })).success).toBe(true)
    expect(reanalyseActivities).not.toHaveBeenCalled()
  })

  test('returns error when activity_type change would violate unique constraint', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue({
      activity_type: 'exercise',
      end_time: new Date('2024-03-15T11:00:00Z'),
      id: 'activity-123',
      source: 'garmin',
      start_time: new Date('2024-03-15T10:00:00Z'),
    })
    vi.mocked(db.getOverrideForActivity).mockResolvedValue(null)
    vi.mocked(db.checkActivityConflict).mockResolvedValue(true)

    const result = await updateActivity('testuser', 'activity-123', {
      activity_type: 'meditation',
    })

    expect(result.success).toBe(false)
    expect(result.error).toContain('Cannot change activity type')
    expect(db.updateActivity).not.toHaveBeenCalled()
    expect(db.insertOverride).not.toHaveBeenCalled()
  })

  test('skips conflict check when activity_type is not changing', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue({
      activity_type: 'exercise',
      end_time: new Date('2024-03-15T11:00:00Z'),
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
    })
    vi.mocked(db.updateActivity).mockResolvedValue({
      activity_type: 'exercise',
      end_time: new Date('2024-03-15T11:00:00Z'),
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
      title: 'Updated',
    })

    await updateActivity('testuser', 'activity-123', { title: 'Updated' })

    expect(db.checkActivityConflict).not.toHaveBeenCalled()
  })

  test('enqueues HC delete when changing from exercise to meditation (aurboda source)', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue({
      activity_type: 'exercise',
      end_time: new Date('2024-03-15T11:00:00Z'),
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
    })
    vi.mocked(db.checkActivityConflict).mockResolvedValue(false)
    vi.mocked(db.findHcRecordId).mockResolvedValue('hc-record-456')
    vi.mocked(db.updateActivity).mockResolvedValue({
      activity_type: 'meditation',
      end_time: new Date('2024-03-15T11:00:00Z'),
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
    })

    await updateActivity('testuser', 'activity-123', {
      activity_type: 'meditation',
    })

    // Should enqueue a delete for the old exercise HC record
    expect(db.enqueueOutboundSync).toHaveBeenCalledWith('testuser', {
      entity_id: 'activity-123',
      entity_type: 'activity',
      hc_record_type: 'ExerciseSessionRecord',
      operation: 'delete',
      payload: { hc_record_id: 'hc-record-456' },
    })
    // Should NOT enqueue an insert for meditation (not HC-syncable)
    expect(db.enqueueOutboundSync).toHaveBeenCalledTimes(1)
  })

  test('enqueues HC insert when changing from meditation to exercise (aurboda source)', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue({
      activity_type: 'meditation',
      end_time: new Date('2024-03-15T11:00:00Z'),
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
    })
    vi.mocked(db.checkActivityConflict).mockResolvedValue(false)
    vi.mocked(db.updateActivity).mockResolvedValue({
      activity_type: 'exercise',
      end_time: new Date('2024-03-15T11:00:00Z'),
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
    })

    await updateActivity('testuser', 'activity-123', {
      activity_type: 'exercise',
    })

    // Should enqueue an insert for the new exercise HC record
    expect(db.enqueueOutboundSync).toHaveBeenCalledWith('testuser', {
      entity_id: 'activity-123',
      entity_type: 'activity',
      hc_record_type: 'ExerciseSessionRecord',
      operation: 'insert',
      payload: expect.objectContaining({ activity_type: 'exercise' }),
    })
  })

  test('enqueues nothing while the updated activity is in progress', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue({
      activity_type: 'exercise',
      data: { in_progress: true },
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
    })
    vi.mocked(db.updateActivity).mockResolvedValue({
      activity_type: 'exercise',
      data: { in_progress: true, last_set_at: '2024-03-15T10:20:00Z' },
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
    })

    const result = await updateActivity('testuser', 'activity-123', {
      data: { last_set_at: '2024-03-15T10:20:00Z' },
    })

    expect(result.success).toBe(true)
    expect(db.enqueueOutboundSync).not.toHaveBeenCalled()
  })

  test('deletes the old-type HC record of a synced activity set back in progress', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue({
      activity_type: 'exercise',
      data: { in_progress: true },
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
    })
    vi.mocked(db.checkActivityConflict).mockResolvedValue(false)
    vi.mocked(db.findHcRecordId).mockResolvedValue('hc-record-456')
    vi.mocked(db.updateActivity).mockResolvedValue({
      activity_type: 'nap',
      data: { in_progress: true },
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
    })

    await updateActivity('testuser', 'activity-123', { activity_type: 'nap' })

    expect(db.enqueueOutboundSync).toHaveBeenCalledTimes(1)
    expect(db.enqueueOutboundSync).toHaveBeenCalledWith('testuser', {
      entity_id: 'activity-123',
      entity_type: 'activity',
      hc_record_type: 'ExerciseSessionRecord',
      operation: 'delete',
      payload: { hc_record_id: 'hc-record-456' },
    })
  })

  test('calls onMutated callback after successful update', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue({
      activity_type: 'exercise',
      end_time: new Date('2024-03-15T11:00:00Z'),
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
    })
    vi.mocked(db.updateActivity).mockResolvedValue({
      activity_type: 'exercise',
      end_time: new Date('2024-03-15T12:00:00Z'),
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T09:00:00Z'),
    })
    const onMutated = vi.fn()

    await updateActivity('testuser', 'activity-123', { title: 'Updated' }, onMutated)

    expect(onMutated).toHaveBeenCalledWith(
      'testuser',
      'exercise',
      new Date('2024-03-15T09:00:00Z'),
      new Date('2024-03-15T12:00:00Z'),
    )
  })

  test('calls onMutated for both old and new type on type change', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue({
      activity_type: 'nap',
      end_time: new Date('2024-03-15T11:00:00Z'),
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
    })
    vi.mocked(db.updateActivity).mockResolvedValue({
      activity_type: 'rest',
      end_time: new Date('2024-03-15T11:00:00Z'),
      id: 'activity-123',
      source: 'aurboda',
      start_time: new Date('2024-03-15T10:00:00Z'),
    })
    const onMutated = vi.fn()

    await updateActivity('testuser', 'activity-123', { activity_type: 'rest' }, onMutated)

    expect(onMutated).toHaveBeenCalledTimes(2)
    expect(onMutated).toHaveBeenCalledWith(
      'testuser',
      'rest',
      new Date('2024-03-15T10:00:00Z'),
      new Date('2024-03-15T11:00:00Z'),
    )
    expect(onMutated).toHaveBeenCalledWith(
      'testuser',
      'nap',
      new Date('2024-03-15T10:00:00Z'),
      new Date('2024-03-15T11:00:00Z'),
    )
  })

  test('does not call onMutated when activity not found', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue(null)
    const onMutated = vi.fn()

    await updateActivity('testuser', 'nonexistent', { title: 'x' }, onMutated)

    expect(onMutated).not.toHaveBeenCalled()
  })

  describe('synced-source overrides (issue #715)', () => {
    test('first edit on a synced (garmin) activity creates an aurboda override', async () => {
      vi.mocked(db.getActivityById).mockResolvedValue({
        activity_type: 'meditation',
        end_time: new Date('2026-05-05T10:30:00Z'),
        id: 'garmin-1',
        source: 'garmin',
        start_time: new Date('2026-05-05T10:00:00Z'),
      })
      vi.mocked(db.getOverrideForActivity).mockResolvedValue(null)
      vi.mocked(db.insertOverride).mockResolvedValue({
        activity_type: 'pipeceremony',
        end_time: new Date('2026-05-05T10:30:00Z'),
        id: 'override-1',
        override_target_ids: ['garmin-1'],
        source: 'aurboda',
        start_time: new Date('2026-05-05T10:00:00Z'),
      })

      const result = await updateActivity('testuser', 'garmin-1', {
        activity_type: 'pipeceremony',
      })

      expect(result.success).toBe(true)
      expect(db.insertOverride).toHaveBeenCalledWith(
        'testuser',
        ['garmin-1'],
        expect.objectContaining({ activity_type: 'pipeceremony' }),
      )
      expect(db.updateActivity).not.toHaveBeenCalled()
      // No outbound HC sync should be enqueued for override rows.
      expect(db.enqueueOutboundSync).not.toHaveBeenCalled()
    })

    test('second edit on a synced activity updates the existing override in place', async () => {
      vi.mocked(db.getActivityById).mockResolvedValue({
        activity_type: 'meditation',
        end_time: new Date('2026-05-05T10:30:00Z'),
        id: 'garmin-1',
        source: 'garmin',
        start_time: new Date('2026-05-05T10:00:00Z'),
      })
      vi.mocked(db.getOverrideForActivity).mockResolvedValue({
        activity_type: 'pipeceremony',
        end_time: new Date('2026-05-05T10:30:00Z'),
        id: 'override-1',
        override_target_ids: ['garmin-1'],
        source: 'aurboda',
        start_time: new Date('2026-05-05T10:00:00Z'),
      })
      vi.mocked(db.updateActivity).mockResolvedValue({
        activity_type: 'pipeceremony',
        end_time: new Date('2026-05-05T10:30:00Z'),
        id: 'override-1',
        override_target_ids: ['garmin-1'],
        source: 'aurboda',
        start_time: new Date('2026-05-05T10:00:00Z'),
      })

      const result = await updateActivity('testuser', 'garmin-1', {
        notes: 'second pipe ceremony this week',
      })

      expect(result.success).toBe(true)
      expect(db.insertOverride).not.toHaveBeenCalled()
      expect(db.updateActivity).toHaveBeenCalledWith('testuser', 'override-1', expect.any(Object))
    })

    test('a merged-view edit snapshots every source into the new override', async () => {
      const sets = [{ exercise: 'Bench Press', reps: 8, weight_kg: 60 }]
      const rows: Record<string, Activity> = {
        'garmin-1': {
          activity_type: 'strength_training',
          data: { avg_hr: 110, calories: 300 },
          end_time: new Date('2026-10-27T17:50:00Z'),
          id: 'garmin-1',
          source: 'garmin',
          start_time: new Date('2026-10-27T17:00:00Z'),
          title: 'Styrka',
        },
        'gravl-1': {
          activity_type: 'strength_training',
          data: { sets },
          end_time: new Date('2026-10-27T17:45:00Z'),
          id: 'gravl-1',
          source: 'gravl',
          start_time: new Date('2026-10-27T16:58:00Z'),
          title: 'Hotel gym',
        },
      }
      vi.mocked(db.getActivityById).mockImplementation(async (_user, id) => rows[id] ?? null)
      vi.mocked(db.getOverrideForActivity).mockResolvedValue(null)
      vi.mocked(db.getActivitySourcesByIds).mockResolvedValue([
        { id: 'garmin-1', source: 'garmin' },
        { id: 'gravl-1', source: 'gravl' },
      ])
      vi.mocked(db.insertOverride).mockResolvedValue({
        activity_type: 'strength_training',
        id: 'override-1',
        override_target_ids: ['garmin-1', 'gravl-1'],
        source: 'aurboda',
        start_time: new Date('2026-10-27T16:58:00Z'),
      })

      const result = await updateActivity('testuser', 'garmin-1', {
        notes: 'Felt strong',
        override_target_ids: ['garmin-1', 'gravl-1'],
      })

      expect(result.success).toBe(true)
      expect(db.insertOverride).toHaveBeenCalledExactlyOnceWith('testuser', ['garmin-1', 'gravl-1'], {
        activity_type: 'strength_training',
        data: { avg_hr: 110, calories: 300, sets },
        end_time: new Date('2026-10-27T17:50:00Z'),
        start_time: new Date('2026-10-27T16:58:00Z'),
        title: 'Hotel gym',
      })
    })

    test('a merged-view edit merges different-type targets by category, as the merged view does', async () => {
      const rows: Record<string, Activity> = {
        'garmin-1': {
          activity_type: 'running',
          end_time: new Date('2026-10-28T11:00:00Z'),
          id: 'garmin-1',
          source: 'garmin',
          start_time: new Date('2026-10-28T10:00:00Z'),
          title: 'A',
        },
        'strava-1': {
          activity_type: 'run',
          data: { x: 1 },
          end_time: new Date('2026-10-28T10:55:00Z'),
          id: 'strava-1',
          source: 'strava',
          start_time: new Date('2026-10-28T10:01:00Z'),
          title: 'B',
        },
      }
      vi.mocked(db.getActivityById).mockImplementation(async (_user, id) => rows[id] ?? null)
      vi.mocked(db.getOverrideForActivity).mockResolvedValue(null)
      vi.mocked(db.getActivitySourcesByIds).mockResolvedValue([
        { id: 'garmin-1', source: 'garmin' },
        { id: 'strava-1', source: 'strava' },
      ])
      vi.mocked(db.fetchCategoryMap).mockResolvedValueOnce(
        new Map([
          ['run', 'exercise'],
          ['running', 'exercise'],
        ]),
      )
      vi.mocked(db.insertOverride).mockResolvedValue({
        activity_type: 'running',
        id: 'override-1',
        override_target_ids: ['garmin-1', 'strava-1'],
        source: 'aurboda',
        start_time: new Date('2026-10-28T10:00:00Z'),
      })

      const result = await updateActivity('testuser', 'garmin-1', {
        notes: 'Easy',
        override_target_ids: ['garmin-1', 'strava-1'],
      })

      expect(result.success).toBe(true)
      expect(db.insertOverride).toHaveBeenCalledExactlyOnceWith(
        'testuser',
        ['garmin-1', 'strava-1'],
        expect.objectContaining({ data: expect.objectContaining({ x: 1 }), title: 'A' }),
      )
    })

    test('aurboda-source target is updated in place (no override created)', async () => {
      vi.mocked(db.getActivityById).mockResolvedValue({
        activity_type: 'meditation',
        end_time: new Date('2026-05-05T10:30:00Z'),
        id: 'aurboda-1',
        source: 'aurboda',
        start_time: new Date('2026-05-05T10:00:00Z'),
      })
      vi.mocked(db.updateActivity).mockResolvedValue({
        activity_type: 'pipeceremony',
        end_time: new Date('2026-05-05T10:30:00Z'),
        id: 'aurboda-1',
        source: 'aurboda',
        start_time: new Date('2026-05-05T10:00:00Z'),
      })

      const result = await updateActivity('testuser', 'aurboda-1', {
        activity_type: 'pipeceremony',
      })

      expect(result.success).toBe(true)
      expect(db.getOverrideForActivity).not.toHaveBeenCalled()
      expect(db.insertOverride).not.toHaveBeenCalled()
      expect(db.updateActivity).toHaveBeenCalledWith('testuser', 'aurboda-1', expect.any(Object))
    })
  })
})

describe('updateCustomMetric', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('updates unit field', async () => {
    vi.mocked(db.updateCustomMetricDefinition).mockResolvedValue({
      name: 'mood',
      unit: 'points',
    })

    const result = await updateCustomMetric('testuser', 'mood', {
      unit: 'points',
    })

    expect(result.success).toBe(true)
    expect(result.data?.unit).toBe('points')
  })

  test('updates description field', async () => {
    vi.mocked(db.updateCustomMetricDefinition).mockResolvedValue({
      description: 'Daily mood rating',
      name: 'mood',
      unit: 'score',
    })

    const result = await updateCustomMetric('testuser', 'mood', {
      description: 'Daily mood rating',
    })

    expect(result.success).toBe(true)
    expect(result.data?.description).toBe('Daily mood rating')
  })

  test('clears min_value with null', async () => {
    vi.mocked(db.updateCustomMetricDefinition).mockResolvedValue({
      max_value: 10,
      name: 'mood',
      unit: 'score',
    })

    const result = await updateCustomMetric('testuser', 'mood', {
      minValue: null,
    })

    expect(db.updateCustomMetricDefinition).toHaveBeenCalledWith('testuser', 'mood', { min_value: null })
    expect(result.success).toBe(true)
    expect(result.data?.min_value).toBeUndefined()
    expect(result.data?.max_value).toBe(10)
  })

  test('clears max_value with null', async () => {
    vi.mocked(db.updateCustomMetricDefinition).mockResolvedValue({
      min_value: 1,
      name: 'mood',
      unit: 'score',
    })

    const result = await updateCustomMetric('testuser', 'mood', {
      maxValue: null,
    })

    expect(db.updateCustomMetricDefinition).toHaveBeenCalledWith('testuser', 'mood', { max_value: null })
    expect(result.success).toBe(true)
    expect(result.data?.max_value).toBeUndefined()
    expect(result.data?.min_value).toBe(1)
  })

  test('returns error when metric not found', async () => {
    vi.mocked(db.updateCustomMetricDefinition).mockResolvedValue(null)

    const result = await updateCustomMetric('testuser', 'nonexistent', {
      unit: 'mg',
    })

    expect(result.success).toBe(false)
    expect(result.error).toContain('not found')
  })

  test('updates include_in_daily_summary flag', async () => {
    vi.mocked(db.updateCustomMetricDefinition).mockResolvedValue({
      include_in_daily_summary: true,
      name: 'fissure_pain',
      unit: 'score',
    })

    const result = await updateCustomMetric('testuser', 'fissure_pain', {
      include_in_daily_summary: true,
    })

    expect(result.success).toBe(true)
    expect(db.updateCustomMetricDefinition).toHaveBeenCalledWith('testuser', 'fissure_pain', {
      include_in_daily_summary: true,
    })
    expect(result.data?.include_in_daily_summary).toBe(true)
  })

  test('partial update preserves other fields', async () => {
    vi.mocked(db.updateCustomMetricDefinition).mockResolvedValue({
      description: 'Daily mood',
      max_value: 10,
      min_value: 1,
      name: 'mood',
      unit: 'points',
    })

    const result = await updateCustomMetric('testuser', 'mood', {
      unit: 'points',
    })

    expect(result.success).toBe(true)
    expect(result.data).toEqual({
      description: 'Daily mood',
      max_value: 10,
      min_value: 1,
      name: 'mood',
      unit: 'points',
    })
  })
})

describe('deleteMetric', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('deletes a measurement and returns success', async () => {
    vi.mocked(db.deleteTimeSeriesPoint).mockResolvedValue(true)

    const result = await deleteMetric('testuser', 'weight', new Date('2024-01-15T08:00:00Z'), 'manual')

    expect(result.success).toBe(true)
    expect(result.deleted).toBe(true)
    expect(result.metric).toBe('weight')
    expect(result.time).toBe('2024-01-15T08:00:00.000Z')
    expect(db.deleteTimeSeriesPoint).toHaveBeenCalledWith(
      'testuser',
      'weight',
      new Date('2024-01-15T08:00:00Z'),
      'manual',
    )
  })

  test('returns false when measurement not found', async () => {
    vi.mocked(db.deleteTimeSeriesPoint).mockResolvedValue(false)

    const result = await deleteMetric('testuser', 'weight', new Date('2024-01-15T08:00:00Z'), 'aurboda')

    expect(result.success).toBe(false)
    expect(result.deleted).toBe(false)
    expect(db.enqueueOutboundSyncDeletes).not.toHaveBeenCalled()
  })

  test('takes a point Aurboda wrote off Health Connect', async () => {
    vi.mocked(db.deleteTimeSeriesPoint).mockResolvedValue(true)

    await deleteMetric('testuser', 'weight', new Date('2024-01-15T08:00:00Z'), 'aurboda')

    expect(db.enqueueOutboundSyncDeletes).toHaveBeenCalledWith('testuser', 'time_series', [
      { entity_id: 'weight|2024-01-15T08:00:00.000Z', hc_record_type: 'WeightRecord' },
    ])
  })

  test("leaves Health Connect alone for another source's point at the same instant", async () => {
    vi.mocked(db.deleteTimeSeriesPoint).mockResolvedValue(true)

    await deleteMetric('testuser', 'weight', new Date('2024-01-15T08:00:00Z'), 'withings')
    await deleteMetric('testuser', 'weight', new Date('2024-01-15T08:00:00Z'), 'manual')

    expect(db.enqueueOutboundSyncDeletes).not.toHaveBeenCalled()
  })

  test("drops a deleted Health Bridge point's rows in the stream index", async () => {
    vi.mocked(db.deleteTimeSeriesPoint).mockResolvedValue(true)

    await deleteMetric('testuser', 'heart_rate', new Date('2024-01-15T08:00:00Z'), 'apple_health')

    expect(db.deleteHealthBridgeStreamSamplesAt).toHaveBeenCalledWith(
      'testuser',
      'heart_rate',
      new Date('2024-01-15T08:00:00Z'),
    )
  })

  test("leaves the stream index alone for another source's point, and when nothing was deleted", async () => {
    vi.mocked(db.deleteTimeSeriesPoint).mockResolvedValue(true)
    await deleteMetric('testuser', 'heart_rate', new Date('2024-01-15T08:00:00Z'), 'garmin')

    vi.mocked(db.deleteTimeSeriesPoint).mockResolvedValue(false)
    await deleteMetric('testuser', 'heart_rate', new Date('2024-01-15T08:00:00Z'), 'apple_health')

    expect(db.deleteHealthBridgeStreamSamplesAt).not.toHaveBeenCalled()
  })
})

describe('deleteMetricData', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('deletes all manual measurements and returns count', async () => {
    vi.mocked(db.deleteTimeSeriesMetric).mockResolvedValue([
      { source: 'aurboda', time: new Date('2024-01-15T08:00:00Z') },
      { source: 'manual', time: new Date('2024-01-16T08:00:00Z') },
      { source: 'aurboda', time: new Date('2024-01-17T08:00:00Z') },
    ])

    const result = await deleteMetricData('testuser', 'weight')

    expect(result.success).toBe(true)
    expect(result.metric).toBe('weight')
    expect(result.deleted_count).toBe(3)
    expect(db.deleteTimeSeriesMetric).toHaveBeenCalledWith('testuser', 'weight')
    expect(db.enqueueOutboundSyncDeletes).toHaveBeenCalledTimes(1)
    expect(db.enqueueOutboundSyncDeletes).toHaveBeenCalledWith('testuser', 'time_series', [
      { entity_id: 'weight|2024-01-15T08:00:00.000Z', hc_record_type: 'WeightRecord' },
      { entity_id: 'weight|2024-01-17T08:00:00.000Z', hc_record_type: 'WeightRecord' },
    ])
  })

  test('returns zero count when no manual data exists', async () => {
    vi.mocked(db.deleteTimeSeriesMetric).mockResolvedValue([])

    const result = await deleteMetricData('testuser', 'heart_rate')

    expect(result.success).toBe(true)
    expect(result.deleted_count).toBe(0)
    expect(db.enqueueOutboundSyncDeletes).not.toHaveBeenCalled()
  })

  test('a failing enqueue does not fail the delete', async () => {
    vi.mocked(db.deleteTimeSeriesMetric).mockResolvedValue([
      { source: 'aurboda', time: new Date('2024-01-15T08:00:00Z') },
    ])
    vi.mocked(db.enqueueOutboundSyncDeletes).mockRejectedValueOnce(new Error('db down'))

    const result = await deleteMetricData('testuser', 'weight')

    expect(result).toMatchObject({ deleted_count: 1, success: true })
  })
})

describe('enqueueMetricOutboundDelete', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('queues only the points of metrics Health Connect takes', async () => {
    await enqueueMetricOutboundDelete('testuser', [
      { metric: 'mood', time: '2026-11-20T07:00:00.000Z' },
      { metric: 'steps', time: '2026-11-20T07:00:00Z' },
    ])

    expect(db.enqueueOutboundSyncDeletes).toHaveBeenCalledWith('testuser', 'time_series', [
      { entity_id: 'steps|2026-11-20T07:00:00.000Z', hc_record_type: 'StepsRecord' },
    ])
  })

  test('queues nothing when no metric is syncable', async () => {
    await enqueueMetricOutboundDelete('testuser', [{ metric: 'mood', time: '2026-11-20T07:00:00.000Z' }])
    expect(db.enqueueOutboundSyncDeletes).not.toHaveBeenCalled()
  })

  test('never throws', async () => {
    vi.mocked(db.enqueueOutboundSyncDeletes).mockRejectedValueOnce(new Error('db down'))
    await expect(
      enqueueMetricOutboundDelete('testuser', [{ metric: 'weight', time: '2026-11-20T07:00:00.000Z' }]),
    ).resolves.toBeUndefined()
  })
})

describe('toMetricEntityId', () => {
  test('constructs composite key from parts', () => {
    const result = toMetricEntityId(new Date('2024-01-15T10:30:00.000Z'), 'heart_rate', 'oura')
    expect(result).toBe('2024-01-15T10:30:00.000Z|heart_rate|oura')
  })

  test('preserves millisecond precision', () => {
    const result = toMetricEntityId(new Date('2024-01-15T10:30:00.123Z'), 'weight', 'manual')
    expect(result).toBe('2024-01-15T10:30:00.123Z|weight|manual')
  })
})

describe('parseMetricEntityId', () => {
  test('parses valid composite key', () => {
    const result = parseMetricEntityId('2024-01-15T10:30:00.000Z|heart_rate|oura')
    expect(result).toEqual({
      metric: 'heart_rate',
      source: 'oura',
      time: new Date('2024-01-15T10:30:00.000Z'),
    })
  })

  test('returns null for invalid format (too few parts)', () => {
    expect(parseMetricEntityId('2024-01-15T10:30:00.000Z|heart_rate')).toBeNull()
  })

  test('returns null for invalid format (too many parts)', () => {
    expect(parseMetricEntityId('a|b|c|d')).toBeNull()
  })

  test('returns null for invalid time', () => {
    expect(parseMetricEntityId('not-a-date|heart_rate|oura')).toBeNull()
  })

  test('returns null for empty metric', () => {
    expect(parseMetricEntityId('2024-01-15T10:30:00.000Z||oura')).toBeNull()
  })

  test('returns null for empty source', () => {
    expect(parseMetricEntityId('2024-01-15T10:30:00.000Z|heart_rate|')).toBeNull()
  })

  test('roundtrips with toMetricEntityId', () => {
    const time = new Date('2024-01-15T10:30:00.000Z')
    const entityId = toMetricEntityId(time, 'weight', 'aurboda')
    const parsed = parseMetricEntityId(entityId)

    expect(parsed).toEqual({
      metric: 'weight',
      source: 'aurboda',
      time,
    })
  })
})

describe('mergeActivities', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('calls onMutated callback after successful merge', async () => {
    const onMutated = vi.fn()
    const deps = {
      getActivityById: vi.fn().mockImplementation((_user: string, id: string) =>
        Promise.resolve({
          activity_type: 'exercise',
          end_time: id === 'a1' ? new Date('2024-03-15T11:00:00Z') : new Date('2024-03-15T12:30:00Z'),
          id,
          source: 'aurboda',
          start_time: id === 'a1' ? new Date('2024-03-15T10:00:00Z') : new Date('2024-03-15T12:00:00Z'),
        }),
      ),
      insertMergedActivity: vi.fn().mockResolvedValue('merged-id'),
      markWorkoutHoursDirty: vi.fn().mockResolvedValue(undefined),
      materializeSuperseded: vi.fn().mockResolvedValue(undefined),
    }

    const result = await mergeActivities('testuser', { activity_ids: ['a1', 'a2'] }, deps, onMutated)

    expect(result.success).toBe(true)
    expect(onMutated).toHaveBeenCalledWith(
      'testuser',
      'exercise',
      new Date('2024-03-15T10:00:00Z'),
      new Date('2024-03-15T12:30:00Z'),
    )
  })
})

describe('a type the user does not have', () => {
  const synced = {
    activity_type: 'exercise',
    end_time: new Date('2024-03-15T11:00:00Z'),
    id: 'activity-123',
    source: 'aurboda' as const,
    start_time: new Date('2024-03-15T10:00:00Z'),
  }

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(db.activityTypeExists).mockResolvedValue(false)
  })

  afterEach(() => {
    vi.mocked(db.activityTypeExists).mockResolvedValue(true)
  })

  test('adding a variant name is refused with a hint at the built-in type', async () => {
    const result = await addActivity('testuser', { activity_type: 'beer', start_time: new Date() })
    expect(result).toEqual({
      error:
        'Unknown activity type: "beer". "beer" is the built-in type "alcohol" with kind "beer": use activity_type "alcohol" with data {"kind":"beer"}',
      success: false,
    })
    expect(db.ensureActivityType).not.toHaveBeenCalled()
    expect(db.upsertActivity).not.toHaveBeenCalled()
  })

  test('changing to a variant name is refused with the hint', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue(synced)
    const result = await updateActivity('testuser', 'activity-123', { activity_type: 'back_pain' })
    expect(result).toEqual({
      error:
        'Unknown activity type: "back_pain". "back_pain" is the built-in type "pain" with location "back": use activity_type "pain" with data {"location":"back"}',
      id: 'activity-123',
      success: false,
    })
    expect(db.updateActivity).not.toHaveBeenCalled()
  })

  test('a name that is neither a type nor a variant gets no hint', async () => {
    const result = await addActivity('testuser', {
      activity_type: 'stamp_collecting',
      start_time: new Date(),
    })
    expect(result.error).toBe('Unknown activity type: "stamp_collecting"')
  })

  test('a catalogue type is validated against the catalogue fields before it is adopted', async () => {
    const result = await addActivity('testuser', {
      activity_type: 'headache',
      data: { severity: 11 },
      start_time: new Date(),
    })
    expect(result.success).toBe(false)
    expect(result.error).toContain('Field "severity" value 11 is above the maximum 10')
    expect(db.ensureActivityType).not.toHaveBeenCalled()
  })

  test('a valid write adopts the catalogue type', async () => {
    vi.mocked(db.upsertActivity).mockResolvedValue({ changed: true, id: 'test-id' })
    const result = await addActivity('testuser', {
      activity_type: 'headache',
      data: { severity: 3 },
      start_time: new Date(),
    })
    expect(result.success).toBe(true)
    expect(db.ensureActivityType).toHaveBeenCalledWith('testuser', 'headache')
  })

  test('a refused type change does not adopt the type', async () => {
    vi.mocked(db.getActivityById).mockResolvedValue(synced)
    const result = await updateActivity('testuser', 'activity-123', {
      activity_type: 'headache',
      data: { severity: -1 },
    })
    expect(result.success).toBe(false)
    expect(result.error).toContain('Field "severity" value -1 is below the minimum 0')
    expect(db.ensureActivityType).not.toHaveBeenCalled()
    expect(db.updateActivity).not.toHaveBeenCalled()
  })
})

describe('computed metrics', () => {
  const time = new Date('2024-01-15T08:00:00Z')

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(db.getCustomMetricDefinitions).mockResolvedValue([])
  })

  test('addMetric refuses a strength score', async () => {
    const result = await addMetric('testuser', { metric: 'strength_score', time, value: 90 })

    expect(result).toMatchObject({
      error: '"strength_score" is calculated by Aurboda and cannot be written.',
      success: false,
    })
    expect(db.insertTimeSeries).not.toHaveBeenCalled()
  })

  test('bulkAddMetrics refuses a strength score item and writes the rest', async () => {
    vi.mocked(db.insertTimeSeries).mockResolvedValue(undefined)

    const result = await bulkAddMetrics('testuser', [
      { metric: 'strength_score_chest', time, value: 90 },
      { metric: 'weight', time, value: 75 },
    ])

    expect(result.inserted).toBe(1)
    expect(result.errors).toEqual([
      { error: '"strength_score_chest" is calculated by Aurboda and cannot be written.', index: 0 },
    ])
  })

  test('deleteMetric and deleteMetricData refuse a strength score', async () => {
    expect(await deleteMetric('testuser', 'strength_score', time, 'aurboda')).toEqual({
      deleted: false,
      error: '"strength_score" is calculated by Aurboda and cannot be deleted.',
      metric: 'strength_score',
      success: false,
      time: time.toISOString(),
    })
    expect(await deleteMetricData('testuser', 'strength_score_back')).toEqual({
      deleted_count: 0,
      error: '"strength_score_back" is calculated by Aurboda and cannot be deleted.',
      metric: 'strength_score_back',
      success: false,
    })
    expect(db.deleteTimeSeriesPoint).not.toHaveBeenCalled()
    expect(db.deleteTimeSeriesMetric).not.toHaveBeenCalled()
  })

  test('a fat-free mass index is refused like a strength score', async () => {
    expect(await addMetric('testuser', { metric: 'ffmi', time, value: 21 })).toMatchObject({
      error: '"ffmi" is calculated by Aurboda and cannot be written.',
      success: false,
    })
    expect(await deleteMetricData('testuser', 'ffmi_normalized')).toMatchObject({
      error: '"ffmi_normalized" is calculated by Aurboda and cannot be deleted.',
      success: false,
    })
    expect(db.insertTimeSeries).not.toHaveBeenCalled()
    expect(db.deleteTimeSeriesMetric).not.toHaveBeenCalled()
  })
})
