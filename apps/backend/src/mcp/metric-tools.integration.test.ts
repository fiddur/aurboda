import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import type { McpServer } from './helpers.ts'

import { insertTimeSeries } from '../db/index.ts'
import { cleanTestDb, getTestUser, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import { registerMetricTools } from './metric-tools.ts'

type ToolHandler = (
  params: Record<string, unknown>,
) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>

const tz = 'Europe/Stockholm'

const setup = (user: string) => {
  const tools = new Map<string, ToolHandler>()
  const server = {
    tool: (name: string, _description: string, _shape: unknown, handler: ToolHandler) =>
      tools.set(name, handler),
  } as unknown as McpServer
  registerMetricTools(server, user)
  return async (name: string, params: Record<string, unknown>) => {
    const result = await tools.get(name)!({ tz, ...params })
    const text = result.content[0]!.text
    return result.isError ? { error: text } : JSON.parse(text)
  }
}

describe('measurement tools', () => {
  beforeAll(async () => {
    await startTestDb()
  }, 120_000)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await cleanTestDb()
  })

  test('a measurement is found in a list and edited by the time and source it answers', async () => {
    const user = getTestUser()
    const call = setup(user)
    await insertTimeSeries(user, [
      { metric: 'weight', source: 'withings', time: new Date('2026-01-15T08:00:42Z'), value: 70 },
      { metric: 'weight', source: 'withings', time: new Date('2026-01-16T08:00:00Z'), value: 71 },
    ])

    const listed = await call('list_metrics', {})
    expect(listed.metrics.find((m: { name: string }) => m.name === 'weight').latest).toMatchObject({
      id: '2026-01-16T08:00:00.000Z|weight|withings',
      time: '2026-01-16T09:00:00+01:00',
    })

    const page = await call('list_measurements', { metric: 'weight', until: '2026-01-15T23:59:59+01:00' })
    expect(page).toMatchObject({
      measurements: [{ time: '2026-01-15T09:00:42+01:00', value: 70 }],
      next_cursor: null,
      sources: ['withings'],
      unit: 'kg',
    })

    const { source, time } = page.measurements[0]
    const edited = await call('update_metric', {
      metric: 'weight',
      new_time: '2026-01-15T09:30:00+01:00',
      new_value: 69.5,
      source,
      time,
    })
    expect(edited).toMatchObject({
      id: '2026-01-15T08:30:00.000Z|weight|aurboda',
      source: 'aurboda',
      time: '2026-01-15T09:30:00+01:00',
      value: 69.5,
    })
  })

  test('refusals come back as errors', async () => {
    const call = setup(getTestUser())
    const key = { source: 'aurboda', time: '2026-01-15T08:00:00Z' }
    expect(await call('list_measurements', { metric: 'hrv_sleep' })).toEqual({
      error: expect.stringContaining('worked out from "hrv_rmssd"'),
    })
    expect(await call('list_measurements', { metric: 'weight', until: 'soon' })).toEqual({
      error: 'Invalid time format. Use ISO 8601 format.',
    })
    expect(await call('update_metric', { metric: 'weight', ...key, new_value: 1 })).toEqual({
      error: 'Measurement not found',
    })
    expect(await call('update_metric', { metric: 'weight', ...key })).toEqual({
      error: 'Give new_time, new_value or both',
    })
    expect(await call('update_metric', { metric: 'weight', ...key, new_time: 'soon' })).toEqual({
      error: 'Invalid time format. Use ISO 8601 format.',
    })
  })
})
