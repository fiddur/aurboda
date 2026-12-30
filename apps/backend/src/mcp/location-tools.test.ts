import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { NamedLocation } from '../services/locations.ts'
import type { McpServer } from './helpers.ts'

import { registerLocationTools } from './location-tools.ts'

vi.mock('../services/locations.ts', () => ({
  deleteNamedLocation: vi.fn(),
  getDetectedLocations: vi.fn(),
  getNamedLocations: vi.fn(),
  getRawLocationPoints: vi.fn(),
  insertNamedLocation: vi.fn(),
  updateNamedLocation: vi.fn(),
}))

vi.mock('../db/index.ts', () => ({ getDetectedLocations: vi.fn() }))

const service = await import('../services/locations.ts')
const { getDetectedLocations: getStoredLocations } = await import('../db/index.ts')

type ToolHandler = (params: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>

const buildTools = (onNamedLocationsChanged?: (user: string) => void): Map<string, ToolHandler> => {
  const tools = new Map<string, ToolHandler>()
  const server = {
    tool: (name: string, _desc: string, _shape: unknown, handler: ToolHandler) => {
      tools.set(name, handler)
    },
  } as unknown as McpServer
  registerLocationTools(server, 'tester', onNamedLocationsChanged)
  return tools
}

const home = { id: 'loc-1', lat: 59.33, lon: 18.07, name: 'Home', radius: 100 } as unknown as NamedLocation

describe('MCP location tools named-location change notification', () => {
  const onChanged = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(service.insertNamedLocation).mockResolvedValue(home)
  })

  test('add_named_location notifies once with the user', async () => {
    await buildTools(onChanged).get('add_named_location')!({
      lat: 59.33,
      lon: 18.07,
      name: 'Home',
      radius: 100,
    })

    expect(onChanged).toHaveBeenCalledTimes(1)
    expect(onChanged).toHaveBeenCalledWith('tester')
  })

  test('delete_named_location notifies once with the user', async () => {
    vi.mocked(service.deleteNamedLocation).mockResolvedValue(true)

    await buildTools(onChanged).get('delete_named_location')!({ id: 'loc-1' })

    expect(onChanged).toHaveBeenCalledTimes(1)
    expect(onChanged).toHaveBeenCalledWith('tester')
  })

  test('delete_named_location for a missing id does not notify', async () => {
    vi.mocked(service.deleteNamedLocation).mockResolvedValue(false)

    const result = await buildTools(onChanged).get('delete_named_location')!({ id: 'missing' })

    expect(JSON.parse(result.content[0].text).success).toBe(false)
    expect(onChanged).not.toHaveBeenCalled()
  })

  test('get_named_locations does not notify', async () => {
    vi.mocked(service.getNamedLocations).mockResolvedValue([home])

    await buildTools(onChanged).get('get_named_locations')!({})

    expect(onChanged).not.toHaveBeenCalled()
  })
})

describe('get_raw_locations', () => {
  beforeEach(() => vi.clearAllMocks())

  test('answers the raw points of the range in the asked timezone, passing limit and source on', async () => {
    vi.mocked(service.getRawLocationPoints).mockResolvedValue([
      { lat: 59.33, lon: 18.07, time: new Date('2026-10-01T06:00:00Z') },
    ])

    const result = await buildTools().get('get_raw_locations')!({
      end: '2026-10-02T00:00:00Z',
      limit: 10,
      source: 'owntracks',
      start: '2026-10-01T00:00:00Z',
      tz: 'Europe/Stockholm',
    })

    expect(service.getRawLocationPoints).toHaveBeenCalledWith(
      'tester',
      new Date('2026-10-01T00:00:00Z'),
      new Date('2026-10-02T00:00:00Z'),
      { limit: 10, source: 'owntracks' },
    )
    expect(JSON.parse(result.content[0].text)).toEqual({
      data: [{ lat: 59.33, lon: 18.07, time: '2026-10-01T08:00:00+02:00' }],
      success: true,
      tz: 'Europe/Stockholm',
    })
  })
})

describe('get_detected_locations', () => {
  const RANGE = { end: '2026-10-02T00:00:00Z', start: '2026-10-01T00:00:00Z' }
  const call = async (params: Record<string, unknown>) =>
    (await buildTools().get('get_detected_locations')!({ tz: 'Europe/Stockholm', ...params })).content[0].text

  beforeEach(() => vi.clearAllMocks())

  test('detects them in a time range by default', async () => {
    vi.mocked(service.getDetectedLocations).mockResolvedValue([])
    expect(JSON.parse(await call({ ...RANGE, min_duration: 30 }))).toEqual({
      data: [],
      success: true,
      tz: 'Europe/Stockholm',
    })
    expect(service.getDetectedLocations).toHaveBeenCalledWith('tester', {
      end: new Date(RANGE.end),
      minDurationMinutes: 30,
      start: new Date(RANGE.start),
    })
  })

  test('stored answers those in the database, in UTC', async () => {
    vi.mocked(getStoredLocations).mockResolvedValue([
      { first_visit: new Date('2026-10-01T06:00:00Z'), id: 'stored' },
    ] as never)
    expect(JSON.parse(await call({ view: 'stored' }))).toEqual({
      data: [{ first_visit: '2026-10-01T06:00:00.000Z', id: 'stored' }],
      success: true,
    })
  })

  test.each([
    [{}, 'view "detect" needs start and end.'],
    [{ ...RANGE, view: 'stored' }, 'view "stored" does not take end or start.'],
  ])('refuses %j before it reads anything', async (params, error) => {
    expect(await call(params)).toBe(error)
    expect(service.getDetectedLocations).not.toHaveBeenCalled()
    expect(getStoredLocations).not.toHaveBeenCalled()
  })
})
