import { afterEach, describe, expect, it, vi } from 'vitest'

import { canParseUrl } from './canParseUrl'

describe('canParseUrl', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('tells an address from other text', () => {
    expect(canParseUrl('https://byggvir.example/r/buns')).toBe(true)
    expect(canParseUrl('moon buns')).toBe(false)
    expect(canParseUrl('')).toBe(false)
  })

  it('works in a browser without URL.canParse', () => {
    class OldUrl extends URL {}
    Object.defineProperty(OldUrl, 'canParse', { value: undefined })
    vi.stubGlobal('URL', OldUrl)
    expect(canParseUrl('https://byggvir.example/r/buns')).toBe(true)
    expect(canParseUrl('moon buns')).toBe(false)
  })
})
