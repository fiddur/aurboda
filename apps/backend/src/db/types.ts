/** Imported by both domain modules and row-mappers to avoid circular dependencies. */
import type {
  ActivityType,
  BiologicalSex,
  BrowserSegment,
  Confidence,
  DashboardConfig,
  DataSource,
  EnergySource,
  EntityType,
  GarminDataType,
  GeocodeStatus,
  GoalStreakReminders,
  JournalContextItem,
  MetricType,
  NotificationAction,
  OnboardingStepId,
  ReportFlag,
  ReportImportMapping,
  SearchIndexing,
  StaleAlertSourceId,
  SyncStatus,
  TimelineDailyMetric,
  Timer,
  TimerSound,
  TrainingLoadSettings,
} from '@aurboda/api-spec'

/**
 * A remote actor's cached presentation snapshot (handle / display name /
 * avatar). Several feed tables keep one, and an inbound `Update{Person}`
 * refreshes them together (#1057).
 *
 * Declared here rather than imported from the ActivityPub service that produces
 * it (`ActorPresentation`, the same three fields): the db layer never imports
 * from services.
 */
export interface CachedActorPresentation {
  handle: string | null
  display_name: string | null
  avatar_url: string | null
}

export interface RawRecord {
  id?: string
  source: DataSource
  record_type: string
  external_id?: string
  recorded_at: Date
  data: Record<string, unknown>
}

export interface TimeSeriesPoint {
  time: Date
  metric: string
  value: number
  unit?: string
  source: DataSource
}

export interface MetricStats {
  metric: string
  count: number
  min: number
  max: number
  avg: number
  stddev: number
  unit: string
}

export interface DailyMetricAggregate {
  date: string
  metric: string
  avg: number
  sum: number
}

export interface BucketedMetricData {
  bucket_start: Date
  metric: MetricType
  avg: number
  min: number
  max: number
  count: number
  sum: number
  first_time: Date
  last_time: Date
}

export interface Activity {
  id?: string
  source: DataSource
  external_id?: string
  activity_type: ActivityType
  start_time: Date
  end_time?: Date
  title?: string
  data?: Record<string, unknown>
  deleted_at?: Date
  /** If set, this activity is a cross-source duplicate of the referenced activity. */
  superseded_by?: string
  /**
   * The synced activity ids this aurboda row is an override of. A
   * non-empty array marks this row as an override; the listed ids are
   * hidden by it in merged views and survive integration re-syncs.
   * Cascades on any target's delete: each target's removal unlinks it
   * from the override (the override row stays and its `override_target_ids`
   * shrinks); deleting the override removes all links.
   *
   * Multi-target overrides (#735) — one aurboda row may claim a
   * cross-source merge group as a whole rather than just one source row.
   * Only aurboda rows may carry an override.
   */
  override_target_ids?: string[]
}

/**
 * How to find an activity row written before external ids existed, so it can
 * be claimed for a `(source, external_id)` identity instead of duplicated
 * (#1080). Every matcher implies `external_id IS NULL AND deleted_at IS NULL`.
 */
export type LegacyMatch =
  /** A `garmin` row keyed only by `data.garmin_activity_id`. */
  | { kind: 'garmin_activity_id'; garmin_activity_id: number }
  /** A `health_connect` row whose HC metadata names this origin + client record. */
  | { kind: 'hc_client_record'; data_origin: string; client_record_id: string }
  /** A row of the given source at exactly this type + start (HC re-sending an older record). */
  | { kind: 'source_type_start'; source: string; activity_type: string; start_time: Date }

export interface MergedActivity extends Activity {
  source_ids?: string[] // only set when 2+ activities were merged
}

export interface ActivityUpdate {
  activity_type?: ActivityType
  start_time?: Date
  end_time?: Date | null
  title?: string
  data?: Record<string, unknown>
}

export interface Location {
  id?: string
  source?: DataSource
  time: Date
  lat: number
  lon: number
  accuracy?: number
  altitude?: number
  velocity?: number
  regions?: string[]
}

export interface Place {
  id?: string
  source?: DataSource
  external_id?: string
  name: string
  lat: number
  lon: number
  radius: number
}

export interface NamedLocation {
  id: string
  name: string
  lat: number
  lon: number
  radius: number
  auto_create_activity: boolean
  created_at: Date
  updated_at: Date
}

export interface NamedLocationInput {
  name: string
  lat: number
  lon: number
  radius?: number
  auto_create_activity?: boolean
}

export type { GeocodeStatus }

export interface DetectedLocation {
  id: string
  lat: number
  lon: number
  radius: number
  total_minutes: number
  visit_count: number
  first_visit: Date
  last_visit: Date
  address: string | null
  geocode_status: GeocodeStatus
  created_at: Date
  updated_at: Date
}

export interface DetectedLocationInput {
  lat: number
  lon: number
  radius?: number
  total_minutes: number
  visit_count: number
  first_visit: Date
  last_visit: Date
}

export interface DetectedLocationUpdate {
  lat?: number
  lon?: number
  radius?: number
  total_minutes?: number
  visit_count?: number
  first_visit?: Date
  last_visit?: Date
  address?: string | null
  geocode_status?: GeocodeStatus
}

export interface ProductivityRecord {
  browser_segments?: BrowserSegment[]
  id?: string
  source?: DataSource
  start_time: Date
  end_time: Date
  activity: string
  title?: string
  category?: string
  productivity?: number
  duration_sec: number
  is_mobile?: boolean
  device_name?: string
  resolved_category?: string[]
  deleted_at?: Date
}

export interface ScreentimeCategory {
  id: string
  name: string[]
  rule_type: 'regex' | 'none'
  rule_regex?: string
  ignore_case: boolean
  color?: string
  score?: number
  exclude_from_screentime?: boolean
  sort_order: number
  /** Slug pointing at the linked `activity_type_definitions` row. Set on first sync; never auto-changed. */
  activity_type_name?: string
  /** True when this category created the linked activity_type; false when it converged onto a pre-existing one. */
  category_owns_type?: boolean
  created_at: Date
  updated_at: Date
}

export interface ScreentimeCategoryInput {
  name: string[]
  rule_type: 'regex' | 'none'
  rule_regex?: string
  ignore_case?: boolean
  color?: string
  score?: number
  exclude_from_screentime?: boolean
  sort_order?: number
}

export type { EntityType }

export interface Note {
  id: string
  entity_type: EntityType
  /**
   * The entity this note hangs off. Null for a `time` or `day` note, which is
   * anchored to a moment or a date rather than an entity. For a reply
   * (`entity_type = 'note'`) it is the id of the root comment.
   */
  entity_id: string | null
  content: string
  /** Data source that created this note (e.g. 'oura'). Null for user-created notes. */
  source?: DataSource
  /** Inherited from the parent entity's start_time. Null for metric notes (composite key) and `day` notes. */
  start_time?: Date
  /** Inherited from the parent entity's end_time, if any. */
  end_time?: Date
  /** YYYY-MM-DD: the calendar date of a `day` note, and of the replies under one. */
  date?: string
  title?: string
  /** The tags set explicitly. */
  tags?: string[]
  /** The #hashtags in the content, recomputed at every content write. */
  hashtags?: string[]
  deleted_at?: Date
  created_at: Date
  updated_at: Date
}

export interface NoteRevision {
  id: string
  note_id: string
  content: string
  title?: string
  saved_at: Date
}

export interface LabResult {
  id?: string
  test_date: Date
  test_name: string
  test_category?: string
  value: number
  unit: string
  reference_low?: number
  reference_high?: number
  flag?: 'normal' | 'high' | 'low' | 'critical'
  lab_name?: string
  notes?: string
}

export type ReportConfidence = Confidence
export type { ReportFlag }

export interface ReportEntry {
  id: string
  report_id: string
  metric: string
  value: number
  unit: string
  method?: string
  confidence?: ReportConfidence
  reference_low?: number
  reference_high?: number
  flag?: ReportFlag
  /** The value and unit in time_series, present only when they differ from the printed `value`/`unit`. */
  stored_value?: number
  stored_unit?: string
}

export interface Report {
  id: string
  report_type: string
  report_date: Date
  location?: string
  notes?: string
  created_at: Date
  entries: ReportEntry[]
}

export type NutrientValue = number | { value: number; unit: string }
export type Micros = Record<string, NutrientValue>

export interface MealFoodItem {
  food_item_id?: string
  /** Soft pointer to the portion the user picked when logging, if any. */
  food_item_portion_id?: string
  /** Count of `food_item_portion_id` portions logged. */
  portion_count?: number
  name: string
  /** Icon for display — resolved live from the canonical food item; not snapshotted. */
  icon?: string
  quantity?: number
  unit?: string
  calories?: number
  protein?: number
  carbs?: number
  fat?: number
  fiber?: number
  micros?: Micros
  /** Sensitivity flag names — resolved live from food_item_sensitivities; not snapshotted. */
  sensitivities?: string[]
  /** Nutrients whose value is a minimum, snapshotted with the values. */
  minimum_fields?: string[]
}

export interface Meal {
  id: string
  source: string
  meal_type?: string
  name?: string
  time: Date
  calories?: number
  protein?: number
  carbs?: number
  fat?: number
  fiber?: number
  food_items?: MealFoodItem[]
  micros?: Micros
  notes?: string
  sensitivities?: string[]
  created_at: Date
}

export interface FoodItemEntity {
  id: string
  name: string
  name_lower: string
  source: string
  source_id?: string
  is_composite?: boolean
  /** Soft pointer to a richer canonical food item (per-user OR central) used to inherit empty micronutrient fields. */
  reference_food_item_id?: string
  default_quantity?: number
  default_unit?: string
  /** Soft pointer to the preselected portion (food_item_portions.id) when logging. */
  default_portion_id?: string
  /** Default quantity to prefill when logging, in the unit named by default_portion_id (or base). */
  default_log_quantity?: number
  // ~65 nutrient fields are optional numbers, accessed dynamically via
  // NUTRIENT_FIELD_NAMES from api-spec. The index signature has to cover
  // every named field above too, hence the broad union — it loosens type
  // safety on nutrient destructuring as a trade-off for not boilerplating
  // 65 explicit columns. A dedicated cleanup PR could replace this with
  // `extends Partial<NutrientFields>` and drop the index signature.
  [nutrient: string]: string | number | boolean | Date | undefined
  created_at: Date
  updated_at: Date
}

export interface MealFoodItemLink {
  id: string
  meal_id: string
  food_item_id: string
  /**
   * The name as of writing the row. Fallback for rows whose food item
   * resolves nowhere — live resolution wins when the canonical row is
   * still around.
   */
  legacy_food_item_name?: string
  /** Last-known icon from the snapshot column. See `legacy_food_item_name`. */
  legacy_food_item_icon?: string
  quantity?: number
  unit?: string
  /** Soft pointer to the portion the user picked when logging, if any. */
  food_item_portion_id?: string
  /** Count of `food_item_portion_id` portions logged (e.g. 3 for "3 ruta"). */
  portion_count?: number
  sort_order: number
  minimum_fields?: string[]
  // Nutrient snapshot — same fields as FoodItemEntity
  [nutrient: string]: string | number | boolean | Date | string[] | undefined
}

export interface OAuthToken {
  provider: string
  access_token: string
  refresh_token?: string
  expires_at?: Date
  scopes?: string[]
  refused_at?: Date
  /** Read only; for a refused key, when Garmin last refused it. */
  updated_at?: Date
}

export type { SyncStatus }

export interface SyncState {
  id?: string
  provider: string
  data_type: string
  last_sync_time?: Date
  sync_start_date?: Date
  status: SyncStatus
  error_message?: string
  retry_after?: Date
  updated_at?: Date
  /** The rules version a one-off history import of this data type finished at; unset until one has. */
  history_version?: number
  /** Where an unfinished, resumable history import stopped. */
  history_cursor?: Date
  /** First auth refusal of the current failure streak; cleared by a successful (`idle`) write. */
  auth_failed_at?: Date
}

export interface DailyAggregate {
  date: string // "2024-01-15"
  metric: string // "steps", "distance", etc.
  value: number
  data_origins: string[] // Contributing app package names
}

export interface CalendarConfig {
  name: string
  url: string
  username?: string
  password?: string // HTTP Basic Auth password (write-only)
}

export interface UserSettings {
  app_tabs?: string[] // Places on the Android app's bottom bar, in order (unset = DEFAULT_APP_TABS)
  birth_date?: string // YYYY-MM-DD
  calendars?: CalendarConfig[] // Calendar ICS URL configurations
  dashboard?: DashboardConfig
  device_timezone?: string // IANA timezone from the Android device (e.g. "Europe/Stockholm")
  display_name?: string // Name shown on the profile, posts and federated actor
  energy_source?: EnergySource // Where calories are read from (unset = Aurboda's own calculation)
  feed_default_tags?: string[] // Hashtags every feed post gets automatically (lowercase, no `#`)
  feed_type_tag?: boolean // Whether a share also gets its activity type / exercise / `challenge` as a hashtag
  ffmi_ignored_sources?: string[] // Sources whose body fat and lean body mass the fat-free mass index leaves out
  garmin_hr_zones?: { 1: number; 2: number; 3: number; 4: number; 5: number } // Written by the Garmin sync only
  goal_streak_reminders?: GoalStreakReminders // Local times of the goal streak morning plan and last call (null = off)
  hidden_pages?: string[] // Menu paths left out of the menus
  hr_zone_source?: 'garmin' // Follow garmin_hr_zones while they are stored; unset = custom > age-based > default
  hr_zone_start?: { 1: number; 2: number; 3: number; 4: number; 5: number }
  journal_context?: JournalContextItem[] // The journal context line's items, in order
  journal_strip_metadata?: boolean // Remove the metadata of pictures added to the Journal
  lastfm_username?: string // Last.fm username for scrobble sync
  maf_hr?: number // Low-HR (MAF) ceiling in bpm; falls back to the zone-2 upper bound
  manually_approve_followers?: boolean // Hold incoming follows for manual approval (locked account)
  onboarding_dismissed_at?: string // ISO 8601; the dashboard "Get started" guide stays hidden while set
  onboarding_manual_done?: OnboardingStepId[] // Get-started steps marked done by hand
  pinned_pages?: string[] // Menu paths pinned to the top of the menus, in order
  rescue_time_key?: string // RescueTime API key (personal token)
  report_import_mapping?: ReportImportMapping // Column mapping of the last lab report spreadsheet import
  run_category_rules_seeded?: boolean // Internal: the default run-category deduction rules were created once
  search_indexing?: Partial<SearchIndexing> // Which kinds of public pages search engines may index (a missing switch is off)
  sex?: BiologicalSex // Biological sex for calorie calculation
  sleep_need_minutes?: number // Sleep need per night in minutes; sleep debt is judged against it (default 480)
  strength_plan_reminder_time?: string // Local HH:MM of the planned strength workout reminder (unset = 07:00)
  strength_hold_timer?: Timer // Hold timer of an exercise without its own (unset = defaultStrengthHoldTimer)
  strength_rest_seconds?: number // Rest after a logged set in a live strength session, seconds (unset = 120)
  strength_rest_sound?: TimerSound // Sound when the rest of a live strength session ends (unset = none)
  strength_weight_step?: number // Weight step of the strength set form, in the weight unit (unset = 2.5 kg or 5 lb)
  strength_weight_unit?: 'kg' | 'lb' // Unit the strength pages show and take; stored weights stay kg (unset = kg)
  timeline_daily_metrics?: TimelineDailyMetric[] // Daily metric tracks the Timeline draws at week and month spans
  timeline_show_replies?: boolean // Show followed actors' replies to posts outside your timeline as own cards
  item_icons?: Record<string, string> // Unified icon mappings for all timeline items (tags, activities, exercise types)
  tag_icons?: Record<string, string> // Deprecated: tag-only icons (migrated to item_icons)
  food_sensitivity_map?: Record<string, string[]> // Food item name -> sensitivity areas
  meal_slots?: Array<{ name: string; default_hour: number }> // Meal slots for quick-logging
  sensitivity_areas?: string[] // Sensitivity areas to track in meals
  tag_mappings?: Record<string, string> // Tag name mappings from UUIDs to display names
  training_load?: TrainingLoadSettings // Training load (Banister model) parameters
  tz_follows_device?: boolean // false once a zone is chosen by hand: the Android sync then leaves device_timezone alone (unset = true)
  garmin_disabled_data_types?: GarminDataType[] // Garmin data types to skip during sync
  gravl_api_token?: string // Gravl personal access token (used when no OAuth grant exists)
  home_assistant_url?: string // Home Assistant base URL (origin + path, no trailing slash)
  home_assistant_token?: string // Home Assistant long-lived access token (write-only)
  home_assistant_entity_id?: string // device_tracker.* or person.* entity to pull locations from
  weather_enabled?: boolean // Fetch hourly weather for rounded locations from Open-Meteo (opt-in)
  sync_intervals?: SyncIntervals // Per-provider background poll intervals in minutes, `default` as fallback
  sync_stale_days?: Partial<Record<StaleAlertSourceId, number>> // Days without data before sync_stale, per source (unset = default)
}

/**
 * Background sync poll intervals in minutes, keyed by provider
 * (`gravl`, `garmin`, `oura`, `rescuetime`, `lastfm`, `calendar`, `home_assistant`, `weather`) with
 * `default` as the fallback for providers without an explicit entry.
 */
export type SyncIntervals = Partial<Record<string, number>>

export interface NotificationRecord {
  id: string
  type: string
  title: string
  body: string | null
  link: string | null
  data: Record<string, unknown> | null
  actions: NotificationAction[]
  dedupe_key: string | null
  in_app: boolean
  push: boolean
  read_at: Date | null
  created_at: Date
}

/** A listing row plus its keyset position: `created_at` as Postgres text, at µs precision. */
export interface NotificationPageRow extends NotificationRecord {
  cursor_ts: string
}

export interface NotificationPreferenceRecord {
  type: string
  in_app: boolean
  push: boolean
  updated_at: Date
}

export interface GoalRangeStateRecord {
  goal_id: string
  max: number
  over: boolean
}
