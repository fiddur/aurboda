/**
 * `/.well-known/*` static metadata served by the backend, and the QuantPub
 * JSON-LD `@context` document at `/ns/quantpub`.
 *
 * - `assetlinks.json` (Digital Asset Links) lets the Android Credential
 *   Manager share passkeys registered against this backend's domain with
 *   the official APK, whose signing key is always listed for `net.aurboda`.
 *   Self-hosters can append additional Android signing fingerprints (e.g. for
 *   a custom-built APK) via the `ANDROID_APP_FINGERPRINTS` env var.
 */
import type { WellKnownAurboda, WellKnownQuantpub } from '@aurboda/api-spec'

import type { TypedRouter } from '../typed-router.ts'

import {
  QUANTPUB_VERSION,
  type QuantpubContextDocument,
  quantContextDocument,
} from '../services/activitypub/quant-extension.ts'
import { typedRouter } from '../typed-router.ts'

export interface WellKnownConfig {
  androidPackageName: string
  androidFingerprints: string[]
  apiBaseUrl: string
  version: string
}

interface AssetLinksTarget {
  namespace: 'android_app'
  package_name: string
  sha256_cert_fingerprints: string[]
}

interface AssetLinksStatement {
  relation: string[]
  target: AssetLinksTarget
}

export const OFFICIAL_ANDROID_PACKAGE = 'net.aurboda'
export const OFFICIAL_ANDROID_FINGERPRINT =
  '80:EA:56:64:44:9D:8D:28:BC:8E:D0:EC:ED:AA:6A:4D:91:BD:B9:82:E2:AA:68:5C:4E:4C:D2:F9:8A:10:49:56'

const SHA256_FINGERPRINT = /^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/i

export interface ResolvedAndroidFingerprints {
  fingerprints: string[]
  invalid: string[]
}

/**
 * `invalid` holds the configured entries that are not 32 colon-separated hex
 * bytes, as written: `Buffer.from(…, 'hex')` would silently truncate them into
 * an origin and an assetlinks entry no APK can match.
 */
export const resolveAndroidFingerprints = (
  packageName: string,
  configured: string,
): ResolvedAndroidFingerprints => {
  const entries = configured
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  const invalid = entries.filter((s) => !SHA256_FINGERPRINT.test(s))
  const extra = entries.filter((s) => SHA256_FINGERPRINT.test(s)).map((s) => s.toUpperCase())
  const official = packageName === OFFICIAL_ANDROID_PACKAGE ? [OFFICIAL_ANDROID_FINGERPRINT] : []
  return { fingerprints: [...new Set([...official, ...extra])], invalid }
}

/**
 * A passkey assertion made by an Android app carries this origin in its
 * clientDataJSON instead of the web origin, so each trusted APK key must
 * also be an accepted WebAuthn origin.
 */
export const androidApkKeyHashOrigin = (fingerprint: string): string =>
  `android:apk-key-hash:${Buffer.from(fingerprint.replaceAll(':', ''), 'hex').toString('base64url')}`

const buildAssetLinks = (config: WellKnownConfig): AssetLinksStatement[] => {
  if (config.androidFingerprints.length === 0) return []
  return [
    {
      relation: ['delegate_permission/common.handle_all_urls', 'delegate_permission/common.get_login_creds'],
      target: {
        namespace: 'android_app',
        package_name: config.androidPackageName,
        sha256_cert_fingerprints: config.androidFingerprints,
      },
    },
  ]
}

export const createWellKnownRouter = (config: WellKnownConfig): TypedRouter => {
  const router = typedRouter()
  const assetLinks = buildAssetLinks(config)

  router.get<Record<string, never>, AssetLinksStatement[]>('/.well-known/assetlinks.json', (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=3600')
    res.json(assetLinks)
  })

  // Federation discovery: lets another instance verify this is an Aurboda host
  // and locate its API base. Must be reachable at the web base URL — see
  // docs/features/challenges.md for the reverse-proxy note.
  router.get<Record<string, never>, WellKnownAurboda>('/.well-known/aurboda', (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=3600')
    res.json({
      api_base: config.apiBaseUrl,
      federation: true,
      product: 'aurboda',
      version: config.version,
    })
  })

  // QuantPub discovery (FEP §4): lets any QuantPub peer — not just Aurboda —
  // verify this host speaks the spec and locate the structured/series API base.
  router.get<Record<string, never>, WellKnownQuantpub>('/.well-known/quantpub', (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=3600')
    res.json({
      apiBase: config.apiBaseUrl,
      challenges: true,
      product: 'aurboda',
      quantpub: QUANTPUB_VERSION,
      version: config.version,
    })
  })

  // The published QuantPub JSON-LD @context document (FEP §1) — the canonical
  // form of the inline `quant:` term definitions every delivered object embeds.
  router.get<Record<string, never>, QuantpubContextDocument>('/ns/quantpub', (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=3600')
    // res.json only defaults the Content-Type when none is set, so this sticks.
    res.setHeader('Content-Type', 'application/ld+json')
    res.json(quantContextDocument)
  })

  return router
}
