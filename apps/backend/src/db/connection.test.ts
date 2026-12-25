import type { Client, QueryResult, QueryResultRow } from 'pg'

import { beforeEach, describe, expect, test, vi } from 'vitest'

import type { PoolLike, UserDb } from './pool.ts'

import {
  _isSchemaError,
  _runMigrationOnce,
  _setDbForUser,
  closeAllUserPools,
  createUserRole,
  getDbForUser,
  query,
  setUserPassword,
  withUserTransaction,
} from './connection.ts'
import { isMissingDatabase } from './pg-errors.ts'

describe('isSchemaError', () => {
  test('returns true for undefined_table (42P01)', () => {
    const error = Object.assign(new Error('relation "foo" does not exist'), { code: '42P01' })
    expect(_isSchemaError(error)).toBe(true)
  })

  test('returns true for undefined_column (42703)', () => {
    const error = Object.assign(new Error('column "bar" does not exist'), { code: '42703' })
    expect(_isSchemaError(error)).toBe(true)
  })

  test('returns false for syntax error', () => {
    const error = Object.assign(new Error('syntax error'), { code: '42601' })
    expect(_isSchemaError(error)).toBe(false)
  })

  test('returns false for unique violation', () => {
    const error = Object.assign(new Error('duplicate key'), { code: '23505' })
    expect(_isSchemaError(error)).toBe(false)
  })

  test('returns false for error without code', () => {
    expect(_isSchemaError(new Error('some error'))).toBe(false)
  })

  test('returns false for non-Error values', () => {
    expect(_isSchemaError('string error')).toBe(false)
    expect(_isSchemaError(null)).toBe(false)
    expect(_isSchemaError(undefined)).toBe(false)
  })
})

describe('runMigrationOnce', () => {
  const mockMigrate = vi.fn<(user: string) => Promise<void>>()

  beforeEach(() => {
    mockMigrate.mockReset()
  })

  test('calls migrateSchema for the user', async () => {
    mockMigrate.mockResolvedValue(undefined)
    await _runMigrationOnce('testuser', mockMigrate)
    expect(mockMigrate).toHaveBeenCalledWith('testuser')
    expect(mockMigrate).toHaveBeenCalledTimes(1)
  })

  test('coalesces concurrent calls for same user', async () => {
    let resolveFirst!: () => void
    mockMigrate.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          resolveFirst = resolve
        }),
    )

    const promise1 = _runMigrationOnce('user1', mockMigrate)
    const promise2 = _runMigrationOnce('user1', mockMigrate)

    // Both should return the same promise
    expect(promise1).toBe(promise2)

    resolveFirst()
    await promise1
    await promise2

    // Only called once despite two requests
    expect(mockMigrate).toHaveBeenCalledTimes(1)
  })

  test('does not coalesce calls for different users', async () => {
    mockMigrate.mockResolvedValue(undefined)

    const promise1 = _runMigrationOnce('user1', mockMigrate)
    const promise2 = _runMigrationOnce('user2', mockMigrate)

    expect(promise1).not.toBe(promise2)

    await promise1
    await promise2

    expect(mockMigrate).toHaveBeenCalledTimes(2)
  })

  test('releases lock on failure, allowing subsequent calls', async () => {
    mockMigrate.mockRejectedValueOnce(new Error('migration failed'))

    await expect(_runMigrationOnce('failuser', mockMigrate)).rejects.toThrow('migration failed')

    // After failure, a new call should trigger a new migration attempt
    mockMigrate.mockResolvedValue(undefined)
    await _runMigrationOnce('failuser', mockMigrate)
    expect(mockMigrate).toHaveBeenCalledTimes(2)
  })
})

const mockQueryResult = <T extends QueryResultRow>(rows: T[] = []): QueryResult<T> => ({
  command: 'SELECT',
  fields: [],
  oid: 0,
  rowCount: rows.length,
  rows,
})

describe('query retry on schema error', () => {
  const makeClient = (queryFn: (...args: unknown[]) => Promise<QueryResult>) =>
    ({ end: async () => {}, query: queryFn }) as unknown as UserDb

  test('retries on schema error when called with username', async () => {
    const mockMigrate = vi.fn<(user: string) => Promise<void>>().mockResolvedValue(undefined)
    let callCount = 0
    const client = makeClient(async () => {
      callCount++
      if (callCount === 1) {
        throw Object.assign(new Error('relation "metrics" does not exist'), { code: '42P01' })
      }
      return mockQueryResult([{ id: 1 }])
    })

    _setDbForUser('retryuser', client)
    const result = await query('retryuser', 'SELECT * FROM metrics', undefined, mockMigrate)

    expect(result.rows).toEqual([{ id: 1 }])
    expect(mockMigrate).toHaveBeenCalledWith('retryuser')
    expect(callCount).toBe(2)
  })

  test('does NOT retry when called with Client directly', async () => {
    const mockMigrate = vi.fn<(user: string) => Promise<void>>()
    const client = makeClient(async () => {
      throw Object.assign(new Error('relation "metrics" does not exist'), { code: '42P01' })
    })

    await expect(query(client, 'SELECT * FROM metrics', undefined, mockMigrate)).rejects.toThrow(
      'relation "metrics" does not exist',
    )
    expect(mockMigrate).not.toHaveBeenCalled()
  })

  test('does NOT retry on non-schema errors', async () => {
    const mockMigrate = vi.fn<(user: string) => Promise<void>>()
    const client = makeClient(async () => {
      throw Object.assign(new Error('syntax error'), { code: '42601' })
    })

    _setDbForUser('syntaxuser', client)
    await expect(query('syntaxuser', 'SELECT * FROM foo', undefined, mockMigrate)).rejects.toThrow(
      'syntax error',
    )
    expect(mockMigrate).not.toHaveBeenCalled()
  })

  test('propagates error if retry also fails', async () => {
    const mockMigrate = vi.fn<(user: string) => Promise<void>>().mockResolvedValue(undefined)
    const client = makeClient(async () => {
      throw Object.assign(new Error('relation "metrics" does not exist'), { code: '42P01' })
    })

    _setDbForUser('doublefail', client)
    await expect(query('doublefail', 'SELECT * FROM metrics', undefined, mockMigrate)).rejects.toThrow(
      'relation "metrics" does not exist',
    )
    expect(mockMigrate).toHaveBeenCalledTimes(1)
  })
})

describe('closeAllUserPools', () => {
  const makePool = () => ({ connect: vi.fn(), end: vi.fn().mockResolvedValue(undefined), query: vi.fn() })

  test('ends every cached pool once and forgets them', async () => {
    const a = makePool()
    const b = makePool()
    _setDbForUser('closea', a)
    _setDbForUser('closeb', b)

    await closeAllUserPools()
    await closeAllUserPools()

    expect(a.end).toHaveBeenCalledTimes(1)
    expect(b.end).toHaveBeenCalledTimes(1)
    expect(await getDbForUser('closea')).not.toBe(a)
  })
})

describe('a user without a database', () => {
  const missingPool = () => {
    const missing = Object.assign(new Error('database does not exist'), { code: '3D000' })
    return {
      connect: vi.fn<PoolLike['connect']>(() => Promise.reject(missing)),
      end: vi.fn(async () => {}),
      on: vi.fn(),
    }
  }

  test('leaves no pool behind; the next call builds a new one', async () => {
    const pools: ReturnType<typeof missingPool>[] = []
    const makePool = vi.fn(() => {
      const pool = missingPool()
      pools.push(pool)
      return pool
    })
    const neighbour = { connect: vi.fn(), end: vi.fn(), query: vi.fn() }
    _setDbForUser('neighbour', neighbour)

    await getDbForUser('nobody', makePool)
    await expect(query('nobody', 'SELECT 1')).rejects.toSatisfy(isMissingDatabase)
    await getDbForUser('nobody', makePool)
    await expect(withUserTransaction('nobody', async () => {})).rejects.toSatisfy(isMissingDatabase)

    expect(makePool).toHaveBeenCalledTimes(2)
    for (const pool of pools) expect(pool.end).toHaveBeenCalledTimes(1)
    expect(await getDbForUser('neighbour')).toBe(neighbour)
    expect(neighbour.end).not.toHaveBeenCalled()
  })

  test('a late failure of a replaced pool leaves the new one in place', async () => {
    const old = await getDbForUser('replaced', missingPool)
    const current = { connect: vi.fn(), end: vi.fn(), query: vi.fn() }
    _setDbForUser('replaced', current)

    await expect(old.query('SELECT 1')).rejects.toSatisfy(isMissingDatabase)

    expect(await getDbForUser('replaced')).toBe(current)
  })
})

describe('password statements', () => {
  const capture = () => {
    const statements: string[] = []
    const client = {
      query: vi.fn(async (text: string) => {
        statements.push(text)
        return { rows: [] }
      }),
    }
    return { client: client as unknown as Client, statements }
  }

  test('createUserRole sends a SCRAM verifier, never the clear password', async () => {
    const { client, statements } = capture()
    await createUserRole(client, 'alice', 'clear-secret')
    expect(statements).toHaveLength(1)
    expect(statements[0]).toMatch(/^CREATE USER alice WITH PASSWORD 'SCRAM-SHA-256\$4096:[^']+'$/)
    expect(statements[0]).not.toContain('clear-secret')
  })

  test('setUserPassword sends a SCRAM verifier, never the clear password', async () => {
    const { client, statements } = capture()
    await setUserPassword(client, 'alice', "it's secret")
    expect(statements[0]).toMatch(/^ALTER USER alice WITH PASSWORD 'SCRAM-SHA-256\$4096:[^']+'$/)
    expect(statements[0]).not.toContain('secret')
  })
})
