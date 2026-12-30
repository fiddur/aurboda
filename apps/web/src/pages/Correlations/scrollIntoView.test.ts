import { describe, expect, it } from 'vitest'

import { needsScrollIntoView } from './scrollIntoView'

const viewport = { height: 800 }
const rect = (top: number, height: number) => ({ bottom: top + height, top })

describe('needsScrollIntoView', () => {
  it.each([
    ['above the viewport', rect(-900, 400), true],
    ['below the viewport', rect(1200, 400), true],
    ['right under the viewport', rect(800, 400), true],
    ['clipped at the top', rect(-100, 400), true],
    ['only its heading in sight', rect(700, 400), true],
    ['clipped at the bottom', rect(600, 400), false],
    ['fully visible', rect(100, 400), false],
    ['at the very top', rect(0, 400), false],
    ['taller than the viewport, its top in sight', rect(100, 2000), false],
    ['taller than the viewport, its top out of sight', rect(-100, 2000), true],
  ])('%s: %#', (_where, box, needed) => {
    expect(needsScrollIntoView(box, viewport)).toBe(needed)
  })
})
