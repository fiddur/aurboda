import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { McpServer } from './helpers.ts'

const queries = vi.hoisted(() => ({
  getLocationSummary: vi.fn(),
  getPlacesSummary: vi.fn(),
  queryOvernightStays: vi.fn(),
}))

vi.mock('../services/queries/index.ts', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...queries,
}))

const { registerPlaceTools } = await import('./place-tools.ts')

type ToolHandler = (
  params: Record<string, unknown>,
) => Promise<{ content: { text: string }[]; isError?: boolean }>

const TZ = 'Europe/Stockholm'
const RANGE = { end: '2026-01-11T00:00:00Z', start: '2026-01-10T00:00:00Z' }
const WINDOW = { end: new Date(RANGE.end), start: new Date(RANGE.start), tz: TZ }

const placesSummary = async (params: Record<string, unknown> = {}) => {
  const tools = new Map<string, ToolHandler>()
  const server = {
    tool: (tool: string, _description: string, _shape: unknown, handler: ToolHandler) =>
      tools.set(tool, handler),
  } as unknown as McpServer
  registerPlaceTools(server, 'alice', async () => false)
  const { content, isError } = await tools.get('get_places_summary')!({ ...RANGE, tz: TZ, ...params })
  return isError ? { error: content[0]!.text } : JSON.parse(content[0]!.text)
}

beforeEach(() => vi.clearAllMocks())

describe('get_places_summary', () => {
  test('summarizes all places, one place, or the nights at it', async () => {
    queries.getPlacesSummary.mockResolvedValue({ visits: 12 })
    queries.getLocationSummary.mockResolvedValue({ total_visits: 3 })
    queries.queryOvernightStays.mockResolvedValue({ data: [{ hours: 9 }], total_nights: 1 })

    expect(await placesSummary({ home_location: 'Flat' })).toEqual({
      data: { visits: 12 },
      success: true,
      tz: TZ,
    })
    expect(queries.getPlacesSummary).toHaveBeenCalledWith('alice', { ...WINDOW, homeName: 'Flat' })

    expect(await placesSummary({ group_by: 'month', location_name: 'Cabin' })).toEqual({
      data: { total_visits: 3 },
      success: true,
      tz: TZ,
    })
    expect(queries.getLocationSummary).toHaveBeenCalledWith('alice', {
      ...WINDOW,
      groupBy: 'month',
      locationName: 'Cabin',
    })

    expect(
      await placesSummary({ arrival_before: '09:00', location_name: 'Cabin', view: 'overnight_stays' }),
    ).toEqual({ data: [{ hours: 9 }], success: true, total_nights: 1, tz: TZ })
    expect(queries.queryOvernightStays).toHaveBeenCalledWith('alice', {
      ...WINDOW,
      arrivalBefore: '09:00',
      departureAfter: undefined,
      locationName: 'Cabin',
    })
  })

  test.each([
    [{ group_by: 'month' }, 'A summary of all places does not take group_by.'],
    [
      { home_location: 'Flat', location_name: 'Cabin' },
      'A summary of one place does not take home_location.',
    ],
    [{ view: 'overnight_stays' }, 'view "overnight_stays" needs location_name.'],
    [
      { group_by: 'month', location_name: 'Cabin', view: 'overnight_stays' },
      'view "overnight_stays" does not take group_by.',
    ],
  ])('refuses %j before it reads anything', async (params, error) => {
    expect(await placesSummary(params)).toEqual({ error })
    for (const read of Object.values(queries)) expect(read).not.toHaveBeenCalled()
  })
})
