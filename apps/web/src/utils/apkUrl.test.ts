import { describe, expect, it, vi } from 'vitest'

import { apkUrl } from './apkUrl'

vi.mock('../config', () => ({ API_URL: '/api' }))

describe('apkUrl', () => {
  it('is on this server when it carries the app', () => {
    const carried = { sha256: 'a'.repeat(64), size_bytes: 1, version_code: 7, version_name: '1.0.7' }
    expect(apkUrl(carried)).toBe('/api/android/aurboda.apk')
  })

  it('is the latest GitHub release when the server carries none', () => {
    expect(apkUrl(null)).toBe('https://github.com/fiddur/aurboda/releases/latest/download/aurboda.apk')
  })
})
