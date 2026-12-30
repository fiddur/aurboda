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

/** Per old name: a call as it was made, with an argument the old tool ignored, and what it is now. */
const EXAMPLES: Record<string, [old: Arguments, now: Arguments]> = {
  get_dropbox_folder: [{ path: '/' }, { provider: 'dropbox' }],
  get_nextcloud_connection: [{ provider: 'other' }, { provider: 'nextcloud' }],
  get_outbound_sync_history: [
    { limit: 5, tz: 'UTC', view: 'pending' },
    { limit: 5, tz: 'UTC', view: 'history' },
  ],
  list_nextcloud_calendars: [{ path: '/Sport' }, { kind: 'calendars' }],
  list_nextcloud_contacts: [{ path: '/Sport' }, { kind: 'contacts' }],
  list_nextcloud_folders: [
    { path: '/Sport', q: 'x' },
    { kind: 'folders', path: '/Sport' },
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
