import { createHash } from 'node:crypto'
import net from 'node:net'

import type { CentralDb } from './central-db.ts'
import type { OidcProviderRecord } from './central-oidc.ts'
import type { GuardedFetch } from './guarded-fetch.ts'
import type { OidcRegistration } from './oidc-client.ts'
import type { TokenBucketLimiter } from './rate-limit.ts'

export const WEBFINGER_ISSUER_REL = 'http://openid.net/specs/connect/1.0/issuer'

export const DYNAMIC_PROVIDER_ID_PREFIX = 'dyn-'

export const ISSUER_CACHE_TTL_MS = 5 * 60 * 1000
export const ISSUER_CACHE_MAX_ENTRIES = 500
export const REGISTRATION_FAILURE_TTL_MS = 5 * 60 * 1000
const MAX_WEBFINGER_REDIRECTS = 3

const HOSTNAME_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/

/** The email's domain, lowercased (IDN as punycode), or null when it is not a plain hostname. */
export const emailDomain = (email: string): string | null => {
  const trimmed = email.trim()
  const at = trimmed.lastIndexOf('@')
  if (at <= 0) return null
  const raw = trimmed.slice(at + 1)
  if (raw === '' || /[\s/\\?#@:[\]%]/.test(raw)) return null
  let host: string
  try {
    const url = new URL(`https://${raw}`)
    if (url.port !== '' || url.pathname !== '/') return null
    host = url.hostname
  } catch {
    return null
  }
  if (host.length > 253 || net.isIP(host) !== 0 || !HOSTNAME_RE.test(host)) return null
  return host
}

export const webfingerUrl = (origin: string, email: string): string =>
  `${origin.replace(/\/+$/, '')}/.well-known/webfinger?${new URLSearchParams({
    resource: `acct:${email}`,
    rel: WEBFINGER_ISSUER_REL,
  }).toString()}`

/** The issuer a WebFinger answer names, or null. */
export const issuerFromWebfinger = (json: unknown): string | null => {
  if (typeof json !== 'object' || json === null || !('links' in json) || !Array.isArray(json.links)) {
    return null
  }
  for (const link of json.links as unknown[]) {
    if (typeof link !== 'object' || link === null) continue
    const { rel, href } = link as { rel?: unknown; href?: unknown }
    if (rel === WEBFINGER_ISSUER_REL && typeof href === 'string' && href !== '') return href
  }
  return null
}

/** Why an issuer found from an email cannot be used, or null. */
export const dynamicIssuerProblem = (issuer: string, allowInsecure = false): string | null => {
  let url: URL
  try {
    url = new URL(issuer)
  } catch {
    return 'not a URL'
  }
  if (url.protocol !== 'https:' && !(allowInsecure && url.protocol === 'http:')) return 'not https'
  if (url.search !== '' || issuer.includes('?')) return 'has a query'
  if (url.hash !== '' || issuer.includes('#')) return 'has a fragment'
  if (url.username !== '' || url.password !== '') return 'has credentials'
  if (!allowInsecure && net.isIP(url.hostname.replaceAll(/^\[|\]$/g, '')) !== 0) return 'is an IP address'
  return null
}

export const dynamicProviderId = (issuer: string): string =>
  `${DYNAMIC_PROVIDER_ID_PREFIX}${createHash('sha256').update(issuer).digest('hex').slice(0, 24)}`

export const isDynamicProviderId = (id: string): boolean => id.startsWith(DYNAMIC_PROVIDER_ID_PREFIX)

export const isRegistrationExpired = (
  provider: Pick<OidcProviderRecord, 'dynamic' | 'client_secret_expires_at'>,
  now: Date,
): boolean =>
  provider.dynamic &&
  provider.client_secret_expires_at !== null &&
  provider.client_secret_expires_at.getTime() <= now.getTime()

export type OidcDiscoverResult =
  | { status: 'found'; provider: OidcProviderRecord }
  | { status: 'not_found' }
  | { status: 'disabled' }
  | { status: 'rate_limited'; retry_after_seconds: number }

export interface OidcDiscoveryDeps {
  store: Pick<
    CentralDb,
    | 'getDynamicOidcProviderByIssuer'
    | 'getOidcProvider'
    | 'insertOidcProvider'
    | 'listOidcProviders'
    | 'noteOidcDiscovery'
    | 'updateDynamicOidcRegistration'
  >
  /** The admin switch, `oidc_dynamic_registration`. */
  enabled: () => Promise<boolean>
  /** The guarded fetch: every request to the email's domain goes through it. */
  fetch: GuardedFetch
  register: (issuer: string) => Promise<OidcRegistration>
  /** Per client IP and per email domain; a lookup that goes out takes a token from each. */
  limiters: { perClient: TokenBucketLimiter; perDomain: TokenBucketLimiter }
  /** Where WebFinger is asked for a domain; `https://<domain>` but in tests. */
  originForDomain?: (domain: string) => string
  /** Tests only: lets the issuer be http on a private address, for a fake issuer. */
  allowInsecure?: boolean
  now?: () => Date
  log?: Pick<Console, 'warn'>
}

export interface OidcDiscovery {
  discover: (email: string, clientKey?: string) => Promise<OidcDiscoverResult>
  /**
   * Whether discovery for this exact address leads to the provider's issuer, so the issuer's
   * `email_verified` can count for it. Registers and writes nothing; false when it cannot tell.
   */
  vouchesFor: (provider: Pick<OidcProviderRecord, 'issuer'>, email: string) => Promise<boolean>
  /** A dynamic provider whose registration has expired is registered again first; any other is resolved as is. */
  ensureRegistered: (provider: OidcProviderRecord) => Promise<OidcProviderRecord>
}

type IssuerLookup =
  | { status: 'issuer'; issuer: string; domain: string }
  | { status: 'invalid' }
  | { status: 'client_limited'; retry_after_seconds: number }
  | { status: 'domain_limited'; retry_after_seconds: number; domain: string }

const boundedSet = <V>(map: Map<string, V>, key: string, value: V, max: number) => {
  map.delete(key)
  map.set(key, value)
  while (map.size > max) {
    const oldest = map.keys().next().value
    if (oldest === undefined) break
    map.delete(oldest)
  }
}

export const createOidcDiscovery = (deps: OidcDiscoveryDeps): OidcDiscovery => {
  const { store } = deps
  const now = deps.now ?? (() => new Date())
  const log = deps.log ?? console
  const originForDomain = deps.originForDomain ?? ((domain: string) => `https://${domain}`)
  const allowInsecure = deps.allowInsecure === true

  const issuerCache = new Map<string, { at: number; issuer: string }>()
  const failedRegistrations = new Map<string, number>()
  const inflight = new Map<string, Promise<OidcProviderRecord | null>>()

  const allowedRedirect = (url: URL) =>
    url.protocol === 'https:' || (allowInsecure && url.protocol === 'http:')

  const webfingerIssuer = async (email: string, domain: string): Promise<string | null> => {
    let url = new URL(webfingerUrl(originForDomain(domain), email))
    for (let hop = 0; hop <= MAX_WEBFINGER_REDIRECTS; hop++) {
      const response = await deps.fetch(url, {
        headers: { accept: 'application/jrd+json, application/json' },
      })
      const location = response.headers.get('location')
      if (response.status >= 300 && response.status < 400 && location) {
        const next = new URL(location, url)
        if (!allowedRedirect(next)) return null
        url = next
        continue
      }
      if (response.status !== 200) return null
      return issuerFromWebfinger(await response.json())
    }
    return null
  }

  const lookUpIssuer = async (email: string, domain: string): Promise<string> => {
    try {
      const found = await webfingerIssuer(email, domain)
      if (found) return found
    } catch (error) {
      log.warn(`⚠️ WebFinger for ${domain} failed:`, error)
    }
    return originForDomain(domain)
  }

  const registerAgain = async (provider: OidcProviderRecord): Promise<OidcProviderRecord> => {
    const registration = await deps.register(provider.issuer)
    const updated = await store.updateDynamicOidcRegistration(provider.id, registration)
    if (!updated) throw new Error(`The dynamic provider ${provider.id} is gone`)
    return updated
  }

  const registerNew = async (issuer: string, domain: string): Promise<OidcProviderRecord | null> => {
    const registration = await deps.register(issuer)
    const inserted = await store.insertOidcProvider({
      allow_signup: true,
      allowed_email_domains: [],
      client_id: registration.client_id,
      client_secret: registration.client_secret,
      client_secret_expires_at: registration.client_secret_expires_at,
      discovered_domains: [domain],
      display_name: new URL(issuer).host,
      dynamic: true,
      enabled: true,
      id: dynamicProviderId(issuer),
      issuer,
      last_used_at: now(),
      preset: null,
      token_endpoint_auth_method: registration.token_endpoint_auth_method,
    })
    return inserted ?? (await store.getDynamicOidcProviderByIssuer(issuer))
  }

  const once = (issuer: string, work: () => Promise<OidcProviderRecord | null>) => {
    const pending = inflight.get(issuer)
    if (pending) return pending
    const started = work().finally(() => inflight.delete(issuer))
    inflight.set(issuer, started)
    return started
  }

  const ensureRegisteredIssuer = async (
    issuer: string,
    domain: string,
  ): Promise<OidcProviderRecord | null> => {
    const failedAt = failedRegistrations.get(issuer)
    if (failedAt !== undefined && now().getTime() - failedAt < REGISTRATION_FAILURE_TTL_MS) return null
    try {
      return await once(issuer, async () => {
        const existing = await store.getDynamicOidcProviderByIssuer(issuer)
        if (existing) {
          if (!existing.enabled) return null
          return isRegistrationExpired(existing, now()) ? registerAgain(existing) : existing
        }
        return registerNew(issuer, domain)
      })
    } catch (error) {
      log.warn(`⚠️ Registering with ${issuer} failed:`, error)
      boundedSet(failedRegistrations, issuer, now().getTime(), ISSUER_CACHE_MAX_ENTRIES)
      return null
    }
  }

  const cachedIssuer = (key: string): string | null => {
    const hit = issuerCache.get(key)
    if (!hit) return null
    if (now().getTime() - hit.at >= ISSUER_CACHE_TTL_MS) {
      issuerCache.delete(key)
      return null
    }
    return hit.issuer
  }

  const issuerForAddress = async (email: string, clientKey: string | undefined): Promise<IssuerLookup> => {
    const domain = emailDomain(email)
    if (!domain) return { status: 'invalid' }
    const local = email.trim().slice(0, email.trim().lastIndexOf('@'))
    const normalized = `${local}@${domain}`
    const key = normalized.toLowerCase()

    const cached = cachedIssuer(key)
    if (cached !== null) return { domain, issuer: cached, status: 'issuer' }
    if (clientKey !== undefined) {
      const byClient = deps.limiters.perClient.take(clientKey)
      if (!byClient.allowed) {
        return { retry_after_seconds: byClient.retry_after_seconds, status: 'client_limited' }
      }
    }
    const byDomain = deps.limiters.perDomain.take(domain)
    if (!byDomain.allowed) {
      return { domain, retry_after_seconds: byDomain.retry_after_seconds, status: 'domain_limited' }
    }
    const issuer = await lookUpIssuer(normalized, domain)
    boundedSet(issuerCache, key, { at: now().getTime(), issuer }, ISSUER_CACHE_MAX_ENTRIES)
    return { domain, issuer, status: 'issuer' }
  }

  return {
    discover: async (email, clientKey) => {
      if (!(await deps.enabled())) return { status: 'disabled' }
      const lookup = await issuerForAddress(email, clientKey)
      if (lookup.status === 'invalid') return { status: 'not_found' }
      if (lookup.status === 'client_limited') {
        return { retry_after_seconds: lookup.retry_after_seconds, status: 'rate_limited' }
      }
      const { domain } = lookup
      // With the domain's lookups spent (one person cycling addresses can spend them), its own
      // origin is still offered: no single user of a shared domain controls it. Not cached, so a
      // later try asks WebFinger properly.
      const issuer = lookup.status === 'issuer' ? lookup.issuer : originForDomain(domain)

      if (dynamicIssuerProblem(issuer, allowInsecure)) return { status: 'not_found' }

      const configured = (await store.listOidcProviders()).filter(
        (provider) => !provider.dynamic && provider.issuer === issuer,
      )
      if (configured.length > 0) {
        const enabled = configured.find((provider) => provider.enabled)
        return enabled ? { provider: enabled, status: 'found' } : { status: 'not_found' }
      }

      const provider = await ensureRegisteredIssuer(issuer, domain)
      if (!provider) return { status: 'not_found' }
      await store.noteOidcDiscovery(provider.id, domain, now())
      return { provider, status: 'found' }
    },

    ensureRegistered: async (provider) => {
      if (!isRegistrationExpired(provider, now())) return provider
      const updated = await once(provider.issuer, async () => {
        const current = (await store.getOidcProvider(provider.id)) ?? provider
        return isRegistrationExpired(current, now()) ? registerAgain(current) : current
      })
      if (!updated) throw new Error(`The dynamic provider ${provider.id} could not be registered again`)
      return updated
    },

    vouchesFor: async (provider, email) => {
      try {
        if (!(await deps.enabled())) return false
        const lookup = await issuerForAddress(email, undefined)
        return lookup.status === 'issuer' && lookup.issuer === provider.issuer
      } catch (error) {
        log.warn('⚠️ Checking which issuer an address leads to failed:', error)
        return false
      }
    },
  }
}
