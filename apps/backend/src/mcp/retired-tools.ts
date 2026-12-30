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
  discover_challenges: mergedInto('list_challenges', { kind: 'open' }),
  get_archive_import: mergedInto('list_archive_imports', {}, need(['id'])),
  get_article_draft: mergedInto('list_article_drafts', {}, need(['id'])),
  get_challenge_members: mergedInto('get_challenge', { view: 'members' }, keep('id')),
  get_challenge_standings: mergedInto('get_challenge', { view: 'standings' }, keep('id', 'refresh')),
  get_check_in_form: mergedInto('list_check_in_forms', {}, need(['id'])),
  get_dropbox_folder: mergedInto('get_source_connection', { provider: 'dropbox' }),
  get_feed_post_replies: mergedInto('get_post_replies', {}, keep('id')),
  get_import_job: mergedInto('list_import_jobs', {}, need(['id'])),
  get_joined_challenge: mergedInto('get_challenge', {}, keep('participation_id')),
  get_nextcloud_connection: mergedInto('get_source_connection', { provider: 'nextcloud' }),
  get_note_link_suggestions: mergedInto('list_note_link_suggestions', {}, need(['id'])),
  get_notes: mergedInto('search_notes', {}, need(['entity_id', 'entity_type'], 'tz')),
  get_outbound_sync_history: mergedInto('get_outbound_sync', { view: 'history' }, keep('limit', 'tz')),
  get_shared_dashboard: mergedInto('list_shared_dashboards', {}, need(['id'])),
  get_shared_exercise: mergedInto('list_shared_exercises', {}, need(['id'])),
  get_strength_plan: mergedInto('list_strength_plans', {}, need(['id'])),
  get_timeline_replies: mergedInto('get_post_replies', {}, keep('id')),
  list_archive_import_items: mergedInto(
    'list_archive_imports',
    { items: true },
    keep('id', 'limit', 'outcome'),
  ),
  list_deleted_notes: mergedInto('search_notes', { deleted: true }),
  list_feed: mergedInto('list_posts', { feed: 'mine' }, keep('cursor', 'limit')),
  list_followed_tags: mergedInto('list_follows', { kind: 'tags' }),
  list_followers: mergedInto('list_follows', { kind: 'followers' }, keep('status')),
  list_following: mergedInto('list_follows', { kind: 'following' }),
  list_joined_challenges: mergedInto('list_challenges', { kind: 'joined' }),
  list_nextcloud_calendars: mergedInto('list_nextcloud', { kind: 'calendars' }),
  list_nextcloud_contacts: mergedInto('list_nextcloud', { kind: 'contacts' }),
  list_nextcloud_folders: mergedInto('list_nextcloud', { kind: 'folders' }, keep('path')),
  list_person_posts: mergedInto('list_posts', { feed: 'person' }, ({ id, ...old }) => ({
    person_id: id,
    ...keep('limit')(old),
  })),
  list_public_tag_posts: mergedInto('list_posts', { feed: 'public_tag' }, keep('cursor', 'tag')),
  list_timeline: mergedInto('list_posts', { feed: 'timeline' }, keep('cursor', 'limit', 'tag')),
  preview_challenge: mergedInto('get_challenge', {}, keep('challenge_url')),
  query_notes: mergedInto('search_notes', {}, notesWindow),
  set_dropbox_folder: mergedInto('set_import_folder', { provider: 'dropbox' }, keep('folder_path')),
  set_nextcloud_files_folder: mergedInto('set_import_folder', { provider: 'nextcloud' }, keep('folder_path')),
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
}

export const retiredTool = (name: unknown): RetiredTool | undefined =>
  typeof name === 'string' && Object.hasOwn(RETIRED_TOOLS, name) ? RETIRED_TOOLS[name] : undefined
