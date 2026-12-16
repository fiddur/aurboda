import type {
  Activity as ApiActivity,
  ActivityFeatureCondition,
  ActivityRouteSummary,
  ActivitySegmentEffort,
  DeductionRule as ApiDeductionRule,
  DetectedLocation as ApiDetectedLocation,
  Meal as ApiMeal,
  MediaPlay as ApiMediaPlay,
  PlaceVisit as ApiPlaceVisit,
  ProductivityRecord as ApiProductivityRecord,
  Report as ApiReport,
  DataSchemaDefinition,
  DeductionRuleMode,
  Timer,
} from '@aurboda/api-spec'

// Frontend types with Date objects (converted from API string types)
export type ActivityType = string

export interface ActivityTypeDefinition {
  name: string
  display_name: string
  display_category: string
  color: string
  icon?: string
  aliases?: string[]
  is_builtin: boolean
  show_on_timeline: boolean
  data_schema?: DataSchemaDefinition
  /** Snake-case name of the parent activity type, if this type is a child. */
  parent_type?: string
  timers?: Timer[]
}

export interface DataFilter {
  field: string
  operator: 'eq' | 'neq' | 'exists' | 'not_exists'
  value?: string | number | boolean
}

export interface DeductionRuleCondition {
  kind:
    | 'activity'
    | 'screentime_category'
    | 'activity_data'
    | 'location'
    | 'after_date'
    | 'scrobble'
    | 'media'
    | 'activity_feature'
  activity_type?: string
  data_filters?: DataFilter[]
  category?: string[]
  field?: string
  feature?: ActivityFeatureCondition['feature']
  operator?: 'eq' | 'neq' | 'exists' | 'not_exists' | 'gte' | 'gt' | 'lte' | 'lt'
  value?: string | number | boolean
  location_name?: string
  date?: string
  artist?: string[]
  track?: string
  match_mode?: 'exact' | 'contains'
  duration_seconds?: number
  url_host?: string[]
  title?: string
  player?: string[]
  min_played_secs?: number
  min_played_ratio?: number
}

export interface OutputMediaField {
  field: string
  strip_pattern?: string
}

export interface DeductionRule {
  id: string
  name: string
  enabled: boolean
  priority: number
  conditions: DeductionRuleCondition[]
  output_activity_type: string
  output_title?: string
  merge_gap_seconds?: number
  mode?: DeductionRuleMode
  output_data?: Record<string, unknown>
  output_media_field?: OutputMediaField
  output_title_field?: string
  output_category?: NonNullable<ApiDeductionRule['output_category']>
  output_people?: string[]
  created_at?: string
}

export interface SourceRecord {
  id: string
  source: string
  start_time: string
  end_time?: string
  title?: string
  data_origin?: string
  activity_type?: string
}

export interface Activity extends Omit<ApiActivity, 'start_time' | 'end_time'> {
  start_time: Date
  end_time?: Date
  source_records?: SourceRecord[]
  merged_start_time?: Date
  merged_end_time?: Date
  /** The route the activity was matched to (activity detail only). */
  route?: ActivityRouteSummary
  /** The activity's timed passes over segments (activity detail only). */
  segment_efforts?: ActivitySegmentEffort[]
  /** Whether a stored GPS track exists for this id (activity detail only). */
  has_track?: boolean
  /**
   * Provenance of activities that were folded into this one by
   * `collapseToParentType`. Set only on the synthetic survivor; never on
   * activities returned by the API. Drives the "Merged: Running, Yoga"
   * tooltip line for hierarchy-collapsed bars.
   */
  collapsed_types?: { type: string; count: number }[]
  /**
   * Set only by the timeline on a running activity it draws up to now, whose `end_time` is then
   * that display end and not a stored one.
   */
  running?: boolean
}

export interface ProductivityRecord extends Omit<ApiProductivityRecord, 'start_time' | 'end_time'> {
  start_time: Date
  end_time: Date
}

export interface Place {
  region: string
  start_time: Date
  end_time: Date
  source?: ApiPlaceVisit['source']
}

export interface PlaceVisit extends Omit<ApiPlaceVisit, 'start_time' | 'end_time' | 'inferred_from'> {
  start_time: Date
  end_time: Date
  inferred_from?: Date
  durationMinutes: number
}

export interface StoredDetectedLocation extends Omit<ApiDetectedLocation, 'first_visit' | 'last_visit'> {
  first_visit: Date
  last_visit: Date
}

/**
 * Scrobble shape used by the music staff renderer + Data/MusicPlaylist pages.
 * `fetchScrobbles` derives these from `music_scrobble` activities — there is
 * no longer a wire schema (the old `/lastfm/scrobbles` endpoint was a
 * redundant wrapper over the activities table).
 */
export interface Scrobble {
  artist: string
  track: string
  album: string
  recorded_at: Date
}

export interface MediaPlay extends Omit<ApiMediaPlay, 'started_at' | 'ended_at'> {
  started_at: Date
  ended_at?: Date
}

export interface Meal extends Omit<ApiMeal, 'time' | 'created_at'> {
  time: Date
  created_at?: Date
  nutrients?: Record<string, number>
}

export interface Report extends Omit<ApiReport, 'date' | 'created_at'> {
  date: Date
  created_at?: Date
}

export type { AddReportBody, Confidence, ReportEntry, ReportFlag } from '@aurboda/api-spec'

// Defined locally to avoid Zod type resolution issues with api-spec's z.infer<z.ZodEnum>
export type BiologicalSex = 'male' | 'female'

// Re-export API types that don't need Date conversion
export type {
  ActivityCorrelation,
  ActivityImpactData,
  ActivityImpactMatch,
  ActivityImpactType,
  BaselineData,
  CustomMetricDefinition,
  DashboardConfig,
  ExerciseTypeName,
  Goal,
  GoalProgress,
  HrvActivitiesData,
  HrvContextMetric,
  HrvStats,
  HrvStatsWithDelta,
  HrZoneThresholds,
  ImpactBucket,
  LocationCorrelation,
  NamedLocation,
  PeriodMetricStats,
  ProductivityCorrelation,
  TrendDisplayPeriod,
  TrendResult,
  TrendSourceType,
  UpdateSettingsInput,
  UserSettingsResponse,
  WindowEffect,
} from '@aurboda/api-spec'
