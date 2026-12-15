import { describe, expect, test } from 'vitest'

import { rescueTimeRows } from './client.ts'

describe('rescueTimeRows', () => {
  test('answers the rows', () => {
    expect(rescueTimeRows({ rows: [['2026-01-01T10:00:00', 60, 1, 'editor', 'Dev', 2]] })).toHaveLength(1)
  })

  test('turns an error text that mentions the key into a refused key', () => {
    expect(() => rescueTimeRows({ error: '# key not found' })).toThrow(
      expect.objectContaining({ keyRejected: true, message: '# key not found' }),
    )
  })

  test('throws a plain error for another error text or an unexpected answer', () => {
    let error: unknown
    try {
      rescueTimeRows({ error: 'restrict_begin is invalid' })
    } catch (caught) {
      error = caught
    }
    expect(error).toBeInstanceOf(Error)
    expect((error as { keyRejected?: boolean }).keyRejected).toBeUndefined()
    expect(() => rescueTimeRows('<html>')).toThrow('RescueTime sent an unexpected response')
  })
})
