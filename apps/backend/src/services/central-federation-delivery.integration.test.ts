import { Client } from 'pg'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest'

import { getTestConnectionUri, getTestDbClient, startTestDb, stopTestDb } from '../test/db-test-helper.ts'
import {
  ALTER_FEDERATION_DELIVERY_FAILURES_COLUMNS,
  createFederationDeliveryFailuresApi,
  CREATE_FEDERATION_DELIVERY_FAILURES_TABLE,
} from './central-federation-delivery.ts'

const CONTAINER_TIMEOUT = 120_000

interface SeedRow {
  failures?: number
  first_failed_at: string
  last_failed_at: string
  last_probe_at?: string | null
  followers_removed_at?: string | null
  failed_days?: number
}

const seed = async (host: string, row: SeedRow) => {
  await getTestDbClient().query(
    `INSERT INTO federation_delivery_failures
       (inbox_host, last_inbox, last_status, last_error, failures,
        first_failed_at, last_failed_at, last_probe_at, followers_removed_at, failed_days)
     VALUES ($1, $2, 503, 'HTTP 503 Service Unavailable', $3,
             NOW() - $4::interval, NOW() - $5::interval, NOW() - $6::interval, NOW() - $7::interval, $8)`,
    [
      host,
      `https://${host}/inbox`,
      row.failures ?? 5,
      row.first_failed_at,
      row.last_failed_at,
      row.last_probe_at ?? null,
      row.followers_removed_at ?? null,
      row.failed_days ?? 25,
    ],
  )
}

const failedDays = async (host: string): Promise<number | undefined> =>
  (
    await getTestDbClient().query<{ failed_days: number }>(
      'SELECT failed_days FROM federation_delivery_failures WHERE inbox_host = $1',
      [host],
    )
  ).rows[0]?.failed_days

const probeAt = async (host: string): Promise<Date | null> => {
  const result = await getTestDbClient().query<{ last_probe_at: Date | null }>(
    'SELECT last_probe_at FROM federation_delivery_failures WHERE inbox_host = $1',
    [host],
  )
  return result.rows[0]?.last_probe_at ?? null
}

describe('federation delivery failures store', () => {
  const api = createFederationDeliveryFailuresApi(async () => getTestDbClient())

  beforeAll(async () => {
    await startTestDb()
    const client = getTestDbClient()
    await client.query(CREATE_FEDERATION_DELIVERY_FAILURES_TABLE)
    for (const stmt of ALTER_FEDERATION_DELIVERY_FAILURES_COLUMNS) await client.query(stmt)
    for (const stmt of ALTER_FEDERATION_DELIVERY_FAILURES_COLUMNS) await client.query(stmt)
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  beforeEach(async () => {
    await getTestDbClient().query('TRUNCATE TABLE federation_delivery_failures')
  })

  describe('admitDelivery', () => {
    test('a host with no failures is sent to', async () => {
      expect(await api.admitDelivery('unknown.example')).toBe('send')
    })

    test('a host failing for three days is sent to, and no attempt is claimed', async () => {
      await seed('flaky.example', { first_failed_at: '3 days', last_failed_at: '1 hour' })
      expect(await api.admitDelivery('flaky.example')).toBe('send')
      expect(await probeAt('flaky.example')).toBeNull()
    })

    test('a host failing for a week gets one attempt, and the next delivery is dropped', async () => {
      await seed('down.example', { first_failed_at: '8 days', last_failed_at: '1 hour' })
      expect(await api.admitDelivery('down.example')).toBe('probe')
      expect(await api.admitDelivery('down.example')).toBe('skip')
      expect(await probeAt('down.example')).not.toBeNull()
    })

    test('a paused host whose last attempt was over a day ago gets another', async () => {
      await seed('down.example', {
        first_failed_at: '8 days',
        last_failed_at: '1 hour',
        last_probe_at: '25 hours',
      })
      expect(await api.admitDelivery('down.example')).toBe('probe')
    })

    test('a host that has since accepted a delivery is sent to', async () => {
      await seed('back.example', { failures: 0, first_failed_at: '20 days', last_failed_at: '10 days' })
      expect(await api.admitDelivery('back.example')).toBe('send')
    })

    test('two processes claiming the day’s attempt at once: exactly one gets it', async () => {
      await seed('down.example', { first_failed_at: '8 days', last_failed_at: '1 hour' })
      const other = new Client({ connectionString: getTestConnectionUri() })
      await other.connect()
      try {
        const otherApi = createFederationDeliveryFailuresApi(async () => other)
        const answers = await Promise.all([
          api.admitDelivery('down.example'),
          otherApi.admitDelivery('down.example'),
        ])
        expect(answers.sort()).toEqual(['probe', 'skip'])
      } finally {
        await other.end()
      }
    })
  })

  describe('listDeadDeliveryHosts', () => {
    test('lists hosts whose failures span 30 days, and not the shorter runs or recovered hosts', async () => {
      await seed('dead.example', { first_failed_at: '31 days', last_failed_at: '1 hour' })
      await seed('paused.example', { first_failed_at: '29 days', last_failed_at: '1 hour' })
      await seed('back.example', { failures: 0, first_failed_at: '40 days', last_failed_at: '1 hour' })
      expect(await api.listDeadDeliveryHosts()).toEqual(['dead.example'])
    })

    test('a host down briefly and failing again a month later is not listed (#2425)', async () => {
      await seed('blip.example', { failed_days: 2, first_failed_at: '31 days', last_failed_at: '1 hour' })
      await seed('dead.example', { failed_days: 10, first_failed_at: '31 days', last_failed_at: '1 hour' })
      expect(await api.listDeadDeliveryHosts()).toEqual(['dead.example'])
    })

    test('a host whose followers were removed in this run is not listed again', async () => {
      await seed('dead.example', {
        first_failed_at: '31 days',
        followers_removed_at: '1 day',
        last_failed_at: '1 hour',
      })
      expect(await api.listDeadDeliveryHosts()).toEqual([])
    })

    test('a host whose followers were removed in an earlier run is listed', async () => {
      await seed('dead.example', {
        first_failed_at: '31 days',
        followers_removed_at: '40 days',
        last_failed_at: '1 hour',
      })
      expect(await api.listDeadDeliveryHosts()).toEqual(['dead.example'])
    })

    test('a host marked as handled is no longer listed', async () => {
      await seed('dead.example', { first_failed_at: '31 days', last_failed_at: '1 hour' })
      await api.markDeadHostFollowersRemoved('dead.example')
      expect(await api.listDeadDeliveryHosts()).toEqual([])
    })
  })

  describe('recording failures and successes', () => {
    const failure = (host: string) => ({
      inbox_host: host,
      last_error: 'HTTP 503 Service Unavailable',
      last_inbox: `https://${host}/inbox`,
      last_status: 503,
    })

    test('failures count up and keep the start of the run; a success clears them', async () => {
      await api.recordDeliveryFailure(failure('down.example'))
      const [first] = await api.listFailingDeliveryHosts()
      await api.recordDeliveryFailure(failure('down.example'))
      const [second] = await api.listFailingDeliveryHosts()
      expect(second.failures).toBe(2)
      expect(second.first_failed_at).toEqual(first.first_failed_at)
      expect(await failedDays('down.example')).toBe(1)
      await getTestDbClient().query(
        `UPDATE federation_delivery_failures SET last_failed_at = last_failed_at - interval '1 day' WHERE inbox_host = $1`,
        ['down.example'],
      )
      await api.recordDeliveryFailure(failure('down.example'))
      expect(await failedDays('down.example')).toBe(2)

      await api.recordDeliverySuccess('down.example')
      expect(await api.listFailingDeliveryHosts()).toEqual([])
      const result = await getTestDbClient().query<{ failures: number }>(
        'SELECT failures FROM federation_delivery_failures WHERE inbox_host = $1',
        ['down.example'],
      )
      expect(result.rows[0].failures).toBe(0)
    })

    test('a failure after a success starts a new run, so a host handled before is listed again once it dies', async () => {
      await seed('dead.example', {
        failures: 0,
        first_failed_at: '80 days',
        followers_removed_at: '45 days',
        last_failed_at: '45 days',
      })
      await api.recordDeliveryFailure(failure('dead.example'))
      expect(await api.listDeadDeliveryHosts()).toEqual([])
      await getTestDbClient().query(
        `UPDATE federation_delivery_failures
            SET first_failed_at = first_failed_at - interval '31 days', failed_days = failed_days + 9
         WHERE inbox_host = $1`,
        ['dead.example'],
      )
      expect(await api.listDeadDeliveryHosts()).toEqual(['dead.example'])
    })

    test('hosts with no failures are left out of the failing list', async () => {
      await seed('back.example', { failures: 0, first_failed_at: '2 days', last_failed_at: '1 day' })
      await seed('down.example', { first_failed_at: '2 days', last_failed_at: '1 hour' })
      expect((await api.listFailingDeliveryHosts()).map((row) => row.inbox_host)).toEqual(['down.example'])
    })
  })
})
