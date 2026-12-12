import { describe, expect, test } from 'vitest'

import { qrMatrix, qrPath } from './qrCode'

const isFinder = (matrix: boolean[][], top: number, left: number): boolean =>
  Array.from({ length: 7 }, (_, dy) =>
    Array.from({ length: 7 }, (_cell, dx) => {
      const ring = Math.max(Math.abs(dx - 3), Math.abs(dy - 3))
      return matrix[top + dy][left + dx] === (ring !== 2)
    }).every(Boolean),
  ).every(Boolean)

const LINK =
  'healthbridge://pair?payload=eyJzY2hlbWFfaWQiOiJoZWFsdGhfYnJpZGdlLnJlY2VpdmVyX3BhaXJpbmdfaW52aXRhdGlvbi52MiJ9'

describe('qrMatrix', () => {
  test('is square, a QR size, with finder patterns in three corners only', async () => {
    const matrix = await qrMatrix(LINK)
    const size = matrix.length

    expect(size).toBeGreaterThanOrEqual(21)
    expect((size - 17) % 4).toBe(0)
    for (const row of matrix) expect(row).toHaveLength(size)
    expect(isFinder(matrix, 0, 0)).toBe(true)
    expect(isFinder(matrix, 0, size - 7)).toBe(true)
    expect(isFinder(matrix, size - 7, 0)).toBe(true)
    expect(isFinder(matrix, size - 7, size - 7)).toBe(false)
  })

  test('is the same for the same text, and differs for another', async () => {
    expect(await qrMatrix(LINK)).toEqual(await qrMatrix(LINK))
    expect(await qrMatrix(LINK)).not.toEqual(await qrMatrix(`${LINK}x`))
  })
})

describe('qrPath', () => {
  test('draws a unit square per dark module, offset by the quiet zone', () => {
    expect(
      qrPath([
        [true, false],
        [false, true],
      ]),
    ).toBe('M4 4h1v1h-1zM5 5h1v1h-1z')
    expect(qrPath([[true]], 0)).toBe('M0 0h1v1h-1z')
  })
})
