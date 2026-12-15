import { describe, expect, test } from 'vitest'

import { refreshRateHz } from './refreshRate'

const frames = (count: number, interval: number, jitter: (i: number) => number = () => 0): number[] =>
  Array.from({ length: count }, (_, i) => 1000 + i * interval + jitter(i))

describe('refreshRateHz', () => {
  test('a 60 Hz screen', () => {
    expect(refreshRateHz(frames(180, 1000 / 60))).toBe(60)
  })

  test('a 120 Hz screen', () => {
    expect(refreshRateHz(frames(360, 1000 / 120))).toBe(120)
  })

  test('the median shrugs off jitter and a dropped frame', () => {
    const times = frames(60, 1000 / 60, (i) => (i % 2 === 0 ? 0.4 : -0.4))
    times.splice(30, 1)
    expect(refreshRateHz(times)).toBe(60)
  })

  test('fewer than 10 frames measure nothing', () => {
    expect(refreshRateHz(frames(9, 1000 / 60))).toBeNull()
  })

  test('frames all at one time measure nothing', () => {
    expect(refreshRateHz(Array.from({ length: 20 }, () => 5))).toBeNull()
  })
})
