import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { insertActivity, landCatalogActivityType } from '../../db/index.ts'
import {
  cleanTestDb,
  getTestDbClient,
  getTestUser,
  startTestDb,
  stopTestDb,
} from '../../test/db-test-helper.ts'
import {
  completeArchiveImport,
  defaultArchiveImportDeps,
  importArchiveFile,
  startArchiveImport,
} from './index.ts'

const CONTAINER_TIMEOUT = 120_000
const PATH = 'data/zero-fasting-data_0000/firestore.json'

const fast = (id: string, start: string, end: string, hours: number) => ({
  end: end.replace(/:\d\dZ$/, ':00Z'),
  endWithSeconds: end,
  goal: { accentColorHex: '#000000', goalId: 'g', hours, name: 'Made up', usesSunset: false },
  id,
  isEnded: true,
  start,
  startTimeZone: 'Europe/Stockholm',
})

const FIRESTORE = JSON.stringify([
  fast('00000000-0000-4000-8000-0000000000a1', '2024-03-05T18:30:00Z', '2024-03-06T10:30:42Z', 16),
  fast('00000000-0000-4000-8000-0000000000a2', '2024-06-01T20:00:00.500Z', '2024-06-03T08:00:05Z', 36),
  fast('00000000-0000-4000-8000-0000000000a3', '2024-07-10T19:00:00Z', '2024-07-11T11:00:10Z', 16),
  {
    end: null,
    endWithSeconds: null,
    goal: { hours: 16 },
    id: '00000000-0000-4000-8000-0000000000a4',
    isEnded: false,
    start: '2024-12-01T18:00:00Z',
    startTimeZone: 'Europe/Stockholm',
  },
])

const unwrap = <T>(result: { ok: true; value: T } | { ok: false; error: string }): T => {
  if (!result.ok) throw new Error(result.error)
  return result.value
}

const fasts = async () =>
  (
    await getTestDbClient().query<{
      source: string
      external_id: string | null
      start_time: Date
      end_time: Date
      data: Record<string, unknown> | null
    }>(
      `SELECT source, external_id, start_time, end_time, data FROM activities
        WHERE activity_type = 'fasting' AND deleted_at IS NULL ORDER BY start_time`,
    )
  ).rows

describe('Zero import through the database', () => {
  const user = getTestUser()
  const deps = defaultArchiveImportDeps({})

  const runImport = async () => {
    const run = await startArchiveImport(user, 'zero', deps)
    const result = unwrap(
      await importArchiveFile(
        user,
        run.id,
        { content_base64: Buffer.from(FIRESTORE).toString('base64'), path: PATH },
        deps,
      ),
    )
    return {
      completed: unwrap(await completeArchiveImport(user, run.id, deps)),
      outcome: { message: result.message, outcome: result.outcome },
    }
  }

  beforeAll(async () => {
    await startTestDb()
    await cleanTestDb()
    await landCatalogActivityType(user, 'fasting')
    await insertActivity(user, {
      activity_type: 'fasting',
      end_time: new Date('2024-07-11T11:00:30Z'),
      external_id: 'manual-fast-1',
      source: 'manual',
      start_time: new Date('2024-07-10T19:00:20Z'),
    })
  }, CONTAINER_TIMEOUT)

  afterAll(async () => {
    await stopTestDb()
  })

  test('stores each ended fast with its exact times, and a second run finds them', async () => {
    const first = await runImport()

    expect(first.outcome).toEqual({
      message: '2 fasts imported, 1 already in Aurboda; 1 ongoing fasts left out',
      outcome: 'imported',
    })
    expect(first.completed).toMatchObject({
      counts: { duplicate: 0, failed: 0, imported: 1, indexed: 0, skipped: 0 },
      status: 'completed',
    })
    expect(await fasts()).toEqual([
      {
        data: { goal_hours: 16, kind: 'intermittent' },
        end_time: new Date('2024-03-06T10:30:42Z'),
        external_id: 'zero-fast-00000000-0000-4000-8000-0000000000a1',
        source: 'zero',
        start_time: new Date('2024-03-05T18:30:00Z'),
      },
      {
        data: { goal_hours: 36, kind: 'extended' },
        end_time: new Date('2024-06-03T08:00:05Z'),
        external_id: 'zero-fast-00000000-0000-4000-8000-0000000000a2',
        source: 'zero',
        start_time: new Date('2024-06-01T20:00:00.500Z'),
      },
      expect.objectContaining({ external_id: 'manual-fast-1', source: 'manual' }),
    ])

    await getTestDbClient().query(
      `UPDATE activities SET deleted_at = now() WHERE external_id = 'zero-fast-00000000-0000-4000-8000-0000000000a2'`,
    )

    const second = await runImport()
    expect(second.outcome).toEqual({
      message: '0 fasts imported, 2 already in Aurboda; 1 deleted in Aurboda; 1 ongoing fasts left out',
      outcome: 'duplicate',
    })
    expect(second.completed).toMatchObject({ counts: { duplicate: 1, imported: 0 }, status: 'completed' })
    expect(await fasts()).toHaveLength(2)
  })
})
