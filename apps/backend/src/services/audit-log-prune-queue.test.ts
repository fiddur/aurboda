import { DELETED_NOTE_RETENTION_DAYS, DELETED_PERSON_RETENTION_DAYS } from '@aurboda/api-spec'
import { describe, expect, test, vi } from 'vitest'

import {
  type AuditLogPruneDeps,
  DEDUCTION_RULE_RUN_RETENTION_DAYS,
  DELETED_CHECK_IN_RETENTION_DAYS,
  DELETED_TEST_RUN_RETENTION_DAYS,
  pruneAllAuditLogs,
  SYNCED_OUTBOUND_SYNC_RETENTION_DAYS,
} from './audit-log-prune-queue.ts'

const deps = (overrides: Partial<AuditLogPruneDeps>): AuditLogPruneDeps => ({
  cleanupExpiredOAuth: async () => undefined,
  getRetentionDays: async () => 7,
  listUsers: async () => ['alice', 'bob'],
  prune: async () => 0,
  pruneDeductionRuleRuns: async () => 0,
  pruneDeletedNotes: async () => 0,
  pruneDeletedCheckIns: async () => 0,
  pruneDeletedPeople: async () => 0,
  pruneDeletedTestRuns: async () => 0,
  pruneLinkCards: async () => 0,
  pruneSyncedOutboundSync: async () => 0,
  pruneUsageBefore: async () => 0,
  ...overrides,
})

describe('pruneAllAuditLogs', () => {
  test('prunes every user with the retention value, read once', async () => {
    const getRetentionDays = vi.fn(async () => 30)
    const prune = vi.fn(async () => 0)
    const pruned = await pruneAllAuditLogs(deps({ getRetentionDays, prune }))
    expect(pruned).toBe(2)
    expect(getRetentionDays).toHaveBeenCalledTimes(1)
    expect(prune.mock.calls).toEqual([
      ['alice', 30],
      ['bob', 30],
    ])
  })

  test('prunes every user’s deduction rule runs with their own fixed retention', async () => {
    const pruneDeductionRuleRuns = vi.fn(async () => 0)
    await pruneAllAuditLogs(deps({ pruneDeductionRuleRuns }))
    expect(DEDUCTION_RULE_RUN_RETENTION_DAYS).toBe(30)
    expect(pruneDeductionRuleRuns.mock.calls).toEqual([
      ['alice', 30],
      ['bob', 30],
    ])
  })

  test('prunes every user’s synced outbound sync rows after 14 days', async () => {
    const pruneSyncedOutboundSync = vi.fn(async () => 0)
    await pruneAllAuditLogs(deps({ pruneSyncedOutboundSync }))
    expect(SYNCED_OUTBOUND_SYNC_RETENTION_DAYS).toBe(14)
    expect(pruneSyncedOutboundSync.mock.calls).toEqual([
      ['alice', 14],
      ['bob', 14],
    ])
  })

  test('removes for good every user’s comments deleted more than 30 days ago', async () => {
    const pruneDeletedNotes = vi.fn(async () => 0)
    await pruneAllAuditLogs(deps({ pruneDeletedNotes }))
    expect(DELETED_NOTE_RETENTION_DAYS).toBe(30)
    expect(pruneDeletedNotes.mock.calls).toEqual([
      ['alice', 30],
      ['bob', 30],
    ])
  })

  test('purges every user’s check-ins and forms deleted over 30 days ago', async () => {
    const pruneDeletedCheckIns = vi.fn(async () => 0)
    await pruneAllAuditLogs(deps({ pruneDeletedCheckIns }))
    expect(DELETED_CHECK_IN_RETENTION_DAYS).toBe(30)
    expect(pruneDeletedCheckIns.mock.calls).toEqual([
      ['alice', 30],
      ['bob', 30],
    ])
  })

  test('removes for good every user’s people deleted more than 30 days ago', async () => {
    const pruneDeletedPeople = vi.fn(async () => 0)
    await pruneAllAuditLogs(deps({ pruneDeletedPeople }))
    expect(DELETED_PERSON_RETENTION_DAYS).toBe(30)
    expect(pruneDeletedPeople.mock.calls).toEqual([
      ['alice', 30],
      ['bob', 30],
    ])
  })

  test('purges every user’s test runs deleted over 30 days ago', async () => {
    const pruneDeletedTestRuns = vi.fn(async () => 0)
    await pruneAllAuditLogs(deps({ pruneDeletedTestRuns }))
    expect(DELETED_TEST_RUN_RETENTION_DAYS).toBe(30)
    expect(pruneDeletedTestRuns.mock.calls).toEqual([
      ['alice', 30],
      ['bob', 30],
    ])
  })

  test("one user's failure does not stop the rest", async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const prune = vi.fn(async (user: string) => {
      if (user === 'bob') throw new Error('boom')
      return 0
    })
    const pruned = await pruneAllAuditLogs(deps({ listUsers: async () => ['alice', 'bob', 'carol'], prune }))
    expect(pruned).toBe(2)
    expect(prune.mock.calls.map(([user]) => user)).toEqual(['alice', 'bob', 'carol'])
    expect(consoleError).toHaveBeenCalledOnce()
    consoleError.mockRestore()
  })

  test("one step's failure does not skip the user's other steps", async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const pruneDeductionRuleRuns = vi.fn(async () => 0)
    const pruneSyncedOutboundSync = vi.fn(async () => 0)
    const pruneDeletedNotes = vi.fn(async () => 0)
    const pruneDeletedPeople = vi.fn(async () => 0)
    const pruned = await pruneAllAuditLogs(
      deps({
        listUsers: async () => ['alice'],
        prune: async () => {
          throw new Error('boom')
        },
        pruneDeductionRuleRuns,
        pruneDeletedNotes,
        pruneDeletedPeople,
        pruneSyncedOutboundSync,
      }),
    )
    expect(pruned).toBe(0)
    expect(pruneDeductionRuleRuns).toHaveBeenCalledOnce()
    expect(pruneSyncedOutboundSync).toHaveBeenCalledOnce()
    expect(pruneDeletedNotes).toHaveBeenCalledOnce()
    expect(pruneDeletedPeople).toHaveBeenCalledOnce()
    consoleError.mockRestore()
  })

  test('prunes usage counters older than 400 days, once per run', async () => {
    const pruneUsageBefore = vi.fn(async () => 0)
    await pruneAllAuditLogs(deps({ now: () => new Date('2026-11-06T03:17:00Z'), pruneUsageBefore }))
    expect(pruneUsageBefore.mock.calls).toEqual([[new Date('2025-10-02T03:17:00Z')]])
  })

  test('cleans up OAuth once per run, whatever became of the usage prune', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const cleanupExpiredOAuth = vi.fn(async () => undefined)
    await pruneAllAuditLogs(
      deps({
        cleanupExpiredOAuth,
        pruneUsageBefore: async () => {
          throw new Error('boom')
        },
      }),
    )
    expect(cleanupExpiredOAuth).toHaveBeenCalledOnce()
    consoleError.mockRestore()
  })

  test('a failed OAuth cleanup still prunes every user', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const prune = vi.fn(async () => 0)
    const pruned = await pruneAllAuditLogs(
      deps({
        cleanupExpiredOAuth: async () => {
          throw new Error('boom')
        },
        prune,
      }),
    )
    expect(pruned).toBe(2)
    expect(prune).toHaveBeenCalledTimes(2)
    expect(consoleError).toHaveBeenCalledOnce()
    consoleError.mockRestore()
  })

  test('prunes link previews once per run, and a failure there still prunes every user', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const pruneLinkCards = vi.fn(async () => {
      throw new Error('boom')
    })
    const prune = vi.fn(async () => 0)
    expect(await pruneAllAuditLogs(deps({ prune, pruneLinkCards }))).toBe(2)
    expect(pruneLinkCards).toHaveBeenCalledOnce()
    expect(prune).toHaveBeenCalledTimes(2)
    expect(consoleError).toHaveBeenCalledOnce()
    consoleError.mockRestore()
  })

  test('a failed usage prune still prunes every user', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const prune = vi.fn(async () => 0)
    const pruned = await pruneAllAuditLogs(
      deps({
        prune,
        pruneUsageBefore: async () => {
          throw new Error('boom')
        },
      }),
    )
    expect(pruned).toBe(2)
    expect(prune).toHaveBeenCalledTimes(2)
    expect(consoleError).toHaveBeenCalledOnce()
    consoleError.mockRestore()
  })
})
