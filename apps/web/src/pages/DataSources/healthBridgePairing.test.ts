import type { HealthBridgeDevice } from '@aurboda/api-spec'

import { describe, expect, test } from 'vitest'

import {
  deviceSnapshot,
  lastSeenText,
  newlyPairedDevice,
  pairedStatus,
  pairingHostProblem,
  pairingServerUrl,
} from './healthBridgePairing'

describe('pairingServerUrl', () => {
  const location = { origin: 'https://aurboda.example' }

  test.each([
    ['', 'https://aurboda.example'],
    ['/api', 'https://aurboda.example/api'],
    ['/api/', 'https://aurboda.example/api'],
    ['https://api.example.org/api/', 'https://api.example.org/api'],
    ['http://192.168.1.10:8080/api', 'http://192.168.1.10:8080/api'],
  ])('%j on the page resolves to %s', (apiUrl, expected) => {
    expect(pairingServerUrl(apiUrl, location)).toBe(expected)
  })

  test('a path resolves against a local address', () => {
    expect(pairingServerUrl('/api', { origin: 'http://localhost:5173' })).toBe('http://localhost:5173/api')
  })
})

describe('pairingHostProblem', () => {
  test.each([
    'http://localhost:3000/api',
    'https://localhost/api',
    'http://aurboda.localhost:5173/api',
    'https://app.dev.localhost/api',
    'http://127.0.0.1:8080/api',
    'http://127.1.2.3/api',
    'http://[::1]:8080/api',
    'http://0.0.0.0:8080/api',
  ])('%s is loopback', (url) => {
    expect(pairingHostProblem(url)).toBe('loopback')
  })

  test.each(['http://aurboda.example.org/api', 'http://my.nas.lan:8080/api'])(
    '%s is a plain-http name iOS refuses',
    (url) => {
      expect(pairingHostProblem(url)).toBe('plain_http_name')
    },
  )

  test.each([
    'https://aurboda.net/api',
    'https://aurboda.example.org/api',
    'http://192.168.1.10:8080/api',
    'http://[fd00::1]:8080/api',
    'http://nas.local:8080/api',
    'http://nas:8080/api',
    'not a url',
  ])('%s has no problem', (url) => {
    expect(pairingHostProblem(url)).toBeNull()
  })
})

const now = new Date('2026-12-10T12:00:00Z')

const device = (overrides: Partial<HealthBridgeDevice> = {}): HealthBridgeDevice => ({
  id: '00000000-0000-4000-8000-000000000001',
  last_used_at: null,
  name: 'iPhone',
  paired_at: '2026-12-01T10:00:00.000Z',
  platform: 'ios',
  ...overrides,
})

describe('lastSeenText', () => {
  test('says how long ago, or that it was not seen', () => {
    expect(lastSeenText('2026-12-10T11:55:00Z', now)).toBe('last seen 5 minutes ago')
    expect(lastSeenText(null, now)).toBe('not seen yet')
  })
})

describe('pairedStatus', () => {
  test('no device is not connected', () => {
    expect(pairedStatus([], now)).toEqual({ connected: false, label: 'No iPhone paired' })
  })

  test('one device, seen or not', () => {
    expect(pairedStatus([device({ last_used_at: '2026-12-10T11:55:00Z' })], now)).toEqual({
      connected: true,
      label: '1 iPhone paired, last seen 5 minutes ago',
    })
    expect(pairedStatus([device()], now).label).toBe('1 iPhone paired, not seen yet')
  })

  test('several devices are seen when the latest of them was', () => {
    const devices = [
      device({ id: 'a', last_used_at: '2026-12-09T12:00:00Z' }),
      device({ id: 'b', last_used_at: '2026-12-10T11:55:00Z' }),
      device({ id: 'c' }),
    ]
    expect(pairedStatus(devices, now).label).toBe('3 iPhones paired, last seen 5 minutes ago')
  })
})

describe('newlyPairedDevice', () => {
  const existing = device({ id: 'a' })

  test('nothing new while the list is unchanged', () => {
    expect(newlyPairedDevice(deviceSnapshot([existing]), [existing])).toBeNull()
    expect(newlyPairedDevice(deviceSnapshot([existing]), [])).toBeNull()
  })

  test('a device not there before', () => {
    const added = device({ id: 'b', name: 'Work phone' })
    expect(newlyPairedDevice(deviceSnapshot([existing]), [added, existing])).toEqual(added)
  })

  test('the same installation paired again moves paired_at', () => {
    const again = { ...existing, paired_at: '2026-12-10T11:59:00.000Z' }
    expect(newlyPairedDevice(deviceSnapshot([existing]), [again])).toEqual(again)
  })

  test('an id that is an object key is not taken as known', () => {
    expect(newlyPairedDevice({}, [device({ id: 'constructor' })])?.id).toBe('constructor')
  })
})
