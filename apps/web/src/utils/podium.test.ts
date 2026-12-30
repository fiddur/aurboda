import { describe, expect, test } from 'vitest'

import { podiumMedal } from './podium'

describe('podiumMedal', () => {
  test('medals the top three only', () => {
    expect([1, 2, 3, 4].map(podiumMedal)).toEqual(['🏆', '🥈', '🥉', null])
  })
})
