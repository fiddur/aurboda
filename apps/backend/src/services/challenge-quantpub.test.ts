import {
  quantChallengeDocumentSchema,
  quantChallengeEntrySchema,
  quantStandingsSchema,
  scorecardDefinitionSchema,
} from '@aurboda/api-spec'
import { describe, expect, test } from 'vitest'

import type {
  ChallengeMemberRecord,
  ChallengeParticipationRecord,
  ChallengeRecord,
  ChallengeSpecFields,
} from '../db/index.ts'

import {
  bucketsToSamples,
  buildChallengeDocument,
  buildChallengeListItem,
  buildEntryDocument,
  buildStandingsDocument,
  entryToMemberData,
  fromQuantBucket,
  quantMetricForSpec,
  samplesToBuckets,
  scoringFromWire,
  scoringsKnownTo,
  toQuantBucket,
  toWireScoring,
} from './challenge-quantpub.ts'

const stepsSpec: ChallengeSpecFields = {
  activity_type_id: null,
  aggregation: 'sum',
  bucket_size: 'auto',
  filter_field: null,
  filter_value: null,
  measure: null,
  pattern: 'steps',
  scorecard: null,
  source_type: 'metric',
  unit: 'steps',
}

const bestSetSpec: ChallengeSpecFields = {
  ...stepsSpec,
  aggregation: 'max',
  filter_field: 'sets.exercise',
  filter_value: 'Push-ups',
  measure: 'max_reps',
  pattern: 'strength_training',
  scorecard: null,
  source_type: 'activity_type',
  unit: 'reps',
}

const improvementSpec: ChallengeSpecFields = {
  ...stepsSpec,
  aggregation: 'pct_change',
  pattern: 'strength_score',
  unit: '%',
}

const START = new Date('2026-10-31T23:00:00Z')
const END = new Date('2026-11-30T23:00:00Z')

const challenge = (overrides: Partial<ChallengeRecord> = {}): ChallengeRecord => ({
  announce_winner: true,
  banner_updated_at: null,
  created_at: START,
  end_ts: END,
  id: 'c1',
  is_public: true,
  join_token: 'jt',
  name: 'November steps',
  result_published_at: null,
  slug: 'nov',
  spec: stepsSpec,
  start_ts: START,
  timezone: 'Europe/Stockholm',
  updated_at: START,
  ...overrides,
})

const member = (overrides: Partial<ChallengeMemberRecord>): ChallengeMemberRecord => ({
  actor: null,
  actor_verified_at: null,
  cache_stamp: null,
  cached_baseline: null,
  cached_breakdown: null,
  cached_buckets: null,
  cached_current: null,
  cached_total: null,
  challenge_id: 'c1',
  data_endpoint_url: null,
  data_last_updated: null,
  display_name: 'm',
  id: 'm',
  identity_base_url: 'https://x/u/m',
  joined_at: START,
  kind: 'remote',
  last_error: null,
  last_fetched_at: null,
  local_user: null,
  status: 'active',
  ...overrides,
})

const ctx = {
  apiBaseUrl: 'https://qs.example/api',
  now: new Date('2026-11-03T20:45:12Z'),
  username: 'freja',
  webHost: 'https://qs.example',
}

describe('quantMetricForSpec', () => {
  test('a built-in metric with a RECOMMENDED key gets the bare key and canonical unit', () => {
    expect(quantMetricForSpec(stepsSpec)).toEqual({ factor: 1, key: 'steps', unit: '1' })
    expect(quantMetricForSpec({ ...stepsSpec, pattern: 'distance', unit: 'km' })).toEqual({
      factor: 1,
      key: 'distance',
      unit: 'm',
    })
    expect(quantMetricForSpec({ ...stepsSpec, pattern: 'sleep_score', unit: 'score' })).toEqual({
      factor: 1,
      key: 'sleepScore',
      unit: '1',
    })
  })

  test('any other metric is an aurboda extension key in the spec unit', () => {
    expect(quantMetricForSpec({ ...stepsSpec, pattern: 'calories_active', unit: 'kcal' })).toEqual({
      factor: 1,
      key: 'aurboda:caloriesActive',
      unit: 'kcal',
    })
  })

  test('an activity type is its duration, or its measure', () => {
    const hours = { ...stepsSpec, pattern: 'running', source_type: 'activity_type' as const, unit: 'hours' }
    expect(quantMetricForSpec(hours)).toEqual({ factor: 1, key: 'aurboda:activityDuration', unit: 'hours' })
    expect(quantMetricForSpec(bestSetSpec)).toEqual({ factor: 1, key: 'aurboda:maxReps', unit: 'reps' })
  })
})

describe('scoring', () => {
  test('an improvement is percentChange on the wire, the others keep their name', () => {
    expect((['sum', 'count', 'max', 'pct_change'] as const).map(toWireScoring)).toEqual([
      'sum',
      'count',
      'max',
      'percentChange',
    ])
    expect((['sum', 'count', 'max', 'percentChange'] as const).map(scoringFromWire)).toEqual([
      'sum',
      'count',
      'max',
      'pct_change',
    ])
  })

  test('an improvement is listed only for a reader that names it', () => {
    const listed = (scoring?: string) => [stepsSpec, improvementSpec].filter(scoringsKnownTo(scoring)).length
    expect(listed()).toBe(1)
    expect(listed('sum,count,max')).toBe(1)
    expect(listed('sum, percentChange')).toBe(2)
    expect(listed('sum,count,max,percentChange')).toBe(2)
  })
})

describe('bucket sizes', () => {
  test('map to the FEP grammar, a week and a month as days', () => {
    expect(['5m', '15m', '1h', '1d', '1w', '1M'].map((s) => toQuantBucket(s as '1d'))).toEqual([
      '5m',
      '15m',
      '1h',
      '1d',
      '7d',
      '30d',
    ])
  })

  test('parse back, unknown widths as null', () => {
    expect(fromQuantBucket('7d')).toBe('1w')
    expect(fromQuantBucket('30d')).toBe('1M')
    expect(fromQuantBucket('1h')).toBe('1h')
    expect(fromQuantBucket('2d')).toBeNull()
  })
})

describe('buckets and samples', () => {
  test('a day sample sits at the local midnight, a 25-hour DST day included', () => {
    const start = new Date('2026-10-23T22:00:00Z')
    const buckets = [
      { bucket_start: '2026-10-24T00:00:00+02:00', value: 100 },
      { bucket_start: '2026-10-25T00:00:00+02:00', value: 200 },
      { bucket_start: '2026-10-26T00:00:00+01:00', value: 300 },
    ]
    const samples = bucketsToSamples(buckets, start, 1, 'sum')
    expect(samples).toEqual([
      { count: 1, offset: 0, sum: 100 },
      { count: 1, offset: 86_400, sum: 200 },
      { count: 1, offset: 86_400 + 25 * 3600, sum: 300 },
    ])
    expect(samplesToBuckets(samples, start, 1, 'sum')).toEqual([
      { bucket_start: '2026-10-23T22:00:00.000Z', value: 100 },
      { bucket_start: '2026-10-24T22:00:00.000Z', value: 200 },
      { bucket_start: '2026-10-25T23:00:00.000Z', value: 300 },
    ])
  })

  test('apply the factor both ways and carry max for max scoring', () => {
    const samples = bucketsToSamples([{ bucket_start: '2026-10-31T23:00:00Z', value: 2 }], START, 1000, 'max')
    expect(samples).toEqual([{ count: 1, max: 2000, offset: 0, sum: 2000 }])
    expect(samplesToBuckets([{ max: 2000, offset: 60 }], START, 1000, 'max')).toEqual([
      { bucket_start: '2026-10-31T23:01:00.000Z', value: 2 },
    ])
  })

  test('a week bucket starting on the Monday before the start keeps its negative offset', () => {
    const buckets = [
      { bucket_start: '2026-10-26T00:00:00.000Z', value: 5 },
      { bucket_start: '2026-11-02T00:00:00.000Z', value: 7 },
    ]
    const samples = bucketsToSamples(buckets, START, 1, 'sum')
    expect(samples[0].offset).toBe(-(5 * 86_400 + 23 * 3600))
    expect(samplesToBuckets(samples, START, 1, 'sum')).toEqual(buckets)
  })
})

const participation: ChallengeParticipationRecord = {
  challenge_url: 'https://qs.example/u/freja/nov',
  created_at: START,
  data_token: 'tok',
  end_ts: END,
  host_checked_at: null,
  challenge_object_uri: null,
  host_actor_uri: null,
  thread_attendees: [],
  thread_audiences: [],
  thread_synced_at: null,
  thread_url: null,
  host_identity: 'https://qs.example/u/freja',
  id: 'p1',
  name: 'November steps',
  protocol: null,
  spec: stepsSpec,
  start_ts: START,
  status: 'active',
  timezone: 'Europe/Stockholm',
}

describe('entries', () => {
  test('a member entry echoes the metric and scoring, with day samples', () => {
    const entry = buildEntryDocument(participation, {
      buckets: [{ bucket_start: '2026-11-01T23:00:00.000Z', value: 8412 }],
      last_updated: '2026-11-02T20:40:00.000Z',
      total: 8412,
    })
    expect(quantChallengeEntrySchema.parse(entry)).toEqual(entry)
    expect(entry).toEqual({
      challenge: 'https://qs.example/u/freja/nov',
      kind: 'challengeEntry',
      lastUpdated: '2026-11-02T20:40:00.000Z',
      metric: 'steps',
      scoring: 'sum',
      series: {
        bucket: '1d',
        metric: 'steps',
        samples: [{ count: 1, offset: 86_400, sum: 8412 }],
        unit: '1',
      },
      total: 8412,
      unit: '1',
    })
  })

  test('a measure entry carries the vendor echo, which converts back to the data response', () => {
    const entry = buildEntryDocument(
      { ...participation, spec: bestSetSpec },
      { buckets: [], last_updated: null, total: 30 },
    )
    expect(entry.aurboda).toEqual({
      aggregation: 'max',
      filterField: 'sets.exercise',
      filterValue: 'Push-ups',
      measure: 'max_reps',
    })
    expect(entryToMemberData(entry, { spec: bestSetSpec, start_ts: START })).toEqual({
      aggregation: 'max',
      buckets: [],
      filter_field: 'sets.exercise',
      filter_value: 'Push-ups',
      last_updated: null,
      measure: 'max_reps',
      success: true,
      total: 30,
    })
  })

  test('an improvement entry carries the change in points with the start and current value, both ways', () => {
    const series = {
      baseline: 62,
      buckets: [
        { bucket_start: '2026-11-01T23:00:00.000Z', value: 4.84 },
        { bucket_start: '2026-11-02T23:00:00.000Z', value: -1.61 },
      ],
      current: 64,
      last_updated: null,
      total: 3.23,
    }
    const entry = buildEntryDocument({ ...participation, spec: improvementSpec }, series)
    expect(quantChallengeEntrySchema.parse(entry)).toEqual(entry)
    expect(entry).toMatchObject({
      baseline: 62,
      current: 64,
      metric: 'aurboda:strengthScore',
      scoring: 'percentChange',
      series: {
        samples: [
          { count: 1, offset: 86_400, sum: 4.84 },
          { count: 1, offset: 172_800, sum: -1.61 },
        ],
      },
      total: 3.23,
      unit: '%',
    })
    expect(entryToMemberData(entry, { spec: improvementSpec, start_ts: START })).toEqual({
      aggregation: 'pct_change',
      baseline: 62,
      buckets: series.buckets,
      current: 64,
      last_updated: null,
      success: true,
      total: 3.23,
    })
  })

  test('an improvement entry without a start value says so', () => {
    const entry = buildEntryDocument(
      { ...participation, spec: improvementSpec },
      { baseline: null, buckets: [], current: null, last_updated: null, total: 0 },
    )
    expect(entry).toMatchObject({ baseline: null, current: null, total: 0 })
    expect(entryToMemberData(entry, { spec: improvementSpec, start_ts: START })).toMatchObject({
      baseline: null,
      current: null,
    })
  })

  test('a third-party entry converts: samples to buckets, no total left for standings to compute', () => {
    const data = entryToMemberData(
      {
        challenge: 'https://qs.example/u/freja/nov',
        kind: 'challengeEntry',
        metric: 'steps',
        scoring: 'sum',
        series: { bucket: '1d', metric: 'steps', samples: [{ offset: 0, sum: 10 }] },
      },
      { spec: stepsSpec, start_ts: START },
    )
    expect(data).toEqual({
      aggregation: 'sum',
      buckets: [{ bucket_start: START.toISOString(), value: 10 }],
      last_updated: null,
      success: true,
    })
  })

  test('an unknown measure in the vendor block is not echoed', () => {
    const data = entryToMemberData(
      {
        aurboda: { aggregation: 'max', measure: 'max_distance' },
        challenge: 'x',
        kind: 'challengeEntry',
        metric: 'aurboda:maxReps',
        scoring: 'max',
      },
      { spec: bestSetSpec, start_ts: START },
    )
    expect(data).not.toHaveProperty('measure')
  })
})

describe('an assessment on the wire', () => {
  const card = scorecardDefinitionSchema.parse({
    areas: [
      {
        id: 'a',
        name: 'A',
        rows: [
          {
            id: 'vo2',
            name: 'VO2 max',
            reference: { value: 50 },
            source: { metric: 'vo2_max', type: 'metric' },
          },
        ],
      },
    ],
    name: 'Card',
  })
  const spec: ChallengeSpecFields = {
    ...stepsSpec,
    aggregation: 'change',
    pattern: 'scorecard',
    scorecard: card,
    source_type: 'scorecard',
    unit: 'points',
  }
  const breakdown = [{ baseline: 80, current: 90, id: 'vo2' }]

  test('the entry carries the change, the breakdown and how it was scored, both ways', () => {
    const entry = buildEntryDocument(
      { ...participation, spec },
      { baseline: 80, breakdown, buckets: [], current: 90, last_updated: null, total: 10 },
    )
    expect(quantChallengeEntrySchema.parse(entry)).toEqual(entry)
    expect(entry).toMatchObject({
      aurboda: { aggregation: 'change', breakdown, sourceType: 'scorecard' },
      metric: 'aurboda:scorecard',
      scoring: 'change',
      unit: 'points',
    })
    expect(entryToMemberData(entry, { spec, start_ts: START })).toMatchObject({
      aggregation: 'change',
      baseline: 80,
      breakdown,
      current: 90,
      source_type: 'scorecard',
      total: 10,
    })
  })

  test('the document carries the scorecard, and is listed only for a reader that names the scoring', () => {
    const doc = buildChallengeListItem(challenge({ spec }), ctx)
    expect(quantChallengeDocumentSchema.parse(doc)).toEqual(doc)
    expect(doc.aurboda?.spec.scorecard).toEqual(card)
    expect(scoringsKnownTo('sum,count,max,percentChange')(spec)).toBe(false)
    expect(scoringsKnownTo('sum,count,max,percentChange,change')(spec)).toBe(true)
  })
})

describe('challenge documents', () => {
  const members = [
    member({
      display_name: 'freja',
      identity_base_url: 'https://qs.example/u/freja',
      kind: 'local',
      local_user: 'freja',
    }),
    member({ actor: null, display_name: 'ola', identity_base_url: 'https://ola.example/', kind: 'remote' }),
    member({ display_name: 'gone', identity_base_url: 'https://gone.example/', status: 'withdrawn' }),
  ]

  test('the document carries the join token, the active members and the vendor spec', () => {
    const doc = buildChallengeDocument(challenge(), members, ctx)
    expect(quantChallengeDocumentSchema.parse(doc)).toEqual(doc)
    expect(doc).toMatchObject({
      aurboda: { spec: { aggregation: 'sum', pattern: 'steps', source_type: 'metric' } },
      bucket: '1d',
      endTime: END.toISOString(),
      host: { actor: 'https://qs.example/users/freja', name: 'freja', url: 'https://qs.example/u/freja' },
      id: 'https://qs.example/users/freja/challenges/nov',
      joinMode: 'free',
      joinToken: 'jt',
      kind: 'challenge',
      members: [
        { actor: 'https://qs.example/users/freja', name: 'freja', url: 'https://qs.example/u/freja' },
        { actor: null, name: 'ola', url: 'https://ola.example/' },
      ],
      metric: 'steps',
      scoring: 'sum',
      standingsUrl: 'https://qs.example/api/public/freja/challenges/nov/standings',
      startTime: START.toISOString(),
      timezone: 'Europe/Stockholm',
      unit: '1',
      url: 'https://qs.example/u/freja/nov',
    })
  })

  test('the listing leaves out the join token and the members', () => {
    const item = buildChallengeListItem(challenge(), ctx)
    expect(item).not.toHaveProperty('joinToken')
    expect(item).not.toHaveProperty('members')
  })

  test('the id is the ActivityPub object URL, also on the listing', () => {
    expect(buildChallengeListItem(challenge(), ctx).id).toBe('https://qs.example/users/freja/challenges/nov')
  })

  test('the thread URL is next to the object id, on the document and the listing', () => {
    const thread = 'https://qs.example/users/freja/challenges/nov/thread'
    expect(buildChallengeListItem(challenge(), ctx).threadUrl).toBe(thread)
    expect(buildChallengeDocument(challenge(), [], ctx).threadUrl).toBe(thread)
  })

  test('an ended challenge is closed to joins', () => {
    expect(buildChallengeListItem(challenge(), { ...ctx, now: END }).joinMode).toBe('none')
  })
})

describe('standings', () => {
  test('ranks active members by total and leaves out the withdrawn', () => {
    const standing = (name: string, total: number, status: 'active' | 'withdrawn' = 'active') => ({
      buckets: [{ bucket_start: START.toISOString(), value: total }],
      display_name: name,
      identity_base_url: `https://${name}.example/`,
      last_updated: null,
      stale: false,
      status,
      total,
    })
    const doc = buildStandingsDocument(
      challenge(),
      [standing('a', 5), standing('b', 9), standing('c', 9), standing('gone', 99, 'withdrawn')],
      [member({ actor: 'https://b.example/users/b', identity_base_url: 'https://b.example/' })],
      ctx,
    )
    expect(quantStandingsSchema.parse(doc)).toEqual(doc)
    expect(doc.challenge).toBe('https://qs.example/u/freja/nov')
    expect(doc.asOf).toBe('2026-11-03T20:45:12.000Z')
    expect(doc.bucket).toBe('1d')
    expect(doc.members.map((m) => [m.name, m.rank, m.total, m.actor])).toEqual([
      ['b', 1, 9, 'https://b.example/users/b'],
      ['c', 1, 9, null],
      ['a', 3, 5, null],
    ])
    expect(doc.members[0].samples).toEqual([{ count: 1, offset: 0, sum: 9 }])
  })

  test('ranks an improvement by percent, a member without a start value last', () => {
    const standing = (name: string, total: number, baseline: number | null) => ({
      baseline,
      buckets: [],
      current: baseline,
      display_name: name,
      identity_base_url: `https://${name}.example/`,
      last_updated: null,
      stale: false,
      status: 'active' as const,
      total,
    })
    const doc = buildStandingsDocument(
      challenge({ spec: improvementSpec }),
      [
        standing('new', 0, null),
        standing('same', 0, 40),
        standing('down', -5, 60),
        standing('up', 14.52, 62),
      ],
      [],
      ctx,
    )
    expect(quantStandingsSchema.parse(doc)).toEqual(doc)
    expect(doc.members.map((m) => [m.name, m.rank, m.total, m.baseline])).toEqual([
      ['up', 1, 14.52, 62],
      ['same', 2, 0, 40],
      ['down', 3, -5, 60],
      ['new', 4, 0, null],
    ])
  })
})
