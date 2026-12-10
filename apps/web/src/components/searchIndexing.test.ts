import { describe, expect, test } from 'vitest'

import { searchIndexingSwitches } from './searchIndexing'

describe('searchIndexingSwitches', () => {
  test('lists every kind once, profile first, all off when nothing is stored', () => {
    const switches = searchIndexingSwitches(undefined)
    expect(switches.map((s) => s.kind)).toEqual([
      'profile',
      'articles',
      'posts',
      'dashboards',
      'challenges',
      'exercises',
    ])
    expect(switches.every((s) => !s.on && s.label && s.hint)).toBe(true)
  })

  test('shows the stored switches', () => {
    const switches = searchIndexingSwitches({ articles: true, posts: false })
    expect(switches.filter((s) => s.on).map((s) => s.kind)).toEqual(['articles'])
  })
})
