import { describe, expect, test, vi } from 'vitest'

import type { WithingsClient } from '../integrations/withings/client.ts'
import type { WithingsMeasurementsSync } from '../integrations/withings/sync.ts'

import { syncWithingsForUser, type WithingsSyncServiceDeps } from './withings-sync.ts'

const client = (connected = true) =>
  ({ isConnected: vi.fn(async () => connected) }) as unknown as WithingsClient

const deps = (answer: WithingsMeasurementsSync): WithingsSyncServiceDeps => ({
  syncMeasurements: vi.fn(async () => answer),
})

const from = new Date('2026-12-18T07:00:00Z')
const to = new Date('2026-12-19T07:00:00Z')

describe('syncWithingsForUser', () => {
  test('answers null without a Withings connection and syncs nothing', async () => {
    const d = deps({ groups_processed: 0, points_written: 0, status: 'success' })
    expect(await syncWithingsForUser('alice', client(false), {}, vi.fn(), d)).toBeNull()
    expect(d.syncMeasurements).not.toHaveBeenCalled()
  })

  test('runs deduction over exactly the span it wrote and keeps the span off the result', async () => {
    const notifier = vi.fn()
    const d = deps({ groups_processed: 2, points_written: 3, status: 'success', written: { from, to } })
    expect(await syncWithingsForUser('alice', client(), {}, notifier, d)).toEqual({
      groups_processed: 2,
      points_written: 3,
      status: 'success',
    })
    expect(notifier).toHaveBeenCalledWith('alice', '*', from, to)
  })

  test("a notification's window never widens the deduction span", async () => {
    const notifier = vi.fn()
    const d = deps({ groups_processed: 1, points_written: 1, status: 'success', written: { from, to } })
    const notifiedWindow = { end: to, start: new Date(0) }
    await syncWithingsForUser('alice', client(), { notifiedWindow }, notifier, d)
    expect(d.syncMeasurements).toHaveBeenCalledWith('alice', expect.anything(), { notifiedWindow })
    expect(notifier).toHaveBeenCalledWith('alice', '*', from, to)
  })

  test('notifies nothing when nothing was written', async () => {
    const notifier = vi.fn()
    const d = deps({ groups_processed: 1, points_written: 0, status: 'success' })
    await syncWithingsForUser('alice', client(), {}, notifier, d)
    expect(notifier).not.toHaveBeenCalled()
  })
})
