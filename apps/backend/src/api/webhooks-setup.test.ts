import express from 'express'
import request from 'supertest'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { WithingsClient } from '../integrations/withings/client.ts'
import type { CentralDb } from '../services/central-db.ts'
import type { KeyedDebouncerOptions } from '../services/keyed-debouncer.ts'

vi.mock('../services/keyed-debouncer.ts', () => ({
  keyedDebouncer: <T>({ run }: KeyedDebouncerOptions<T>) => ({ clear: () => {}, schedule: run }),
}))
vi.mock('../services/withings-sync.ts', () => ({ syncWithingsForUser: vi.fn(async () => null) }))
vi.mock('../services/audit-log.ts', () => ({
  auditError: vi.fn(async () => {}),
  auditInfo: vi.fn(async () => {}),
  auditWarn: vi.fn(async () => {}),
}))

import { auditInfo } from '../services/audit-log.ts'
import { syncWithingsForUser } from '../services/withings-sync.ts'
import { setupWithingsWebhook } from './webhooks-setup.ts'

const setup = (readOnly: boolean) => {
  const httpd = express()
  const isReadOnly = vi.fn(async () => readOnly)
  const withings = {
    isNotifyTokenValid: vi.fn(async (_user: string, token?: string) => token === 'right'),
  }
  setupWithingsWebhook({
    centralDb: { getUsernameByWithingsUserId: async () => 'alice' } as unknown as CentralDb,
    httpd,
    isReadOnly,
    onActivitySynced: vi.fn(),
    withings: withings as unknown as WithingsClient,
  })
  const notify = (token: string) =>
    request(httpd).post(`/webhooks/withings?token=${token}`).type('form').send({ appli: '1', userid: '1' })
  return { isReadOnly, notify, withings }
}

describe('setupWithingsWebhook', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  test('syncs the user whose token the client accepts', async () => {
    const { notify, withings } = setup(false)
    expect((await notify('right')).status).toBe(200)
    await vi.waitFor(() => expect(syncWithingsForUser).toHaveBeenCalledTimes(1))
    expect(vi.mocked(syncWithingsForUser).mock.calls[0][0]).toBe('alice')
    expect(withings.isNotifyTokenValid).toHaveBeenCalledWith('alice', 'right')
  })

  test('ignores a token the client does not accept', async () => {
    const { notify, withings } = setup(false)
    expect((await notify('wrong')).status).toBe(200)
    await vi.waitFor(() => expect(withings.isNotifyTokenValid).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(auditInfo).not.toHaveBeenCalled()
    expect(syncWithingsForUser).not.toHaveBeenCalled()
  })

  test('acknowledges a notification for a read-only account without syncing it', async () => {
    const { isReadOnly, notify } = setup(true)
    expect((await notify('right')).status).toBe(200)
    await vi.waitFor(() => expect(isReadOnly).toHaveBeenCalledWith('alice'))
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(syncWithingsForUser).not.toHaveBeenCalled()
  })
})
