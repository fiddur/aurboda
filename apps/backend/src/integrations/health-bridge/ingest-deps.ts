import type { HealthBridgeCentralApi } from '../../services/central-health-bridge.ts'
import type { HealthBridgeIngestDeps } from './ingest.ts'

import {
  deleteHealthBridgeStreamSamples,
  deleteRawRecords,
  deleteTimeSeriesPoints,
  findEquivalentsInSource,
  getHealthBridgeStreamSamples,
  getRawDailyTotals,
  getRawRecordsByExternalIds,
  insertActivities,
  insertRawRecords,
  insertTimeSeriesCounted,
  insertTimeSeriesSkippingEqual,
  processDailyAggregates,
  softDeleteActivitiesByExternalIds,
  softDeleteSourceSleepsInSpan,
  upsertHealthBridgeStreamSamples,
  upsertUserSettings,
} from '../../db/index.ts'
import { writeCumulativeImport } from '../../services/archive-imports/dedupe.ts'
import { getCustomMetrics, writeWithCatalogAdoption } from '../../services/custom-metrics.ts'
import { defaultImplausibleValueDeps, reportImplausibleValues } from '../../services/implausible-values.ts'
import { loadMetricCatalog } from '../../services/metric-catalog.ts'
import { getSettings, getUserTimezone } from '../../services/settings.ts'

export const createHealthBridgeIngestDeps = ({
  centralDb,
  enqueueCalorieComputation,
  onActivitySynced,
}: {
  centralDb: Pick<HealthBridgeCentralApi, 'setHealthBridgeSleepResetEpoch'>
  enqueueCalorieComputation: HealthBridgeIngestDeps['enqueueCalorieComputation']
  onActivitySynced?: HealthBridgeIngestDeps['onActivitySynced']
}): Omit<HealthBridgeIngestDeps, 'log'> => ({
  deleteHealthBridgeStreamSamples,
  deleteRawRecords,
  deleteTimeSeriesPoints,
  enqueueCalorieComputation,
  findEquivalentsInSource,
  getCustomMetrics,
  getHealthBridgeStreamSamples,
  getRawDailyTotals,
  getRawRecordsByExternalIds,
  getSettings,
  getUserTimezone,
  insertActivities: (user, activities) => insertActivities(user, activities),
  insertRawRecords,
  insertTimeSeriesSkippingEqual,
  loadMetricCatalog,
  onActivitySynced,
  onImplausibleValues: (user, rejected) =>
    reportImplausibleValues(defaultImplausibleValueDeps)(user, 'health_bridge', undefined, rejected),
  processDailyAggregates,
  setSleepResetEpoch: (deviceId, epoch) => centralDb.setHealthBridgeSleepResetEpoch(deviceId, epoch),
  softDeleteActivitiesByExternalIds,
  softDeleteSourceSleepsInSpan,
  upsertHealthBridgeStreamSamples,
  upsertUserSettings,
  writeCatalogMetrics: (user, adopt, points, dailyTotals) =>
    writeWithCatalogAdoption(user, adopt, async (tx) => {
      await insertTimeSeriesSkippingEqual(tx, points)
      await insertTimeSeriesCounted(tx, dailyTotals)
    }),
  writeCumulativeImport,
})
