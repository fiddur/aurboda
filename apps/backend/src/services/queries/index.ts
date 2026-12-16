export {
  type ActivityResult,
  type ActivitySummary,
  type BucketMetricStats,
  type BucketSize,
  buildCategoryMap,
  type CategoryInfo,
  type CommentSummary,
  type DailySummaryResult,
  dedupeCommentsForIds,
  getCommentsMap,
  type HeartRateStats,
  type MealSummary,
  type MetricBucket,
  type MetricDataPoint,
  type NoteSummary,
  type PeriodMetricStats,
  type PeriodSummaryResult,
  type PlaceSummary,
  type ProductivityResult,
  type ProductivitySummary,
  type QueryMetricsBucketedResult,
  type QueryMetricsResult,
  type Scores,
  type SessionSummary,
  type SleepLocation,
  type SleepSessionSummary,
  type SleepStageSummary,
  type StressZoneSecs,
  type SyncProvider,
  type TagSummary,
} from './types.ts'

export { parseBucketSize, queryMetrics, queryMetricsBucketed } from './metrics.ts'

export {
  computeSleepStageSummary,
  computeStressZoneSecs,
  findSleepLocation,
  getDailySummary,
} from './daily-summary.ts'

export { getPeriodSummary } from './period-summary.ts'

export { queryTags } from './tags.ts'

export { activityResultId, isExerciseLike, parseDataFilter, queryActivities } from './activities.ts'

export {
  type ActivitySessionsOptions,
  queryActivitySessions,
  sessionsOptionsFromQuery,
} from './activity-sessions.ts'

export { queryActivityFieldValues } from './activity-field-values.ts'
export { type ActivityTypeSummaryDeps, getActivityTypeSummary } from './activity-type-summary.ts'
export {
  getRecentActivities,
  type RecentActivitiesDeps,
  type RecentActivitiesFilter,
  type RecentActivitiesOptions,
} from './recent-activities.ts'
export { getActivityNeighbors } from './activity-neighbors.ts'
export { queryActivityItemHistory } from './activity-item-history.ts'
export { queryMuscleGroupHistory, queryMuscleGroupOverview } from './muscle-group-history.ts'
export { queryMuscleRecovery, queryMuscleRecoveryHistory } from './muscle-recovery.ts'
export { queryStrengthScore, queryStrengthScoreHistory } from './strength-score.ts'

export {
  type ActivityFullDetailOptions,
  computeActivityDetailMetrics,
  getActivityFullDetail,
  parseActivityId,
  parseMetricsParam,
  resolveActivityWindow,
} from './activity-detail.ts'

export {
  assembleScreentimeBuckets,
  mergeByCategorySpans,
  mergeProductivitySpans,
  queryProductivity,
} from './productivity.ts'

export { queryLocations } from './locations.ts'

export {
  detectOvernightStays,
  getLocationSummary,
  queryOvernightStays,
  summarizeVisits,
} from './location-stays.ts'

export { getPlacesSummary, type PlacesSummaryDeps } from './places-summary.ts'
export { getTopApps, type TopAppsDeps } from './top-apps.ts'
export {
  getMediaSummary,
  type MediaSummaryDeps,
  type MediaSummaryOptions,
  mediaSummaryOptionsFromQuery,
} from './media-summary.ts'
export { getTopMedia, type TopMediaDeps } from './top-media.ts'
export { getUncategorizedApps, type UncategorizedAppsDeps } from './uncategorized-apps.ts'
