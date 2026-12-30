import { Ajv } from 'ajv'
import express from 'express'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import request from 'supertest'
import { beforeAll, describe, expect, test } from 'vitest'

import { createAuth } from '../auth.ts'
import { createMcpRouter } from '../mcp.ts'
import { everyMcpDep } from '../test/mcp-test-deps.ts'
import { RETIRED_TOOLS, retiredTool } from './retired-tools.ts'

type Arguments = Record<string, unknown>

interface Tool {
  description: string
  input_schema: { properties: Record<string, unknown> }
  name: string
}

const RETIRED_NAMES = Object.keys(RETIRED_TOOLS)

const auth = createAuth('very very secretvery very secret')

const rpc = async (method: string, params: object = {}): Promise<{ result: never }> => {
  const app = express()
  app.use('/mcp', createMcpRouter(auth, everyMcpDep))
  const response = await request(app)
    .post('/mcp')
    .set('Accept', 'application/json, text/event-stream')
    .set('Authorization', `Bearer ${auth.createToken('alice')}`)
    .send({ id: 1, jsonrpc: '2.0', method, params })
  return JSON.parse(/^data: (.*)$/m.exec(response.text)?.[1] ?? '')
}

const describeTools = async (names: string[]): Promise<Tool[]> => {
  const { result } = await rpc('tools/call', { arguments: { names }, name: 'describe_tools' })
  return JSON.parse((result as { content: { text: string }[] }).content[0]!.text).tools
}

// The ids of the api-spec schemas are in it, and Ajv takes an `id` for the draft-04 spelling of `$id`.
const ajv = new Ajv({ strict: false, validateFormats: false }).removeKeyword('id')

// Some old names are now the value of a `task`. Written as `task: "x"` or `task x`, or in the tool that takes it, that is
// what the name means.
const AS_TASK = /\btask:? \\?"?[a-z_]+/g
const isTaskOf = (tool: string, name: string): boolean =>
  RETIRED_TOOLS[name]!.tool === tool && RETIRED_TOOLS[name]!.toArguments({}).task === name

const wholeWord = new RegExp(`\\b(?:${RETIRED_NAMES.join('|')})\\b`, 'g')
const namesIn = (text: string): string[] => [...new Set(text.match(wholeWord))]

const DOCS = join(import.meta.dirname, '../../../../docs')
const SECTION = /^### Old tool names\n[\s\S]*?(?=^#{1,3} )/m

const docs = readdirSync(DOCS, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && entry.name.endsWith('.md'))
  .map((entry) => join(entry.parentPath, entry.name))
  .map((path) => ({ page: path.slice(DOCS.length + 1), text: readFileSync(path, 'utf-8') }))

const tools = new Map<string, Tool>()

beforeAll(async () => {
  const { result } = await rpc('tools/list')
  const names = (result as { tools: { name: string }[] }).tools.map(({ name }) => name)
  const batches = Array.from({ length: Math.ceil(names.length / 20) }, (_, at) =>
    names.slice(at * 20, at * 20 + 20),
  )
  for (const batch of batches) {
    for (const tool of await describeTools(batch)) tools.set(tool.name, tool)
  }
})

const WINDOW = { full_resync: true, start_date: '2026-01-01' }

const ID = '1b4e28ba-2fa1-41d2-883f-0016d3cca427'
const CHALLENGE = 'https://aurboda.test/u/bob/abc'
const RANGE = { end: '2024-01-16T00:00:00Z', start: '2024-01-15T00:00:00Z' }
const STRENGTH = { activity_type: 'strength_training', field: 'sets.exercise' }
const NOTES_WINDOW = { from: '2024-01-15T00:00:00Z', to: '2024-01-16T00:00:00Z' }

/** Per old name: a call as it was made, with an argument the old tool ignored, and what it is now. */
const EXAMPLES: Record<string, [old: Arguments, now: Arguments]> = {
  ack_outbound_sync: [
    { entries: [{ hc_record_id: 'hc', id: ID }], id: ID },
    { action: 'ack', entries: [{ hc_record_id: 'hc', id: ID }] },
  ],
  backfill_activity_tracks: [{ segment_id: ID }, { task: 'backfill_tracks' }],
  boost_timeline_post: [
    { id: ID, reaction: 'like' },
    { id: ID, on: true, reaction: 'boost' },
  ],
  clear_exercise_timer: [
    { exercise: 'Plank', timer: {} },
    { exercise: 'Plank', timer: null },
  ],
  clear_nutrient_recommendation: [
    { nutrient_name: 'protein', recommended_low: 5 },
    { nutrient_name: 'protein', reset: true },
  ],
  clear_shared_food_item_override: [
    { icon: null, id: ID },
    { id: ID, reset: true },
  ],
  discover_challenges: [{ kind: 'x' }, { kind: 'open' }],
  follow_actor: [{ handle: '@bob@social.test', tag: '#running' }, { handle: '@bob@social.test' }],
  follow_tag: [{ handle: '@bob@social.test', tag: '#running' }, { tag: '#running' }],
  get_activity_detail: [
    { id: 'merged:x', include_gps: false, metrics: 'all', tz: 'UTC', view: 'track' },
    { id: 'merged:x', include_gps: false, metrics: 'all', tz: 'UTC' },
  ],
  get_activity_item_history: [
    { field: 'sets.exercise', id: ID, metrics: 'all', tz: 'UTC' },
    { field: 'sets.exercise', id: ID, tz: 'UTC', view: 'item_history' },
  ],
  get_activity_neighbors: [
    { field: 'x', id: ID, same_field: 'session_name', tz: 'UTC' },
    { id: ID, same_field: 'session_name', tz: 'UTC', view: 'neighbors' },
  ],
  get_activity_track: [
    { id: ID, tz: 'UTC' },
    { id: ID, view: 'track' },
  ],
  get_archive_import: [{ id: ID, outcome: 'failed' }, { id: ID }],
  get_article_draft: [{ id: ID, x: 1 }, { id: ID }],
  get_challenge_members: [
    { id: ID, refresh: true },
    { id: ID, view: 'members' },
  ],
  get_challenge_standings: [
    { challenge_url: CHALLENGE, id: ID, refresh: 'true' },
    { id: ID, refresh: 'true', view: 'standings' },
  ],
  get_check_in_form: [{ deleted: true, id: 'form' }, { id: 'form' }],
  get_dropbox_folder: [{ path: '/' }, { provider: 'dropbox' }],
  get_feed_post_replies: [{ id: ID, limit: 5 }, { id: ID }],
  get_goal_history: [
    { bucket: 'month', id: ID, lookback_days: 365, tz: 'UTC' },
    { bucket: 'month', id: ID, lookback_days: 365, view: 'history' },
  ],
  get_goal_progress: [{ id: ID }, {}],
  get_goal_streaks: [{ id: ID }, { view: 'streaks' }],
  get_impact_metrics: [
    { kind: 'x', period_days: 90, tz: 'UTC' },
    { kind: 'impact_metrics', period_days: 90, tz: 'UTC' },
  ],
  get_import_job: [{ id: ID, limit: 5 }, { id: ID }],
  get_joined_challenge: [{ id: ID, participation_id: ID }, { participation_id: ID }],
  get_latest_metric: [
    { custom_only: true, metric: 'ferritin', tz: 'UTC' },
    { metric: 'ferritin', tz: 'UTC' },
  ],
  get_location_summary: [
    { ...RANGE, group_by: 'month', home_location: 'Home', location_name: 'Cabin', tz: 'UTC' },
    { ...RANGE, group_by: 'month', location_name: 'Cabin', tz: 'UTC' },
  ],
  get_media_play: [
    { ...RANGE, id: 'play', tz: 'UTC' },
    { id: 'play', tz: 'UTC' },
  ],
  get_muscle_group_history: [
    { ...STRENGTH, ...RANGE, muscle_group: 'chest', tz: 'UTC' },
    { ...STRENGTH, ...RANGE, muscle_group: 'chest' },
  ],
  get_muscle_recovery_history: [
    { ...STRENGTH, ...RANGE, at: RANGE.end, step_hours: 12 },
    { ...STRENGTH, ...RANGE, step_hours: 12, view: 'history' },
  ],
  get_nextcloud_connection: [{ provider: 'other' }, { provider: 'nextcloud' }],
  get_note_link_suggestions: [{ id: ID, limit: 5, tz: 'UTC' }, { id: ID }],
  get_notes: [
    { entity_id: '2024-01-15T10:30:00.000Z|heart_rate|oura', entity_type: 'metric', q: 'x', tz: 'UTC' },
    { entity_id: '2024-01-15T10:30:00.000Z|heart_rate|oura', entity_type: 'metric', tz: 'UTC' },
  ],
  get_outbound_sync_history: [
    { limit: 5, tz: 'UTC', view: 'pending' },
    { limit: 5, tz: 'UTC', view: 'history' },
  ],
  get_shared_dashboard: [{ id: ID, x: 1 }, { id: ID }],
  get_shared_exercise: [{ id: ID, x: 1 }, { id: ID }],
  get_stored_detected_locations: [{ ...RANGE, tz: 'UTC' }, { view: 'stored' }],
  get_strength_plan: [{ id: 'plan', status: 'all' }, { id: 'plan' }],
  get_strength_score_history: [
    { ...STRENGTH, ...RANGE, at: RANGE.end, step_days: 14 },
    { ...STRENGTH, ...RANGE, step_days: 14, view: 'history' },
  ],
  get_timeline_replies: [{ id: ID, limit: 5 }, { id: ID }],
  get_unique_tags: [{ tz: 'UTC' }, { names_only: true }],
  hide_challenge_comment: [
    { challenge_url: CHALLENGE, entry_id: ID, hidden: false },
    { challenge_url: CHALLENGE, entry_id: ID, hidden: true },
  ],
  hide_public_tag_post: [
    { hidden: false, id: ID },
    { hidden: true, id: ID },
  ],
  like_timeline_post: [
    { id: ID, on: false },
    { id: ID, on: true, reaction: 'like' },
  ],
  list_archive_import_items: [
    { id: ID, limit: 500, outcome: 'failed', source: 'strava' },
    { id: ID, items: true, limit: 500, outcome: 'failed' },
  ],
  list_custom_metrics: [{ metric: 'ferritin' }, { custom_only: true }],
  list_deleted_notes: [{ q: 'x', tz: 'UTC' }, { deleted: true }],
  list_feed: [
    { cursor: 'c', limit: 50, tag: 'run' },
    { cursor: 'c', feed: 'mine', limit: 50 },
  ],
  list_followed_tags: [{ status: 'pending' }, { kind: 'tags' }],
  list_followers: [
    { kind: 'x', status: 'pending' },
    { kind: 'followers', status: 'pending' },
  ],
  list_following: [{ status: 'pending' }, { kind: 'following' }],
  list_joined_challenges: [{ kind: 'x' }, { kind: 'joined' }],
  list_muscle_groups: [{ ...STRENGTH, ...RANGE, muscle_group: 'chest' }, STRENGTH],
  list_nextcloud_calendars: [{ path: '/Sport' }, { kind: 'calendars' }],
  list_nextcloud_contacts: [{ path: '/Sport' }, { kind: 'contacts' }],
  list_nextcloud_folders: [
    { path: '/Sport', q: 'x' },
    { kind: 'folders', path: '/Sport' },
  ],
  list_person_posts: [
    { cursor: 'c', id: 'person', limit: 50 },
    { feed: 'person', limit: 50, person_id: 'person' },
  ],
  list_public_tag_posts: [
    { cursor: 'c', limit: 5, tag: '#Running' },
    { cursor: 'c', feed: 'public_tag', tag: '#Running' },
  ],
  list_running_activities: [
    { limit: 5, tz: 'UTC' },
    { tz: 'UTC', window: 'running' },
  ],
  list_timeline: [
    { cursor: 'c', id: ID, limit: 50, tag: '#Running' },
    { cursor: 'c', feed: 'timeline', limit: 50, tag: '#Running' },
  ],
  mark_all_notifications_read: [{ id: ID }, { all: true }],
  mark_notification_read: [{ all: true, id: ID }, { id: ID }],
  match_routes: [{ id: ID }, { task: 'match_routes' }],
  match_segment: [
    { id: ID, tz: 'UTC' },
    { segment_id: ID, task: 'match_segment' },
  ],
  preview_challenge: [{ challenge_url: CHALLENGE, id: ID }, { challenge_url: CHALLENGE }],
  query_frequent_food_items: [
    { kind: 'x', limit: 50, meal_type: 'breakfast', since_days: 30, tz: 'UTC' },
    { kind: 'food_items', limit: 50, meal_type: 'breakfast', since_days: 30, tz: 'UTC' },
  ],
  query_frequent_meals: [
    { kind: 'x', limit: 20, meal_type: 'breakfast', since_days: 30, tz: 'UTC' },
    { kind: 'meals', limit: 20, meal_type: 'breakfast', since_days: 30, tz: 'UTC' },
  ],
  query_metrics_bucketed: [
    { ...RANGE, bucket: '1h', exclude: ['steps'], exclude_flagged: 'true', metric: 'x', tz: 'UTC' },
    { ...RANGE, bucket: '1h', exclude: ['steps'], exclude_flagged: 'true', tz: 'UTC' },
  ],
  query_notes: [
    { ...NOTES_WINDOW, include_context: true, limit: 5, needs_text: 'false', tz: 'UTC' },
    { ...NOTES_WINDOW, include_context: true, needs_text: 'false', tz: 'UTC' },
  ],
  query_overnight_stays: [
    {
      ...RANGE,
      arrival_before: '09:00',
      departure_after: '18:00',
      group_by: 'month',
      location_name: 'Cabin',
      tz: 'UTC',
    },
    {
      ...RANGE,
      arrival_before: '09:00',
      departure_after: '18:00',
      location_name: 'Cabin',
      tz: 'UTC',
      view: 'overnight_stays',
    },
  ],
  query_productivity: [
    { ...RANGE, limit: 5, tz: 'UTC' },
    { ...RANGE, tz: 'UTC' },
  ],
  query_productivity_bucketed: [
    { ...RANGE, bucket: '1d', limit: 5, tz: 'UTC' },
    { ...RANGE, bucket: '1d', tz: 'UTC', view: 'buckets' },
  ],
  query_tags: [
    { ...RANGE, types: ['running'], tz: 'UTC' },
    { ...RANGE, tags_only: true, tz: 'UTC' },
  ],
  query_top_apps: [
    { ...RANGE, limit: 50, titles: 3, tz: 'UTC' },
    { ...RANGE, limit: 50, tz: 'UTC', view: 'top_apps' },
  ],
  query_top_media: [
    { ...RANGE, by: 'album', kinds: 'music', limit: 50, source: 'lastfm', tz: 'UTC' },
    { ...RANGE, by: 'album', limit: 50, source: 'lastfm', tz: 'UTC', view: 'top' },
  ],
  query_uncategorized_apps: [
    { ...RANGE, bucket: '1d', limit: 500, titles: 0, tz: 'UTC' },
    { ...RANGE, limit: 500, titles: 0, tz: 'UTC', view: 'uncategorized_apps' },
  ],
  reprocess_garmin_pushes: [
    { since: RANGE.start, tz: 'UTC' },
    { since: RANGE.start, task: 'reprocess_garmin_pushes' },
  ],
  requeue_outbound_sync: [
    { entries: [{ id: ID }], id: ID },
    { action: 'requeue', id: ID },
  ],
  scan_suggested_segments: [{ tz: 'UTC' }, { task: 'scan_suggested_segments' }],
  set_dropbox_folder: [
    { folder_path: '/Rides', x: 1 },
    { folder_path: '/Rides', provider: 'dropbox' },
  ],
  set_followed_tag_notify: [
    { id: ID, notify_on_post: true, tag: '#running' },
    { notify_on_post: true, tag: '#running' },
  ],
  set_following_notify: [
    { id: ID, notify_on_post: false, tag: '#running' },
    { id: ID, notify_on_post: false },
  ],
  set_nextcloud_files_folder: [
    { folder_path: null, x: 1 },
    { folder_path: null, provider: 'nextcloud' },
  ],
  subscribe_withings_push: [{ since: RANGE.start }, { task: 'subscribe_withings_push' }],
  sync_calendars: [WINDOW, { full_resync: true, provider: 'calendar' }],
  sync_dropbox: [WINDOW, { provider: 'dropbox' }],
  sync_garmin: [WINDOW, { ...WINDOW, provider: 'garmin' }],
  sync_gravl: [WINDOW, { ...WINDOW, provider: 'gravl' }],
  sync_home_assistant: [WINDOW, { ...WINDOW, provider: 'home_assistant' }],
  sync_lastfm: [WINDOW, { ...WINDOW, provider: 'lastfm' }],
  sync_nextcloud: [WINDOW, { provider: 'nextcloud' }],
  sync_oura: [WINDOW, { ...WINDOW, provider: 'oura' }],
  sync_rescuetime: [WINDOW, { ...WINDOW, provider: 'rescuetime' }],
  sync_strava: [WINDOW, { full_resync: true, provider: 'strava' }],
  sync_wahoo: [WINDOW, { provider: 'wahoo' }],
  sync_weather: [WINDOW, { ...WINDOW, provider: 'weather' }],
  sync_withings: [WINDOW, { ...WINDOW, provider: 'withings' }],
  unboost_timeline_post: [
    { id: ID, reaction: 'like' },
    { id: ID, on: false, reaction: 'boost' },
  ],
  unfollow_actor: [{ id: ID, tag: '#running' }, { id: ID }],
  unfollow_tag: [{ id: ID, tag: '#running' }, { tag: '#running' }],
  unhide_challenge_comment: [
    { challenge_url: CHALLENGE, entry_id: ID, hidden: true },
    { challenge_url: CHALLENGE, entry_id: ID, hidden: false },
  ],
  unhide_public_tag_post: [
    { hidden: true, id: ID },
    { hidden: false, id: ID },
  ],
  unlike_timeline_post: [
    { id: ID, on: true },
    { id: ID, on: false, reaction: 'like' },
  ],
}

describe('the retired tools', () => {
  test('are not registered, and each names a tool that is', () => {
    expect(tools.size).toBeGreaterThan(300)
    expect(RETIRED_NAMES.filter((name) => tools.has(name))).toEqual([])
    expect(RETIRED_NAMES.filter((name) => !tools.has(RETIRED_TOOLS[name]!.tool))).toEqual([])
  })

  test('each have an example here', () => {
    expect(Object.keys(EXAMPLES).toSorted()).toEqual(RETIRED_NAMES.toSorted())
  })

  test.each(Object.entries(EXAMPLES))('%s maps its arguments to ones the tool takes', (name, [old, now]) => {
    const { tool, toArguments } = RETIRED_TOOLS[name]!
    const schema = tools.get(tool)!.input_schema
    const mapped = toArguments(old)
    expect(mapped).toEqual(now)
    expect(Object.keys(mapped).filter((key) => !(key in schema.properties))).toEqual([])
    expect(ajv.validate(schema, mapped), ajv.errorsText()).toBe(true)
  })

  test.each([
    'get_archive_import',
    'get_article_draft',
    'get_check_in_form',
    'get_import_job',
    'get_latest_metric',
    'get_media_play',
    'get_note_link_suggestions',
    'get_notes',
    'get_shared_dashboard',
    'get_shared_exercise',
    'get_strength_plan',
    'query_notes',
  ])('%s without what it needed is refused, not answered with a list', async (name) => {
    const { result } = await rpc('tools/call', { arguments: {}, name })
    expect(result).toMatchObject({ isError: true })
  })

  test.each([
    ['get_activity_item_history', 'field', { id: ID }],
    ['get_goal_history', 'id', {}],
    ['get_location_summary', 'location_name', RANGE],
    ['get_muscle_group_history', 'muscle_group', STRENGTH],
    ['query_frequent_meals', 'meal_type', {}],
    ['query_metrics_bucketed', 'bucket', RANGE],
    ['query_overnight_stays', 'location_name', RANGE],
    ['query_productivity_bucketed', 'bucket', RANGE],
    ['query_top_media', 'by', RANGE],
  ])('%s without its %s is refused, and says so', async (name, missing, args) => {
    const { result } = await rpc('tools/call', { arguments: { ...args, tz: 'UTC' }, name })
    expect(result).toMatchObject({ content: [{ text: expect.stringContaining(missing) }], isError: true })
  })

  test.each([
    ['ack_outbound_sync', 'entries', { id: ID }],
    ['boost_timeline_post', 'id', {}],
    ['clear_exercise_timer', 'exercise', {}],
    ['clear_nutrient_recommendation', 'nutrient_name', { recommended_low: 5 }],
    ['clear_shared_food_item_override', 'id', { icon: null }],
    ['follow_actor', 'handle', { tag: '#running' }],
    ['follow_tag', 'tag', { handle: '@bob@social.test' }],
    ['hide_challenge_comment', 'entry_id', { challenge_url: CHALLENGE }],
    ['hide_public_tag_post', 'id', {}],
    ['like_timeline_post', 'id', {}],
    ['mark_notification_read', 'id', { all: true }],
    ['match_segment', 'segment_id', { segment_id: ID }],
    ['requeue_outbound_sync', 'id', { entries: [{ id: ID }] }],
    ['set_followed_tag_notify', 'notify_on_post', { tag: '#running' }],
    ['set_followed_tag_notify', 'tag', { id: ID, notify_on_post: false }],
    ['set_following_notify', 'id', { notify_on_post: false, tag: '#running' }],
    ['unboost_timeline_post', 'id', {}],
    ['unfollow_actor', 'id', { tag: '#running' }],
    ['unfollow_tag', 'tag', { id: ID }],
    ['unhide_challenge_comment', 'challenge_url', { entry_id: ID }],
    ['unhide_public_tag_post', 'id', {}],
    ['unlike_timeline_post', 'id', {}],
  ])('%s without its %s changes nothing, whatever else it was given', async (name, missing, args) => {
    const { result } = await rpc('tools/call', { arguments: args, name })
    expect(result).toMatchObject({
      content: [{ text: expect.stringMatching(new RegExp(`\\b${missing}\\b`)) }],
      isError: true,
    })
  })

  test('query_notes takes instants only, as it did, since two dates would be a search', async () => {
    const window = { from: '2024-01-15', to: '2024-01-16' }
    const { result } = await rpc('tools/call', { arguments: window, name: 'query_notes' })
    expect(result).toMatchObject({ content: [{ text: expect.stringMatching(/\bfrom\b/) }], isError: true })
  })

  test.each(['sync_source', 'constructor', '__proto__', 'toString', 5, undefined])(
    '%s is not one of them',
    (name) => expect(retiredTool(name)).toBeUndefined(),
  )
})

describe('no text sends an assistant to a retired tool', () => {
  test('in the docs, outside the section on old tool names', () => {
    expect(docs.length).toBeGreaterThan(50)
    const named = docs.map(
      ({ page, text }) => [page, namesIn(text.replace(SECTION, '').replaceAll(AS_TASK, ''))] as const,
    )
    expect(named.filter(([, names]) => names.length > 0)).toEqual([])
  })

  test('in the description or the parameters of a tool', () => {
    const named = [...tools.values()].map((tool) => {
      const names = namesIn(JSON.stringify(tool).replaceAll(AS_TASK, ''))
      return [tool.name, names.filter((name) => !isTaskOf(tool.name, name))] as const
    })
    expect(named.filter(([, names]) => names.length > 0)).toEqual([])
  })

  test('and the section on old tool names has them all', () => {
    const section = SECTION.exec(docs.find(({ page }) => page === 'mcp-server.md')!.text)?.[0] ?? ''
    expect(namesIn(section).toSorted()).toEqual(RETIRED_NAMES.toSorted())
  })
})
