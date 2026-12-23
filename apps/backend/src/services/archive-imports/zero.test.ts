import { gzipSync } from 'node:zlib'
import { describe, expect, test } from 'vitest'

import { fakeArchiveImport } from '../../test/fake-archive-import-deps.ts'
import {
  checkArchiveImportPaths,
  completeArchiveImport,
  importArchiveFile,
  startArchiveImport,
} from './index.ts'
import { MAX_FIRESTORE_BYTES } from './zero.ts'

const USER = 'alice'
const PATH = 'data/zero-fasting-data_0000/firestore.json'

const fast = (id: string, start: string, end: string, hours = 16) => ({
  end: end.replace(/:\d\dZ$/, ':00Z'),
  endWithSeconds: end,
  goal: { accentColorHex: '#000000', goalId: 'g', hours, name: 'Made up', usesSunset: false },
  id,
  isEnded: true,
  start,
  startTimeZone: 'Europe/Stockholm',
})

const FIRESTORE = JSON.stringify([
  fast('00000000-0000-4000-8000-00000000000a', '2024-03-05T18:30:00Z', '2024-03-06T10:30:42Z'),
  fast('00000000-0000-4000-8000-00000000000b', '2024-06-01T20:00:00Z', '2024-06-03T08:00:05Z', 36),
  {
    end: null,
    endWithSeconds: null,
    goal: { hours: 16 },
    id: '00000000-0000-4000-8000-00000000000c',
    isEnded: false,
    start: '2024-12-01T18:00:00Z',
    startTimeZone: 'Europe/Stockholm',
  },
  { end: '2024-03-06T12:00:00Z', id: 'meal-1', isEnded: true, start: '2024-03-06T11:30:00Z' },
])

const base64 = (text: string) => Buffer.from(text).toString('base64')

const unwrap = <T>(result: { ok: true; value: T } | { ok: false; error: string }): T => {
  if (!result.ok) throw new Error(result.error)
  return result.value
}

const start = async (fake = fakeArchiveImport()) => {
  const run = await startArchiveImport(USER, 'zero', fake.deps)
  const send = async (path: string, content: string) =>
    unwrap(await importArchiveFile(USER, run.id, { content_base64: base64(content), path }, fake.deps))
  const check = async (paths: string[]) =>
    unwrap(await checkArchiveImportPaths(USER, run.id, paths, fake.deps))
  const complete = async () => unwrap(await completeArchiveImport(USER, run.id, fake.deps))
  return { check, complete, fake, run, send }
}

describe('Zero import', () => {
  test('asks for firestore.json only, and completes without an index', async () => {
    const { check, complete } = await start()

    expect(await check([PATH])).toEqual({ needed: [PATH] })
    expect(await complete()).toMatchObject({ counts: { indexed: 0 }, status: 'completed' })
  })

  test('stores each ended fast as a fasting with its exact times, once per run and once across runs', async () => {
    const fake = fakeArchiveImport()
    const first = await start(fake)

    expect(await first.send(PATH, FIRESTORE)).toMatchObject({
      message: '2 fasts imported, 0 already in Aurboda; 1 ongoing fasts left out',
      outcome: 'imported',
    })
    expect(fake.activities).toEqual([
      expect.objectContaining({
        activity_type: 'fasting',
        data: { goal_hours: 16, kind: 'intermittent' },
        end_time: new Date('2024-03-06T10:30:42Z'),
        external_id: 'zero-fast-00000000-0000-4000-8000-00000000000a',
        source: 'zero',
        start_time: new Date('2024-03-05T18:30:00Z'),
        title: 'Fasting',
      }),
      expect.objectContaining({
        data: { goal_hours: 36, kind: 'extended' },
        end_time: new Date('2024-06-03T08:00:05Z'),
        external_id: 'zero-fast-00000000-0000-4000-8000-00000000000b',
        start_time: new Date('2024-06-01T20:00:00Z'),
      }),
    ])
    expect(fake.mutated).toEqual([
      {
        end: new Date('2024-06-03T08:00:05Z'),
        start: new Date('2024-03-05T18:30:00Z'),
        type: '*',
        user: USER,
      },
    ])

    expect(await first.send(PATH, FIRESTORE)).toMatchObject({ outcome: 'imported' })
    expect(fake.activities).toHaveLength(2)

    const second = await start(fake)
    expect(await second.send(PATH, FIRESTORE)).toMatchObject({
      message: '0 fasts imported, 2 already in Aurboda; 1 ongoing fasts left out',
      outcome: 'duplicate',
    })
    expect(fake.activities).toHaveLength(2)
  })

  test('leaves a fast Aurboda has from another source, or deleted here', async () => {
    const fake = fakeArchiveImport()
    fake.activities.push({
      activity_type: 'fasting',
      end_time: new Date('2024-03-06T10:31:00Z'),
      id: 'manual-1',
      source: 'manual',
      start_time: new Date('2024-03-05T18:30:20Z'),
    })
    fake.states.set('zero-fast-00000000-0000-4000-8000-00000000000b', 'deleted')
    const { send } = await start(fake)

    expect(await send(PATH, FIRESTORE)).toMatchObject({
      message: '0 fasts imported, 1 already in Aurboda; 1 deleted in Aurboda; 1 ongoing fasts left out',
      outcome: 'duplicate',
    })
    expect(fake.activities.map((a) => a.source)).toEqual(['manual'])
    expect(fake.mutated).toEqual([])
  })

  test('skips a file that is not an array or holds no fasts, and fails one that is not JSON', async () => {
    const { send } = await start()

    expect(await send('a/firestore.json', '{"users": []}')).toMatchObject({
      message: 'No fasts; nothing in the file looks like a fast, so Zero may have changed its export',
      outcome: 'skipped',
    })
    expect(await send('b/firestore.json', '[{"weight": 80}]')).toMatchObject({
      message: 'No fasts; nothing in the file looks like a fast, so Zero may have changed its export',
      outcome: 'skipped',
    })
    expect(await send('c/firestore.json', 'not json')).toMatchObject({ outcome: 'failed' })
  })

  test('fails a file over 64 MB unread', async () => {
    const { fake, run } = await start()
    const content_base64 = gzipSync(Buffer.alloc(MAX_FIRESTORE_BYTES + 1)).toString('base64')

    expect(
      unwrap(
        await importArchiveFile(USER, run.id, { content_base64, encoding: 'gzip', path: PATH }, fake.deps),
      ),
    ).toMatchObject({ message: 'firestore.json is larger than 64 MB', outcome: 'failed' })
  })

  test('fails the file when the fasting type cannot be landed', async () => {
    const fake = fakeArchiveImport()
    fake.knownTypes.delete('fasting')
    const { send } = await start(fake)

    expect(await send(PATH, FIRESTORE)).toMatchObject({
      message: 'Aurboda has no fasting activity type',
      outcome: 'failed',
    })
    expect(fake.activities).toEqual([])
  })
})
