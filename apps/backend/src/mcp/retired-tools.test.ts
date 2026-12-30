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
const NOTES_WINDOW = { from: '2024-01-15T00:00:00Z', to: '2024-01-16T00:00:00Z' }

/** Per old name: a call as it was made, with an argument the old tool ignored, and what it is now. */
const EXAMPLES: Record<string, [old: Arguments, now: Arguments]> = {
  discover_challenges: [{ kind: 'x' }, { kind: 'open' }],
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
  get_import_job: [{ id: ID, limit: 5 }, { id: ID }],
  get_joined_challenge: [{ id: ID, participation_id: ID }, { participation_id: ID }],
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
  get_strength_plan: [{ id: 'plan', status: 'all' }, { id: 'plan' }],
  get_timeline_replies: [{ id: ID, limit: 5 }, { id: ID }],
  list_archive_import_items: [
    { id: ID, limit: 500, outcome: 'failed', source: 'strava' },
    { id: ID, items: true, limit: 500, outcome: 'failed' },
  ],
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
  list_timeline: [
    { cursor: 'c', id: ID, limit: 50, tag: '#Running' },
    { cursor: 'c', feed: 'timeline', limit: 50, tag: '#Running' },
  ],
  preview_challenge: [{ challenge_url: CHALLENGE, id: ID }, { challenge_url: CHALLENGE }],
  query_notes: [
    { ...NOTES_WINDOW, include_context: true, limit: 5, needs_text: 'false', tz: 'UTC' },
    { ...NOTES_WINDOW, include_context: true, needs_text: 'false', tz: 'UTC' },
  ],
  set_dropbox_folder: [
    { folder_path: '/Rides', x: 1 },
    { folder_path: '/Rides', provider: 'dropbox' },
  ],
  set_nextcloud_files_folder: [
    { folder_path: null, x: 1 },
    { folder_path: null, provider: 'nextcloud' },
  ],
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
}

describe('the retired tools', () => {
  test('are not registered, and each names a tool that is', () => {
    expect(tools.size).toBeGreaterThan(400)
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
    const named = docs.map(({ page, text }) => [page, namesIn(text.replace(SECTION, ''))] as const)
    expect(named.filter(([, names]) => names.length > 0)).toEqual([])
  })

  test('in the description or the parameters of a tool', () => {
    const named = [...tools.values()].map((tool) => [tool.name, namesIn(JSON.stringify(tool))] as const)
    expect(named.filter(([, names]) => names.length > 0)).toEqual([])
  })

  test('and the section on old tool names has them all', () => {
    const section = SECTION.exec(docs.find(({ page }) => page === 'mcp-server.md')!.text)?.[0] ?? ''
    expect(namesIn(section).toSorted()).toEqual(RETIRED_NAMES.toSorted())
  })
})
