import type { ScorecardRow } from '@aurboda/api-spec'

import { describe, expect, test, vi } from 'vitest'

import type {
  ChallengeParticipationRecord,
  ChallengeRecord,
  ChallengeSpecFields,
  ChallengeUpdatesRecord,
  saveChallengeUpdates,
} from '../db/index.ts'

import { MILESTONE_MAX_ATTEMPTS, type MilestoneRow } from './challenge-milestones.ts'
import { type ChallengeUpdatesDeps, postChallengeUpdates } from './challenge-updates.ts'

const MINUTE = 60 * 1000
const HOUR = 60 * MINUTE
const URL = 'https://host.example/u/host/abc'

const testRow = (id: string): ScorecardRow => ({
  better: 'higher',
  id,
  name: id,
  reference: { value: 100 },
  source: { metric: id, pick: 'latest', type: 'metric' },
  window_months: 12,
})

const spec: ChallengeSpecFields = {
  activity_type_id: null,
  aggregation: 'change',
  bucket_size: 'auto',
  filter_field: null,
  filter_value: null,
  measure: null,
  pattern: 'scorecard',
  scorecard: { areas: [{ id: 'all', name: 'All', rows: ['hang', 'plank'].map(testRow) }], name: 'Card' },
  source_type: 'scorecard',
  unit: 'points',
}

/** One member of one challenge, with a clock, results and a store that swaps like the database does. */
const setup = (start = '2026-03-10T10:00:00Z', tz = 'UTC') => {
  let now = new Date(start)
  const challenge = {
    challenge_url: URL,
    end_ts: new Date('2026-04-01T00:00:00Z'),
    spec,
    start_ts: new Date('2026-03-01T00:00:00Z'),
    timezone: 'UTC',
  }
  const levels: Record<string, MilestoneRow['levels']> = {}
  let record: ChallengeUpdatesRecord | null = {
    best: {},
    challenge_url: URL,
    changed_at: null,
    enabled_at: new Date(now.getTime() - MINUTE),
    failed_at: null,
    failed_attempts: 0,
    last_posted_at: null,
    pending: null,
    spec_key: null,
    stamp: null,
  }
  const posts: { at: string; message: string }[] = []
  const post = vi.fn(async (_user: string, _url: string, message: string) => {
    posts.push({ at: now.toISOString(), message })
    return true
  })
  const rowsOf = vi.fn(async () => ({
    rows: Object.entries(levels).map(([id, of]) => ({ id, levels: of, step: 1 })),
    total: 0,
  }))
  const save: typeof saveChallengeUpdates = async (_user, read, next) => {
    if (
      !record ||
      record.enabled_at.getTime() !== read.enabled_at.getTime() ||
      record.last_posted_at?.getTime() !== read.last_posted_at?.getTime()
    ) {
      return false
    }
    record = { ...record, ...next }
    return true
  }
  const deps: ChallengeUpdatesDeps = {
    getTimezone: async () => tz,
    listEnabled: async () => (record ? [{ ...record }] : []),
    listHosted: async () => [],
    listJoined: async (_user, { endedAfter, startedBefore }) =>
      challenge.end_ts > endedAfter && challenge.start_ts <= startedBefore
        ? [challenge as unknown as ChallengeParticipationRecord]
        : [],
    now: () => now,
    post,
    rowsOf,
    save,
    stampOf: async () => JSON.stringify(levels),
    webHost: 'https://host.example',
  }
  const run = () => postChallengeUpdates(deps, 'maja')
  return {
    at: (time: string) => {
      now = new Date(time)
    },
    challenge,
    deps,
    /** A result `hoursAgo`, on a start of 50 unless there is one. */
    measure: (id: string, value: number, hoursAgo = 0) => {
      levels[id] = [
        ...(levels[id] ?? [{ at: challenge.start_ts, value: 50 }]),
        { at: new Date(now.getTime() - hoursAgo * HOUR), value },
      ].toSorted((a, b) => a.at.getTime() - b.at.getTime())
    },
    pass: (ms: number) => {
      now = new Date(now.getTime() + ms)
    },
    post,
    posts,
    record: () => record,
    remove: (id: string) => {
      levels[id] = levels[id].slice(0, -1)
    },
    rowsOf,
    run,
    switchOff: () => {
      record = null
    },
    /** Runs every five minutes for a time, as the sweep does. */
    sweep: async (ms: number) => {
      for (let passed = 0; passed < ms; passed += 5 * MINUTE) {
        now = new Date(now.getTime() + 5 * MINUTE)
        await run()
      }
    },
  }
}

const started = async (...args: Parameters<typeof setup>) => {
  const s = setup(...args)
  s.measure('hang', 60, 100)
  s.measure('plank', 60, 100)
  await s.run()
  s.pass(5 * MINUTE)
  return s
}

describe('postChallengeUpdates', () => {
  test('reads nothing when it is switched on in no challenge', async () => {
    const s = setup()
    const listJoined = vi.fn(s.deps.listJoined)
    await postChallengeUpdates({ ...s.deps, listEnabled: async () => [], listJoined }, 'maja')
    expect(listJoined).not.toHaveBeenCalled()
  })

  test('two tests of one session make one post', async () => {
    const s = await started()
    s.measure('hang', 84)
    await s.sweep(15 * MINUTE)
    s.measure('plank', 68)
    await s.sweep(20 * MINUTE)
    expect(s.posts).toEqual([])
    await s.sweep(3 * HOUR)
    expect(s.posts.map(({ message }) => message)).toEqual([
      'Improved hang from 60 to 84 points (+24) and plank from 60 to 68 points (+8).',
    ])
    expect(s.record()?.best).toEqual({ hang: 84, plank: 68 })
  })

  test('a value that goes up and down again and again is posted once', async () => {
    const s = await started()
    for (const value of [65, 60, 65, 60, 65]) {
      s.measure('hang', value)
      await s.sweep(24 * HOUR)
    }
    expect(s.posts.map(({ message }) => message)).toEqual(['Improved hang from 60 to 65 points (+5).'])
  })

  test('results from last year that are imported post nothing, now or with the next result', async () => {
    const s = await started()
    s.measure('hang', 90, 365 * 24)
    s.measure('hang', 95, 60)
    await s.sweep(2 * HOUR)
    expect(s.posts).toEqual([])
    expect(s.record()).toMatchObject({ best: { hang: 95 }, pending: null })
    s.measure('hang', 94)
    await s.sweep(2 * HOUR)
    expect(s.posts).toEqual([])
  })

  test('a mistake that is corrected within the wait posts nothing', async () => {
    const s = await started()
    s.measure('hang', 600)
    await s.sweep(15 * MINUTE)
    s.remove('hang')
    await s.sweep(3 * HOUR)
    expect(s.posts).toEqual([])
    expect(s.record()).toMatchObject({ best: { hang: 60 }, changed_at: null, pending: null })
  })

  test('a mistake that is corrected to a smaller gain waits again and posts that', async () => {
    const s = await started()
    s.measure('hang', 600)
    await s.sweep(15 * MINUTE)
    s.remove('hang')
    s.measure('hang', 66)
    await s.sweep(20 * MINUTE)
    expect(s.posts).toEqual([])
    await s.sweep(5 * MINUTE)
    expect(s.posts.map(({ message }) => message)).toEqual(['Improved hang from 60 to 66 points (+6).'])
  })

  test('two runs at once post once', async () => {
    const s = await started()
    s.measure('hang', 80)
    await s.run()
    s.pass(30 * MINUTE)
    await Promise.all([s.run(), s.run(), s.run()])
    expect(s.posts).toHaveLength(1)
  })

  test('the values are not computed when nothing changed and nothing is due', async () => {
    const s = await started()
    const { calls } = s.rowsOf.mock
    const before = calls.length
    await s.sweep(HOUR)
    expect(calls.length).toBe(before)
  })

  test('at most one post a day, by the days of the user, and the next one in the morning', async () => {
    const s = await started('2026-03-10T10:00:00Z', 'Europe/Stockholm')
    s.measure('hang', 80)
    await s.sweep(HOUR)
    s.measure('plank', 80)
    await s.sweep(24 * HOUR)
    expect(s.posts).toEqual([
      { at: '2026-03-10T10:30:00.000Z', message: 'Improved hang from 60 to 80 points (+20).' },
      { at: '2026-03-11T07:00:00.000Z', message: 'Improved plank from 60 to 80 points (+20).' },
    ])
  })

  test('an improvement of the next day does not wait for the morning', async () => {
    const s = await started('2026-03-10T10:00:00Z', 'Europe/Stockholm')
    s.measure('hang', 80)
    await s.sweep(HOUR)
    s.at('2026-03-10T23:30:00Z')
    s.measure('plank', 80)
    await s.sweep(HOUR)
    expect(s.posts.map(({ at }) => at)).toEqual(['2026-03-10T10:30:00.000Z', '2026-03-10T23:55:00.000Z'])
  })

  test('a set logged after the post in a session that began before it is in the next one', async () => {
    const s = await started()
    s.measure('hang', 80)
    await s.sweep(40 * MINUTE)
    expect(s.posts).toHaveLength(1)
    s.measure('plank', 75, 40 / 60)
    await s.sweep(24 * HOUR)
    expect(s.posts.map(({ message }) => message)).toEqual([
      'Improved hang from 60 to 80 points (+20).',
      'Improved plank from 60 to 75 points (+15).',
    ])
  })

  test('a result logged between switching on and the first look is posted', async () => {
    const s = setup()
    s.measure('hang', 60, 100)
    s.measure('plank', 70, 1)
    s.measure('hang', 80)
    await s.sweep(HOUR)
    expect(s.posts.map(({ message }) => message)).toEqual(['Improved hang from 60 to 80 points (+20).'])
    expect(s.record()?.best).toEqual({ hang: 80, plank: 70 })
  })

  test('a value dated earlier on the day of switching on is posted when it comes after it', async () => {
    const s = await started('2026-03-10T15:00:00Z')
    s.at('2026-03-10T19:00:00Z')
    s.measure('hang', 80, 7)
    await s.sweep(HOUR)
    expect(s.posts.map(({ message }) => message)).toEqual(['Improved hang from 60 to 80 points (+20).'])
  })

  test('a host that does not answer is asked again in an hour, and hears of it once', async () => {
    const s = await started()
    s.post.mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce(false)
    vi.spyOn(console, 'error').mockImplementationOnce(() => {})
    s.measure('hang', 80)
    await s.sweep(25 * MINUTE)
    expect(s.post).toHaveBeenCalledTimes(1)
    expect(s.record()).toMatchObject({ best: { hang: 60 }, failed_attempts: 1, last_posted_at: null })
    await s.sweep(55 * MINUTE)
    expect(s.post).toHaveBeenCalledTimes(1)
    await s.sweep(5 * MINUTE)
    expect(s.post).toHaveBeenCalledTimes(2)
    await s.sweep(6 * HOUR)
    expect(s.post).toHaveBeenCalledTimes(3)
    expect(s.posts).toHaveLength(1)
    expect(s.record()).toMatchObject({ best: { hang: 80 }, failed_at: null, failed_attempts: 0 })
  })

  test('gives up after a day of failures, and starts over with the next improvement', async () => {
    const s = await started()
    s.post.mockResolvedValue(false)
    s.measure('hang', 80)
    await s.sweep(40 * HOUR)
    expect(s.post).toHaveBeenCalledTimes(MILESTONE_MAX_ATTEMPTS)
    expect(s.record()).toMatchObject({ best: { hang: 80 }, last_posted_at: null, pending: null })
    s.measure('hang', 90)
    await s.sweep(HOUR)
    expect(s.post).toHaveBeenCalledTimes(MILESTONE_MAX_ATTEMPTS + 1)
  })

  test('posts nothing when it is switched off while it waits, or between the look and the post', async () => {
    const s = await started()
    s.measure('hang', 80)
    await s.run()
    s.pass(30 * MINUTE)
    s.rowsOf.mockImplementationOnce(async () => {
      s.switchOff()
      return {
        rows: [
          {
            id: 'hang',
            levels: [
              { at: s.challenge.start_ts, value: 50 },
              { at: new Date('2026-03-10T10:05:00Z'), value: 80 },
            ],
            step: 1,
          },
        ],
        total: 0,
      }
    })
    await s.run()
    expect(s.rowsOf).toHaveBeenCalledTimes(3)
    expect(s.post).not.toHaveBeenCalled()
  })

  test('another scoring or start sets the best anew', async () => {
    const s = await started()
    s.measure('hang', 80)
    s.challenge.start_ts = new Date('2026-02-01T00:00:00Z')
    await s.sweep(2 * HOUR)
    expect(s.posts).toEqual([])
    expect(s.record()?.best).toEqual({ hang: 80, plank: 60 })
  })

  test('a result from just before the end is still posted, and nothing later', async () => {
    const s = await started('2026-03-31T23:40:00Z')
    s.measure('hang', 80)
    await s.sweep(HOUR)
    expect(s.posts.map(({ at }) => at)).toEqual(['2026-04-01T00:10:00.000Z'])

    for (const [synced, posts] of [
      ['2026-04-01T11:00:00Z', 1],
      ['2026-04-01T12:00:00Z', 0],
    ] as const) {
      const late = await started('2026-03-31T20:00:00Z')
      late.at(synced)
      late.measure('hang', 80, 13)
      await late.sweep(2 * HOUR)
      expect(late.posts).toHaveLength(posts)
    }
  })

  test('what the limit of a day held back on the last evening is posted the morning after the end', async () => {
    const s = await started('2026-03-31T18:00:00Z')
    s.measure('hang', 80)
    await s.sweep(2 * HOUR)
    s.measure('plank', 75)
    await s.sweep(24 * HOUR)
    expect(s.posts).toEqual([
      { at: '2026-03-31T18:30:00.000Z', message: 'Improved hang from 60 to 80 points (+20).' },
      { at: '2026-04-01T08:00:00.000Z', message: 'Improved plank from 60 to 75 points (+15).' },
    ])
  })

  test('one hosted challenge that fails does not stop the others, and is told', async () => {
    const s = await started()
    const broken = { ...s.challenge, slug: 'broken' } as unknown as ChallengeRecord
    s.measure('hang', 80)
    s.pass(30 * MINUTE)
    const enabled = await s.deps.listEnabled('host')
    const deps: ChallengeUpdatesDeps = {
      ...s.deps,
      listEnabled: async () => [
        { ...enabled[0], challenge_url: 'https://host.example/u/maja/broken' },
        ...enabled,
      ],
      listHosted: async () => [broken],
      stampOf: async (user, challenge, now) => {
        if (challenge.challenge_url.endsWith('broken')) throw new Error('no such metric')
        return s.deps.stampOf(user, challenge, now)
      },
    }
    await expect(postChallengeUpdates(deps, 'maja')).rejects.toThrow('no such metric')
    expect(s.record()?.pending).toEqual({ hang: 80 })
  })
})
