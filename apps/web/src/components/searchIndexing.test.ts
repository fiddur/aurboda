import { describe, expect, test } from 'vitest'

import { afterSave, searchIndexingSwitches } from './searchIndexing'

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

describe('afterSave', () => {
  const now = new Date('2026-12-12T10:00:00Z')
  const failed = { error: 'Server down', ok: false } as const
  const saved = { ok: true } as const

  test('a failure shows its error and refetches when nothing is queued', () => {
    expect(afterSave(failed, { failedSinceFlip: false, now, queued: false })).toEqual({
      failedSinceFlip: true,
      refetch: true,
      status: { error: 'Server down', status: 'error' },
      store: false,
    })
  })

  test('a failure with a save queued shows its error but does not refetch', () => {
    expect(afterSave(failed, { failedSinceFlip: false, now, queued: true })).toEqual({
      failedSinceFlip: true,
      refetch: false,
      status: { error: 'Server down', status: 'error' },
      store: false,
    })
  })

  test.each([false, true])(
    'a success with a save queued changes nothing (failed since flip: %s)',
    (failedSinceFlip) => {
      expect(afterSave(saved, { failedSinceFlip, now, queued: true })).toEqual({
        failedSinceFlip,
        refetch: false,
        status: undefined,
        store: false,
      })
    },
  )

  test('the last success stores the answer and says saved', () => {
    expect(afterSave(saved, { failedSinceFlip: false, now, queued: false })).toEqual({
      failedSinceFlip: false,
      refetch: false,
      status: { status: 'saved', time: now },
      store: true,
    })
  })

  test('the last success after a failure stores the answer and keeps the error', () => {
    expect(afterSave(saved, { failedSinceFlip: true, now, queued: false })).toEqual({
      failedSinceFlip: true,
      refetch: false,
      status: undefined,
      store: true,
    })
  })

  test('a failure followed by the queued save succeeding leaves the error showing', () => {
    const first = afterSave(failed, { failedSinceFlip: false, now, queued: true })
    const second = afterSave(saved, { failedSinceFlip: first.failedSinceFlip, now, queued: false })
    expect(second.status ?? first.status).toEqual({ error: 'Server down', status: 'error' })
  })
})
