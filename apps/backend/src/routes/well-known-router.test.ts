import express from 'express'
import supertest from 'supertest'
import { describe, expect, test } from 'vitest'

import {
  androidApkKeyHashOrigin,
  createWellKnownRouter,
  OFFICIAL_ANDROID_FINGERPRINT,
  resolveAndroidFingerprints,
  type WellKnownConfig,
} from './well-known-router.ts'

const buildApp = (config: Pick<WellKnownConfig, 'androidPackageName' | 'androidFingerprints'>) => {
  const app = express()
  app.use(createWellKnownRouter({ apiBaseUrl: 'http://localhost:3000', version: 'test', ...config }))
  return app
}

describe('resolveAndroidFingerprints', () => {
  const custom =
    'AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89:AB:CD:EF:01:23:45:67:89'

  test('lists the official APK key for the official package with nothing configured', () => {
    expect(resolveAndroidFingerprints('net.aurboda', '')).toEqual({
      fingerprints: [OFFICIAL_ANDROID_FINGERPRINT],
      invalid: [],
    })
  })

  test('appends configured keys after the official one, once each, upper-cased', () => {
    expect(
      resolveAndroidFingerprints(
        'net.aurboda',
        ` ${custom.toLowerCase()} , ${OFFICIAL_ANDROID_FINGERPRINT.toLowerCase()},${custom}`,
      ),
    ).toEqual({ fingerprints: [OFFICIAL_ANDROID_FINGERPRINT, custom], invalid: [] })
  })

  test('lists only the configured keys for a renamed package', () => {
    expect(resolveAndroidFingerprints('org.example.health', '')).toEqual({ fingerprints: [], invalid: [] })
    expect(resolveAndroidFingerprints('org.example.health', custom)).toEqual({
      fingerprints: [custom],
      invalid: [],
    })
  })

  test('drops and reports entries that are not 32 colon-separated hex bytes, keeping the official key', () => {
    const tooShort = custom.slice(0, -3)
    const nonHex = `${custom.slice(0, -2)}G9`
    const noColons = custom.replaceAll(':', '')
    expect(
      resolveAndroidFingerprints('net.aurboda', `${tooShort}, ${custom},${nonHex} ,${noColons},${custom}:00`),
    ).toEqual({
      fingerprints: [OFFICIAL_ANDROID_FINGERPRINT, custom],
      invalid: [tooShort, nonHex, noColons, `${custom}:00`],
    })
  })
})

describe('androidApkKeyHashOrigin', () => {
  test('turns a colon-hex SHA-256 fingerprint into the origin Android puts in clientDataJSON', () => {
    expect(androidApkKeyHashOrigin(OFFICIAL_ANDROID_FINGERPRINT)).toBe(
      'android:apk-key-hash:gOpWZESdjSi8jtDs7apqTZG9uYLiqmhcTkzS-YoQSVY',
    )
  })
})

describe('well-known/assetlinks.json', () => {
  test('returns empty array when no fingerprints configured', async () => {
    const app = buildApp({ androidFingerprints: [], androidPackageName: 'net.aurboda.app' })
    const res = await supertest(app).get('/.well-known/assetlinks.json')
    expect(res.status).toBe(200)
    expect(res.body).toEqual([])
  })

  test('returns assetlinks statement with configured fingerprints', async () => {
    const app = buildApp({
      androidFingerprints: ['AA:BB:CC', 'DD:EE:FF'],
      androidPackageName: 'net.aurboda.app',
    })
    const res = await supertest(app).get('/.well-known/assetlinks.json')
    expect(res.status).toBe(200)
    expect(res.body).toHaveLength(1)
    expect(res.body[0].target).toEqual({
      namespace: 'android_app',
      package_name: 'net.aurboda.app',
      sha256_cert_fingerprints: ['AA:BB:CC', 'DD:EE:FF'],
    })
    expect(res.body[0].relation).toContain('delegate_permission/common.get_login_creds')
  })

  test('sets cache-control header', async () => {
    const app = buildApp({ androidFingerprints: ['AA'], androidPackageName: 'net.aurboda.app' })
    const res = await supertest(app).get('/.well-known/assetlinks.json')
    expect(res.headers['cache-control']).toMatch(/max-age=3600/)
  })
})

describe('well-known/quantpub (#896)', () => {
  const app = buildApp({ androidFingerprints: [], androidPackageName: 'net.aurboda.app' })

  test('serves the QuantPub discovery document (FEP §4), cacheable', async () => {
    const res = await supertest(app).get('/.well-known/quantpub')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({
      apiBase: 'http://localhost:3000',
      challenges: true,
      product: 'aurboda',
      quantpub: '0.2',
      version: 'test',
    })
    expect(res.headers['cache-control']).toMatch(/max-age=3600/)
  })

  test('serves the published JSON-LD @context at /ns/quantpub as application/ld+json', async () => {
    const res = await supertest(app).get('/ns/quantpub')
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toContain('application/ld+json')
    expect(res.body).toEqual({
      '@context': {
        quant: 'https://w3id.org/quantpub#',
        'quant:exercises': { '@type': '@json' },
        'quant:metrics': { '@type': '@json' },
        'quant:series': { '@type': '@json' },
      },
    })
  })
})
