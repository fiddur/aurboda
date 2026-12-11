import type { HealthBridgeCentralApi } from '../../services/central-health-bridge.ts'
import type { HealthBridgeIngestDeps } from './ingest.ts'

import {
  deleteRawRecords,
  deleteTimeSeriesPoint,
  findEquivalentActivity,
  findOverlappingSourceSleep,
  getRawDailyTotals,
  getRawRecordsByExternalIds,
  insertActivities,
  insertRawRecords,
  insertTimeSeriesSkippingEqual,
  processDailyAggregate,
  softDeleteActivityByExternalId,
  softDeleteSourceSleepsInSpan,
  upsertUserSettings,
} from '../../db/index.ts'
import { writeCumulativeImport } from '../../services/archive-imports/dedupe.ts'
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
  deleteRawRecords,
  deleteTimeSeriesPoint,
  enqueueCalorieComputation,
  findEquivalentActivity,
  findOverlappingSourceSleep,
  getRawDailyTotals,
  getRawRecordsByExternalIds,
  getSettings,
  getUserTimezone,
  insertActivities: (user, activities) => insertActivities(user, activities),
  insertRawRecords,
  insertTimeSeriesSkippingEqual,
  onActivitySynced,
  processDailyAggregate,
  setSleepResetEpoch: (deviceId, epoch) => centralDb.setHealthBridgeSleepResetEpoch(deviceId, epoch),
  softDeleteActivityByExternalId,
  softDeleteSourceSleepsInSpan,
  upsertUserSettings,
  writeCumulativeImport,
})
