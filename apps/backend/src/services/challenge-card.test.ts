import { describe, expect, test } from 'vitest'

import { cardMembers, countJoined, describeChallenge, type ResolvedChallenge } from './challenge-card.ts'

const october = (overrides: Partial<ResolvedChallenge> = {}): ResolvedChallenge => ({
  banner_updated_at: null,
  end_ts: '2026-11-01T00:00:00.000Z',
  id: 'c1',
  is_public: true,
  members: [],
  name: 'October steps',
  spec: { aggregation: 'sum', pattern: 'steps', scorecard: null, source_type: 'metric', unit: 'steps' },
  start_ts: '2026-10-04T00:00:00.000Z',
  timezone: 'UTC',
  ...overrides,
})

describe('describeChallenge', () => {
  test('an upcoming challenge nobody has joined', () => {
    const d = describeChallenge(october(), new Date('2026-10-01T12:00:00Z'))
    expect(d).toMatchObject({
      joined: 0,
      measure: 'Steps',
      members: [],
      phrase: 'Starts in 3 days',
      range: '4 Oct – 31 Oct 2026',
      status: 'upcoming',
      unit: 'steps',
    })
    expect(d.theme.key).toBe('steps')
  })

  test('an ongoing challenge sorts members by total, unfetched last', () => {
    const d = describeChallenge(
      october({
        members: [
          { cached_total: null, display_name: 'Anna', is_host: true },
          { cached_total: 500, display_name: 'Bo', is_host: false },
          { cached_total: 1200, display_name: 'Cecilia', is_host: false },
        ],
      }),
      new Date('2026-10-20T12:00:00Z'),
    )
    expect(d.status).toBe('ongoing')
    expect(d.phrase).toBe('Ends in 11 days')
    expect(d.joined).toBe(2)
    expect(d.members).toEqual([
      { name: 'Cecilia', total: 1200 },
      { name: 'Bo', total: 500 },
      { name: 'Anna', total: null },
    ])
  })

  test('an ended activity-type challenge is measured by the activity name', () => {
    const d = describeChallenge(
      october({
        spec: {
          aggregation: 'sum',
          pattern: 'trail_running',
          scorecard: null,
          source_type: 'activity_type',
          unit: 'km',
        },
      }),
      new Date('2026-11-05T12:00:00Z'),
    )
    expect(d).toMatchObject({
      measure: 'Trail running',
      phrase: 'Ended 31 Oct 2026',
      status: 'ended',
      unit: 'km',
    })
    expect(d.theme.key).toBe('running')
  })

  test('a measure challenge names the exercise and the measure', () => {
    const now = new Date('2026-10-20T12:00:00Z')
    const pushUps = {
      aggregation: 'max',
      pattern: 'strength_training',
      scorecard: null,
      source_type: 'activity_type',
      unit: 'reps',
    } as const
    expect(
      describeChallenge(october({ spec: { ...pushUps, filter_value: 'Push-ups', measure: 'max_reps' } }), now)
        .measure,
    ).toBe('Push-ups · most reps in a set')
    expect(describeChallenge(october({ spec: { ...pushUps, measure: 'total_reps' } }), now).measure).toBe(
      'Strength training · total reps',
    )
    expect(
      describeChallenge(october({ spec: { ...pushUps, filter_value: 'Bench Press', measure: 'e1rm' } }), now)
        .measure,
    ).toBe('Bench Press · best e1RM')
    expect(
      describeChallenge(october({ spec: { ...pushUps, filter_value: null, measure: null } }), now).measure,
    ).toBe('Strength training')
  })

  test('an improvement says so', () => {
    const now = new Date('2026-10-20T12:00:00Z')
    const spec = { aggregation: 'pct_change', scorecard: null, unit: '%' } as const
    expect(
      describeChallenge(
        october({ spec: { ...spec, pattern: 'strength_score', source_type: 'metric' } }),
        now,
      ),
    ).toMatchObject({ aggregation: 'pct_change', measure: 'Strength Score · improvement' })
    expect(
      describeChallenge(
        october({
          spec: {
            ...spec,
            filter_value: 'Push-ups',
            measure: 'max_reps',
            pattern: 'strength_training',
            source_type: 'activity_type',
          },
        }),
        now,
      ).measure,
    ).toBe('Push-ups · most reps in a set · improvement')
  })

  test('an assessment is named by its scorecard', () => {
    const spec = {
      aggregation: 'change',
      pattern: 'scorecard',
      scorecard: { name: 'Our tests' },
      source_type: 'scorecard',
      unit: 'points',
    } as const
    expect(describeChallenge(october({ spec }), new Date('2026-10-20T12:00:00Z')).measure).toBe(
      'Our tests · points gained',
    )
  })
})

describe('cardMembers', () => {
  const member = (
    overrides: Partial<Parameters<typeof cardMembers>[0][number]> = {},
  ): Parameters<typeof cardMembers>[0][number] => ({
    cached_baseline: null,
    cached_total: null,
    display_name: 'fiddur',
    kind: 'local',
    local_user: 'fiddur',
    status: 'active',
    ...overrides,
  })

  test("flags the owner's own local membership as the host", () => {
    expect(cardMembers([member()], 'fiddur', 'sum')).toEqual([
      { cached_total: null, display_name: 'fiddur', is_host: true },
    ])
  })

  test('another local user or a remote member is not the host, and withdrawn members are left out', () => {
    const members = cardMembers(
      [
        member(),
        member({ display_name: 'anna', local_user: 'anna' }),
        member({ display_name: 'bo@elsewhere', kind: 'remote', local_user: null }),
        member({ display_name: 'cecilia', local_user: 'cecilia', status: 'withdrawn' }),
      ],
      'fiddur',
      'sum',
    )
    expect(members.map((m) => [m.display_name, m.is_host])).toEqual([
      ['fiddur', true],
      ['anna', false],
      ['bo@elsewhere', false],
    ])
  })
})

describe('cardMembers of an improvement', () => {
  test('a member without a start value has no total', () => {
    const remote = { kind: 'remote', local_user: null, status: 'active' } as const
    const members = cardMembers(
      [
        { ...remote, cached_baseline: null, cached_total: 0, display_name: 'new' },
        { ...remote, cached_baseline: 62, cached_total: 14.52, display_name: 'up' },
      ],
      'fiddur',
      'pct_change',
    )
    expect(members.map((m) => m.cached_total)).toEqual([null, 14.52])
  })
})

describe('countJoined', () => {
  test('a challenge with only its host has nobody joined', () => {
    expect(countJoined([{ is_host: true }])).toBe(0)
  })

  test('the host plus two others is two joined', () => {
    expect(countJoined([{ is_host: true }, { is_host: false }, { is_host: false }])).toBe(2)
  })
})
