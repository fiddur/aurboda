import type { FederationDeliveryFailure } from '@aurboda/api-spec'

import type { Queryable } from '../db/pool.ts'

/**
 * `failures` counts the failed attempts since the host last accepted a delivery, and `failed_days` the distinct
 * UTC days with one.
 */
export const CREATE_FEDERATION_DELIVERY_FAILURES_TABLE = `
  CREATE TABLE IF NOT EXISTS federation_delivery_failures (
    inbox_host        TEXT PRIMARY KEY,
    last_inbox        TEXT NOT NULL,
    last_status       INT,
    last_error        TEXT NOT NULL,
    failures          INT NOT NULL DEFAULT 0,
    first_failed_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_failed_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_succeeded_at TIMESTAMPTZ,
    last_probe_at     TIMESTAMPTZ,
    followers_removed_at TIMESTAMPTZ,
    failed_days       INT NOT NULL DEFAULT 0
  )
`

export const ALTER_FEDERATION_DELIVERY_FAILURES_COLUMNS = [
  'ALTER TABLE federation_delivery_failures ADD COLUMN IF NOT EXISTS last_probe_at TIMESTAMPTZ',
  'ALTER TABLE federation_delivery_failures ADD COLUMN IF NOT EXISTS followers_removed_at TIMESTAMPTZ',
  'ALTER TABLE federation_delivery_failures ADD COLUMN IF NOT EXISTS failed_days INT NOT NULL DEFAULT 0',
]

export const DELIVERY_PAUSE_AFTER_DAYS = 7
export const DELIVERY_PROBE_EVERY_HOURS = 24
export const DEAD_HOST_AFTER_DAYS = 30
/**
 * Days with a failure a dead host needs within its run, besides the span: a host down briefly and failing again a
 * month later has two. A paused host is tried once a day while anything is sent to it.
 */
export const DEAD_HOST_MIN_FAILED_DAYS = 10

export type DeliveryAdmission = 'send' | 'probe' | 'skip'

export interface FederationDeliveryFailureRecord {
  inbox_host: string
  last_inbox: string
  last_status: number | null
  last_error: string
  failures: number
  first_failed_at: Date
  last_failed_at: Date
  last_succeeded_at: Date | null
}

export interface FederationDeliveryFailureInput {
  inbox_host: string
  last_inbox: string
  last_status: number | null
  last_error: string
}

export interface FederationDeliveryFailuresApi {
  /** A paused host gets one attempt a day, which `probe` claims; `skip` means drop this delivery. */
  admitDelivery: (inboxHost: string) => Promise<DeliveryAdmission>
  listDeadDeliveryHosts: () => Promise<string[]>
  markDeadHostFollowersRemoved: (inboxHost: string) => Promise<void>
  recordDeliveryFailure: (input: FederationDeliveryFailureInput) => Promise<void>
  recordDeliverySuccess: (inboxHost: string) => Promise<void>
  /** Hosts whose latest attempts failed, most recent failure first. */
  listFailingDeliveryHosts: (limit?: number) => Promise<FederationDeliveryFailureRecord[]>
}

const COLUMNS =
  'inbox_host, last_inbox, last_status, last_error, failures, first_failed_at, last_failed_at, last_succeeded_at'

const DEFAULT_LIST_LIMIT = 200

export const createFederationDeliveryFailuresApi = (
  getClient: () => Promise<Queryable>,
): FederationDeliveryFailuresApi => ({
  admitDelivery: async (inboxHost) => {
    const client = await getClient()
    const result = await client.query<{ claimed: boolean; paused: boolean }>(
      `WITH claimed AS (
         UPDATE federation_delivery_failures SET last_probe_at = NOW()
         WHERE inbox_host = $1 AND failures > 0
           AND last_failed_at >= first_failed_at + make_interval(days => $2::int)
           AND (last_probe_at IS NULL OR last_probe_at <= NOW() - make_interval(hours => $3::int))
         RETURNING 1
       )
       SELECT EXISTS (SELECT 1 FROM claimed) AS claimed,
              EXISTS (SELECT 1 FROM federation_delivery_failures
                      WHERE inbox_host = $1 AND failures > 0
                        AND last_failed_at >= first_failed_at + make_interval(days => $2::int)) AS paused`,
      [inboxHost, DELIVERY_PAUSE_AFTER_DAYS, DELIVERY_PROBE_EVERY_HOURS],
    )
    const { claimed, paused } = result.rows[0]
    return claimed ? 'probe' : paused ? 'skip' : 'send'
  },

  listDeadDeliveryHosts: async () => {
    const client = await getClient()
    const result = await client.query<{ inbox_host: string }>(
      `SELECT inbox_host FROM federation_delivery_failures
       WHERE failures > 0
         AND last_failed_at >= first_failed_at + make_interval(days => $1::int)
         AND failed_days >= $2
         AND (followers_removed_at IS NULL OR followers_removed_at < first_failed_at)
       ORDER BY inbox_host`,
      [DEAD_HOST_AFTER_DAYS, DEAD_HOST_MIN_FAILED_DAYS],
    )
    return result.rows.map((row) => row.inbox_host)
  },

  listFailingDeliveryHosts: async (limit = DEFAULT_LIST_LIMIT) => {
    const client = await getClient()
    const result = await client.query<FederationDeliveryFailureRecord>(
      `SELECT ${COLUMNS} FROM federation_delivery_failures
       WHERE failures > 0
       ORDER BY last_failed_at DESC
       LIMIT $1`,
      [limit],
    )
    return result.rows
  },

  markDeadHostFollowersRemoved: async (inboxHost) => {
    const client = await getClient()
    await client.query(
      'UPDATE federation_delivery_failures SET followers_removed_at = NOW() WHERE inbox_host = $1',
      [inboxHost],
    )
  },

  recordDeliveryFailure: async (input) => {
    const client = await getClient()
    await client.query(
      `INSERT INTO federation_delivery_failures
         (inbox_host, last_inbox, last_status, last_error, failures, first_failed_at, last_failed_at, failed_days)
       VALUES ($1, $2, $3, $4, 1, NOW(), NOW(), 1)
       ON CONFLICT (inbox_host) DO UPDATE SET
         last_inbox = EXCLUDED.last_inbox,
         last_status = EXCLUDED.last_status,
         last_error = EXCLUDED.last_error,
         first_failed_at = CASE
           WHEN federation_delivery_failures.failures = 0 THEN NOW()
           ELSE federation_delivery_failures.first_failed_at
         END,
         failed_days = CASE
           WHEN federation_delivery_failures.failures = 0 THEN 1
           WHEN (federation_delivery_failures.last_failed_at AT TIME ZONE 'UTC')::date < (NOW() AT TIME ZONE 'UTC')::date
             THEN federation_delivery_failures.failed_days + 1
           ELSE federation_delivery_failures.failed_days
         END,
         failures = federation_delivery_failures.failures + 1,
         last_failed_at = NOW()`,
      [input.inbox_host, input.last_inbox, input.last_status, input.last_error],
    )
  },

  recordDeliverySuccess: async (inboxHost) => {
    const client = await getClient()
    await client.query(
      `UPDATE federation_delivery_failures
       SET failures = 0, last_succeeded_at = NOW()
       WHERE inbox_host = $1 AND failures > 0`,
      [inboxHost],
    )
  },
})

export const serializeDeliveryFailure = (
  record: FederationDeliveryFailureRecord,
): FederationDeliveryFailure => ({
  failures: record.failures,
  first_failed_at: record.first_failed_at.toISOString(),
  inbox_host: record.inbox_host,
  last_error: record.last_error,
  last_failed_at: record.last_failed_at.toISOString(),
  last_inbox: record.last_inbox,
  last_status: record.last_status,
  last_succeeded_at: record.last_succeeded_at?.toISOString() ?? null,
})

/** Shared by the admin REST route and the admin MCP tool. */
export const listFederationDeliveryFailures = async (
  store: Pick<FederationDeliveryFailuresApi, 'listFailingDeliveryHosts'>,
): Promise<FederationDeliveryFailure[]> =>
  (await store.listFailingDeliveryHosts()).map(serializeDeliveryFailure)
