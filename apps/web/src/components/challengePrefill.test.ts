import { describe, expect, test } from 'vitest'

import {
  type ChallengePrefill,
  challengePrefillFromQuery,
  challengesHref,
  exerciseChallengeLinks,
} from './challengePrefill'

const queryOf = (href: string) =>
  Object.fromEntries(new URL(href, 'https://aurboda.example').searchParams.entries())

describe('challengesHref', () => {
  test('writes the addresses the links use', () => {
    expect(challengesHref({ new: 'assessment' })).toBe('/challenges?new=assessment')
    expect(challengesHref({ new: 'strength' })).toBe('/challenges?new=strength')
    expect(challengesHref({ group: 'chest', new: 'strength' })).toBe('/challenges?new=strength&group=chest')
    expect(challengesHref({ exercise: 'Bench Press', measure: 'e1rm', new: 'exercise' })).toBe(
      '/challenges?new=exercise&exercise=Bench+Press&measure=e1rm',
    )
  })

  test('is read back as it was written', () => {
    const prefills: ChallengePrefill[] = [
      { new: 'assessment' },
      { new: 'strength' },
      { group: 'back', new: 'strength' },
      { new: 'exercise' },
      { exercise: 'Clean & Jerk 50%', measure: 'max_weight', new: 'exercise' },
    ]
    for (const prefill of prefills) {
      expect(challengePrefillFromQuery(queryOf(challengesHref(prefill)))).toEqual(prefill)
    }
  })
})

describe('challengePrefillFromQuery', () => {
  test('reads a space written as %20', () => {
    expect(
      challengePrefillFromQuery(queryOf('/challenges?new=exercise&exercise=Bench%20Press&measure=e1rm')),
    ).toEqual({ exercise: 'Bench Press', measure: 'e1rm', new: 'exercise' })
  })

  test('is nothing without a known starting point', () => {
    expect(challengePrefillFromQuery({})).toBeUndefined()
    expect(challengePrefillFromQuery({ new: 'trend' })).toBeUndefined()
  })

  test('leaves out what it does not know', () => {
    expect(challengePrefillFromQuery({ group: 'neck', new: 'strength' })).toEqual({ new: 'strength' })
    expect(challengePrefillFromQuery({ exercise: '  ', measure: 'volume', new: 'exercise' })).toEqual({
      new: 'exercise',
    })
  })
})

describe('exerciseChallengeLinks', () => {
  test('offers a record, not a sum', () => {
    expect(exerciseChallengeLinks('Plank', 'max_time')).toEqual([
      { href: '/challenges?new=exercise&exercise=Plank&measure=max_time', label: 'Challenge friends' },
    ])
    expect(exerciseChallengeLinks('Plank', 'volume')).toEqual([])
  })
})
