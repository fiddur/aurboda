import { iso8601DateTimeSchema } from '@aurboda/api-spec'

type ToolArguments = Record<string, unknown>

export interface RetiredTool {
  /** The tool that took over. */
  tool: string
  /** The old arguments as that tool takes them. */
  toArguments: (old: ToolArguments) => ToolArguments
}

/** The arguments the old tool had. It ignored any other, which the new tool may refuse. */
const keep =
  (...names: string[]) =>
  (old: ToolArguments): ToolArguments =>
    Object.fromEntries(Object.entries(old).filter(([name]) => names.includes(name)))

const mergedInto = (
  tool: string,
  fixed: ToolArguments,
  toArguments: RetiredTool['toArguments'] = keep(),
): RetiredTool => ({ tool, toArguments: (old) => ({ ...toArguments(old), ...fixed }) })

/**
 * As `keep`, for a tool that could not do without the `needed` ones. One left out is null, which the new tool refuses:
 * without it that one would answer the whole list.
 */
const need =
  (needed: string[], ...names: string[]) =>
  (old: ToolArguments): ToolArguments => ({
    ...Object.fromEntries(needed.map((name) => [name, old[name] ?? null])),
    ...keep(...names)(old),
  })

/** It took instants only. `search_notes` reads two dates as a search, which leaves out the comments on entities. */
const notesWindow = ({ from, to, ...others }: ToolArguments): ToolArguments => {
  const [start, end] = [from, to].map((value) => iso8601DateTimeSchema.safeParse(value).data)
  return need(['from', 'to'], 'include_context', 'needs_text', 'tz')({ ...others, from: start, to: end })
}

const syncWindow = keep('full_resync', 'start_date')

/**
 * Tools that are gone, by name. An assistant can have a tool list from before, so a call to one still answers, as a call
 * to the tool that took over. Listed for people in `docs/mcp-server.md`, "Old tool names".
 */
export const RETIRED_TOOLS: Readonly<Record<string, RetiredTool>> = {
  ack_outbound_sync: mergedInto('update_outbound_sync', { action: 'ack' }, keep('entries')),
  backfill_activity_tracks: mergedInto('run_track_task', { task: 'backfill_tracks' }),
  boost_timeline_post: mergedInto('set_post_reaction', { on: true, reaction: 'boost' }, keep('id')),
  clear_exercise_timer: mergedInto('set_exercise_timer', { timer: null }, keep('exercise')),
  clear_nutrient_recommendation: mergedInto(
    'set_nutrient_recommendation',
    { reset: true },
    keep('nutrient_name'),
  ),
  clear_shared_food_item_override: mergedInto('set_shared_food_item_override', { reset: true }, keep('id')),
  discover_challenges: mergedInto('list_challenges', { kind: 'open' }),
  follow_actor: mergedInto('follow_account', {}, keep('handle')),
  follow_tag: mergedInto('follow_account', {}, keep('tag')),
  get_activity_detail: mergedInto('get_activity', {}, keep('id', 'include_gps', 'metrics', 'tz')),
  get_activity_item_history: mergedInto('get_activity', { view: 'item_history' }, keep('field', 'id', 'tz')),
  get_activity_neighbors: mergedInto('get_activity', { view: 'neighbors' }, keep('id', 'same_field', 'tz')),
  get_activity_track: mergedInto('get_activity', { view: 'track' }, keep('id')),
  get_archive_import: mergedInto('list_archive_imports', {}, need(['id'])),
  get_article_draft: mergedInto('list_article_drafts', {}, need(['id'])),
  get_challenge_members: mergedInto('get_challenge', { view: 'members' }, keep('id')),
  get_challenge_standings: mergedInto('get_challenge', { view: 'standings' }, keep('id', 'refresh')),
  get_check_in_form: mergedInto('list_check_in_forms', {}, need(['id'])),
  get_dropbox_folder: mergedInto('get_source_connection', { provider: 'dropbox' }),
  get_feed_post_replies: mergedInto('get_post_replies', {}, keep('id')),
  get_goal_history: mergedInto('get_goals', { view: 'history' }, keep('bucket', 'id', 'lookback_days')),
  get_goal_progress: mergedInto('get_goals', {}),
  get_goal_streaks: mergedInto('get_goals', { view: 'streaks' }),
  get_impact_metrics: mergedInto(
    'list_correlation_selectors',
    { kind: 'impact_metrics' },
    keep('period_days', 'tz'),
  ),
  get_import_job: mergedInto('list_import_jobs', {}, need(['id'])),
  get_joined_challenge: mergedInto('get_challenge', {}, keep('participation_id')),
  get_latest_metric: mergedInto('list_metrics', {}, need(['metric'], 'tz')),
  get_location_summary: mergedInto(
    'get_places_summary',
    {},
    need(['location_name'], 'end', 'group_by', 'start', 'tz'),
  ),
  get_media_play: mergedInto('query_media_plays', {}, need(['id'], 'tz')),
  get_muscle_group_history: mergedInto(
    'get_muscle_groups',
    {},
    need(['muscle_group'], 'activity_type', 'end', 'field', 'start'),
  ),
  get_muscle_recovery_history: mergedInto(
    'get_muscle_recovery',
    { view: 'history' },
    keep('activity_type', 'end', 'field', 'start', 'step_hours'),
  ),
  get_nextcloud_connection: mergedInto('get_source_connection', { provider: 'nextcloud' }),
  get_note_link_suggestions: mergedInto('list_note_link_suggestions', {}, need(['id'])),
  get_notes: mergedInto('search_notes', {}, need(['entity_id', 'entity_type'], 'tz')),
  get_outbound_sync_history: mergedInto('get_outbound_sync', { view: 'history' }, keep('limit', 'tz')),
  get_shared_dashboard: mergedInto('list_shared_dashboards', {}, need(['id'])),
  get_shared_exercise: mergedInto('list_shared_exercises', {}, need(['id'])),
  get_stored_detected_locations: mergedInto('get_detected_locations', { view: 'stored' }),
  get_strength_plan: mergedInto('list_strength_plans', {}, need(['id'])),
  get_strength_score_history: mergedInto(
    'get_strength_score',
    { view: 'history' },
    keep('activity_type', 'end', 'field', 'start', 'step_days'),
  ),
  get_timeline_replies: mergedInto('get_post_replies', {}, keep('id')),
  get_unique_tags: mergedInto('list_activity_types', { names_only: true }),
  hide_challenge_comment: mergedInto(
    'set_challenge_comment_hidden',
    { hidden: true },
    keep('challenge_url', 'entry_id'),
  ),
  hide_public_tag_post: mergedInto('set_public_tag_post_hidden', { hidden: true }, keep('id')),
  like_timeline_post: mergedInto('set_post_reaction', { on: true, reaction: 'like' }, keep('id')),
  list_archive_import_items: mergedInto(
    'list_archive_imports',
    { items: true },
    keep('id', 'limit', 'outcome'),
  ),
  list_custom_metrics: mergedInto('list_metrics', { custom_only: true }),
  list_deleted_notes: mergedInto('search_notes', { deleted: true }),
  list_feed: mergedInto('list_posts', { feed: 'mine' }, keep('cursor', 'limit')),
  list_followed_tags: mergedInto('list_follows', { kind: 'tags' }),
  list_followers: mergedInto('list_follows', { kind: 'followers' }, keep('status')),
  list_following: mergedInto('list_follows', { kind: 'following' }),
  list_joined_challenges: mergedInto('list_challenges', { kind: 'joined' }),
  list_muscle_groups: mergedInto('get_muscle_groups', {}, keep('activity_type', 'field')),
  list_nextcloud_calendars: mergedInto('list_nextcloud', { kind: 'calendars' }),
  list_nextcloud_contacts: mergedInto('list_nextcloud', { kind: 'contacts' }),
  list_nextcloud_folders: mergedInto('list_nextcloud', { kind: 'folders' }, keep('path')),
  list_person_posts: mergedInto('list_posts', { feed: 'person' }, ({ id, ...old }) => ({
    person_id: id,
    ...keep('limit')(old),
  })),
  list_public_tag_posts: mergedInto('list_posts', { feed: 'public_tag' }, keep('cursor', 'tag')),
  list_running_activities: mergedInto('get_recent_activities', { window: 'running' }, keep('tz')),
  list_timeline: mergedInto('list_posts', { feed: 'timeline' }, keep('cursor', 'limit', 'tag')),
  mark_all_notifications_read: mergedInto('mark_notifications_read', { all: true }),
  mark_notification_read: mergedInto('mark_notifications_read', {}, keep('id')),
  match_routes: mergedInto('run_track_task', { task: 'match_routes' }),
  match_segment: mergedInto('run_track_task', { task: 'match_segment' }, ({ id }) => ({ segment_id: id })),
  preview_challenge: mergedInto('get_challenge', {}, keep('challenge_url')),
  query_frequent_food_items: mergedInto(
    'query_frequent_foods',
    { kind: 'food_items' },
    keep('limit', 'meal_type', 'since_days', 'tz'),
  ),
  query_frequent_meals: mergedInto(
    'query_frequent_foods',
    { kind: 'meals' },
    keep('limit', 'meal_type', 'since_days', 'tz'),
  ),
  query_metrics_bucketed: mergedInto(
    'query_metrics',
    {},
    need(['bucket'], 'end', 'exclude', 'exclude_flagged', 'metrics', 'start', 'tz'),
  ),
  query_notes: mergedInto('search_notes', {}, notesWindow),
  query_overnight_stays: mergedInto(
    'get_places_summary',
    { view: 'overnight_stays' },
    keep('arrival_before', 'departure_after', 'end', 'location_name', 'start', 'tz'),
  ),
  query_productivity: mergedInto('query_screen_time', {}, keep('end', 'start', 'tz')),
  query_productivity_bucketed: mergedInto(
    'query_screen_time',
    { view: 'buckets' },
    keep('bucket', 'end', 'start', 'tz'),
  ),
  query_tags: mergedInto('query_activities', { tags_only: true }, keep('end', 'start', 'tz')),
  query_top_apps: mergedInto('query_screen_time', { view: 'top_apps' }, keep('end', 'limit', 'start', 'tz')),
  query_top_media: mergedInto(
    'get_media_summary',
    { view: 'top' },
    keep('by', 'end', 'limit', 'source', 'start', 'tz'),
  ),
  query_uncategorized_apps: mergedInto(
    'query_screen_time',
    { view: 'uncategorized_apps' },
    keep('end', 'limit', 'start', 'titles', 'tz'),
  ),
  reprocess_garmin_pushes: mergedInto('run_source_task', { task: 'reprocess_garmin_pushes' }, keep('since')),
  requeue_outbound_sync: mergedInto('update_outbound_sync', { action: 'requeue' }, keep('id')),
  scan_suggested_segments: mergedInto('run_track_task', { task: 'scan_suggested_segments' }),
  set_dropbox_folder: mergedInto('set_import_folder', { provider: 'dropbox' }, keep('folder_path')),
  set_followed_tag_notify: mergedInto('set_follow_notify', {}, keep('notify_on_post', 'tag')),
  set_following_notify: mergedInto('set_follow_notify', {}, keep('id', 'notify_on_post')),
  set_nextcloud_files_folder: mergedInto('set_import_folder', { provider: 'nextcloud' }, keep('folder_path')),
  subscribe_withings_push: mergedInto('run_source_task', { task: 'subscribe_withings_push' }),
  sync_calendars: mergedInto('sync_source', { provider: 'calendar' }, keep('full_resync')),
  sync_dropbox: mergedInto('sync_source', { provider: 'dropbox' }),
  sync_garmin: mergedInto('sync_source', { provider: 'garmin' }, syncWindow),
  sync_gravl: mergedInto('sync_source', { provider: 'gravl' }, syncWindow),
  sync_home_assistant: mergedInto('sync_source', { provider: 'home_assistant' }, syncWindow),
  sync_lastfm: mergedInto('sync_source', { provider: 'lastfm' }, syncWindow),
  sync_nextcloud: mergedInto('sync_source', { provider: 'nextcloud' }),
  sync_oura: mergedInto('sync_source', { provider: 'oura' }, syncWindow),
  sync_rescuetime: mergedInto('sync_source', { provider: 'rescuetime' }, syncWindow),
  sync_strava: mergedInto('sync_source', { provider: 'strava' }, keep('full_resync')),
  sync_wahoo: mergedInto('sync_source', { provider: 'wahoo' }),
  sync_weather: mergedInto('sync_source', { provider: 'weather' }, syncWindow),
  sync_withings: mergedInto('sync_source', { provider: 'withings' }, syncWindow),
  unboost_timeline_post: mergedInto('set_post_reaction', { on: false, reaction: 'boost' }, keep('id')),
  unfollow_actor: mergedInto('unfollow_account', {}, keep('id')),
  unfollow_tag: mergedInto('unfollow_account', {}, keep('tag')),
  unhide_challenge_comment: mergedInto(
    'set_challenge_comment_hidden',
    { hidden: false },
    keep('challenge_url', 'entry_id'),
  ),
  unhide_public_tag_post: mergedInto('set_public_tag_post_hidden', { hidden: false }, keep('id')),
  unlike_timeline_post: mergedInto('set_post_reaction', { on: false, reaction: 'like' }, keep('id')),
}

export const retiredTool = (name: unknown): RetiredTool | undefined =>
  typeof name === 'string' && Object.hasOwn(RETIRED_TOOLS, name) ? RETIRED_TOOLS[name] : undefined
