import { describe, expect, test, vi } from 'vitest'

import { SafeFetchError } from '../safe-fetch.ts'
import {
  federationAllowsPrivateAddresses,
  ownOriginWarning,
  warnOfRefusedOwnOrigin,
} from './private-addresses.ts'

const ORIGIN = 'http://localhost:8080'

describe('federationAllowsPrivateAddresses', () => {
  test('only the literal true counts', () => {
    expect(federationAllowsPrivateAddresses({ FEDERATION_ALLOW_PRIVATE_ADDRESSES: 'true' })).toBe(true)
    expect(federationAllowsPrivateAddresses({ FEDERATION_ALLOW_PRIVATE_ADDRESSES: '1' })).toBe(false)
    expect(federationAllowsPrivateAddresses({})).toBe(false)
  })
})

describe('ownOriginWarning', () => {
  test('names the origin and the switch when the own address is refused', () => {
    const message = ownOriginWarning({ allowPrivateAddress: false, origin: ORIGIN, refused: true })
    expect(message).toContain(ORIGIN)
    expect(message).toContain('FEDERATION_ALLOW_PRIVATE_ADDRESSES=true')
  })

  test('is silent with the switch on, or a public address', () => {
    expect(ownOriginWarning({ allowPrivateAddress: true, origin: ORIGIN, refused: true })).toBeNull()
    expect(ownOriginWarning({ allowPrivateAddress: false, origin: ORIGIN, refused: false })).toBeNull()
  })
})

describe('warnOfRefusedOwnOrigin', () => {
  const warned = async (origin: string, assertPublic?: (url: string) => Promise<void>) => {
    const warn = vi.fn()
    await warnOfRefusedOwnOrigin({ allowPrivateAddress: false, origin }, { assertPublic, warn })
    return warn.mock.calls.length
  }

  test('warns once for a private address', async () => {
    expect(await warned('http://192.168.1.10')).toBe(1)
  })

  test('says nothing for a public address, or a name that does not resolve', async () => {
    expect(await warned('https://aurboda.test', async () => {})).toBe(0)
    expect(await warned('https://aurboda.test', async () => Promise.reject(new Error('ENOTFOUND')))).toBe(0)
    expect(
      await warned('https://aurboda.test', async () => {
        throw new SafeFetchError('Host did not resolve', 'dns')
      }),
    ).toBe(0)
  })
})
