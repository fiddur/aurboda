import {
  OIDC_APP_CALLBACK_URL,
  OIDC_CONFIRM_PATH,
  type OidcClient,
  type OidcErrorCode,
  type OidcLink,
  type OidcPublicProvider,
  type OidcSignupBody,
  type OidcSignupInfoResponse,
} from '@aurboda/api-spec'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

import type { AccountSignupInput, AccountSignupResult } from './account-signup.ts'
import type { CentralDb } from './central-db.ts'
import type {
  OidcCodeKind,
  OidcCodeRecord,
  OidcFlowClient,
  OidcFlowRecord,
  OidcLinkRecord,
  OidcProviderRecord,
} from './central-oidc.ts'
import type { InvitationAuth } from './invitation.ts'
import type { LoginMethodCounter } from './login-methods.ts'
import type { OidcIdentity, OidcProviderClient } from './oidc-client.ts'
import type { WayInNotifier } from './way-in-notices.ts'

import { emailRecoveryHoldEnd } from './account-email.ts'
import { isValidUsername, signupGateRefusal } from './account-signup.ts'
import { LAST_LOGIN_METHOD_ERROR } from './login-methods.ts'
import { isOidcClientRefusedError } from './oidc-client.ts'

export const OIDC_FLOW_TTL_MS = 10 * 60 * 1000
export const OIDC_CODE_TTL_MS: Record<OidcCodeKind, number> = {
  link: 5 * 60 * 1000,
  login: 60 * 1000,
  signup: 5 * 60 * 1000,
}

/** A dynamic provider no account is linked to is pruned this long after its last use. */
export const DYNAMIC_PROVIDER_UNUSED_MS = 24 * 60 * 60 * 1000
/** Unlinked dynamic providers beyond the newest this many are pruned. */
export const DYNAMIC_PROVIDERS_KEPT = 200

/** When someone confirms it's them, the provider is asked to check again unless it just did. */
const CONFIRM_MAX_AGE_SECONDS = 60

export const hashOidcSecret = (value: string): string => createHash('sha256').update(value).digest('hex')

const verifierMatches = (verifier: string, verifierHash: string): boolean => {
  const given = Buffer.from(hashOidcSecret(verifier))
  const stored = Buffer.from(verifierHash)
  return given.length === stored.length && timingSafeEqual(given, stored)
}

const newRandomToken = (): string => randomBytes(32).toString('base64url')

export type OidcStartTarget =
  | { intent: 'login'; invitation?: string; client?: OidcClient; confirm?: boolean; login_hint?: string }
  | { intent: 'link'; username: string; client?: OidcClient; login_hint?: string }

export type OidcStartResult =
  | { ok: true; authorization_url: string; verifier: string }
  | { ok: false; status: 404 | 502; error: string }

export type OidcExchangeResult =
  | { ok: true; token: string; is_admin: boolean; username: string }
  | { ok: false }

export type OidcSignupInfoResult =
  | { ok: true; info: Required<Omit<OidcSignupInfoResponse, 'success' | 'error'>> }
  | { ok: false }

export type OidcSignupResult =
  | { ok: true; token: string; is_admin: boolean; username: string }
  | { ok: false; status: 400 | 403 | 409 | 500; error: string }
  | { ok: false; status: 429; error: string; retry_after_seconds: number }

export const OIDC_SIGNUP_UNFINISHED_ERROR = 'Could not finish the sign-up; try again'

export type OidcLinkCompleteResult = { ok: true } | { ok: false; status: 400 | 409; error: string }

export const OIDC_LINK_EXPIRED_ERROR = 'This link has expired; start again from Settings'

export const OIDC_EMAIL_IN_USE_ERROR =
  'An account here already has that email address. Log in to it, then link this sign-in under Settings → Linked sign-in providers.'

export type OidcUnlinkResult = { ok: true } | { ok: false; status: 404 | 409; error: string }

export interface OidcServiceDeps {
  store: Pick<
    CentralDb,
    | 'getOidcLinkBySubject'
    | 'getOidcProvider'
    | 'getSignupMode'
    | 'insertOidcLink'
    | 'isAdmin'
    | 'getAccountByVerifiedEmail'
    | 'listOidcLinksForUser'
    | 'listOidcProviders'
    | 'markEmailVerified'
    | 'deleteOidcLink'
    | 'expireDynamicOidcRegistration'
    | 'peekOidcCode'
    | 'pruneDynamicOidcProviders'
    | 'pruneOidcFlows'
    | 'recordOidcLogin'
    | 'saveOidcCode'
    | 'saveOidcFlow'
    | 'setPasswordLogin'
    | 'setUserEmail'
    | 'takeOidcCode'
    | 'takeOidcFlow'
  >
  discover: (provider: OidcProviderRecord) => Promise<OidcProviderClient>
  /** Registers a dynamic provider again when its registration has expired; resolves to the provider to use. */
  ensureRegistered: (provider: OidcProviderRecord) => Promise<OidcProviderRecord>
  /** The admin switch for providers found from the email (`oidc_dynamic_registration`). */
  dynamicEnabled: () => Promise<boolean>
  /** Whether discovery for this exact address leads to the provider's issuer (`OidcDiscovery.vouchesFor`). */
  vouchesFor: (provider: Pick<OidcProviderRecord, 'issuer'>, email: string) => Promise<boolean>
  invitationAuth: Pick<InvitationAuth, 'validateInvitationToken'>
  createAccount: (input: AccountSignupInput) => Promise<AccountSignupResult>
  /** Removes an account `createAccount` made moments ago: its role, its database and its central rows. */
  discardAccount: (username: string) => Promise<void>
  /** The admins' "New signup" notice, sent once the identity is linked. */
  notifyAdminsOfSignup: (username: string) => void
  /** Tells the admins that a sign-up left an account that has no way to sign in. */
  notifyAdminsOfUnfinishedSignup: (username: string) => void
  /** Records an event in the account's own audit log. */
  audit: (username: string, message: string, details?: Record<string, unknown>) => Promise<void>
  /** Records an event in every admin's own audit log but `exclude`'s; it outlives a rolled-back account. */
  auditAdmins: (
    level: 'warn' | 'error',
    message: string,
    details: Record<string, unknown>,
    exclude: string,
  ) => Promise<void>
  usernameTaken: (username: string) => Promise<boolean>
  loginMethods: LoginMethodCounter
  wayInChanged: WayInNotifier
  createSessionToken: (username: string, issuedAt: Date) => Promise<string>
  startEmailVerification?: (username: string) => void
  redirectUri: string
  webHost: string
  now?: () => Date
  randomToken?: () => string
  log?: Pick<Console, 'error' | 'warn'>
}

export interface OidcService {
  listPublicProviders: () => Promise<OidcPublicProvider[]>
  start: (providerId: string, target: OidcStartTarget) => Promise<OidcStartResult>
  /** Where to send the browser after the provider's redirect: a web page, or the app's scheme for an app flow. */
  callback: (params: URLSearchParams) => Promise<string>
  exchange: (code: string, verifier: string) => Promise<OidcExchangeResult>
  signupInfo: (code: string) => Promise<OidcSignupInfoResult>
  signup: (body: OidcSignupBody) => Promise<OidcSignupResult>
  /** Links the identity of a `link` code to `username`, the signed-in user who started the flow. */
  completeLink: (username: string, code: string, verifier: string) => Promise<OidcLinkCompleteResult>
  listLinks: (username: string) => Promise<{ links: OidcLink[]; login_methods: number }>
  unlink: (username: string, id: string) => Promise<OidcUnlinkResult>
}

/** The email's local part reduced to the username rule, or '' when nothing valid is left. */
export const usernameFromEmail = (email: string | null | undefined): string => {
  const local = (email ?? '').split('@')[0].toLowerCase()
  const reduced = local
    .replaceAll(/[^a-z0-9_]+/g, '_')
    .replaceAll(/_+/g, '_')
    .replace(/^[^a-z]+/, '')
    .slice(0, 31)
    .replace(/_+$/, '')
  return isValidUsername(reduced) ? reduced : ''
}

/** Whether the identity passes the provider's email domain rule (any identity when it lists none). */
export const emailDomainAllowed = (
  provider: Pick<OidcProviderRecord, 'allowed_email_domains'>,
  identity: OidcIdentity,
) => {
  if (provider.allowed_email_domains.length === 0) return true
  if (identity.email_verified !== true || !identity.email) return false
  const domain = identity.email.slice(identity.email.lastIndexOf('@') + 1).toLowerCase()
  return provider.allowed_email_domains.some((allowed) => allowed.toLowerCase() === domain)
}

/**
 * Any domain can run an issuer and claim any address is verified, so a dynamic provider's word
 * counts only for an address whose own discovery leads to it, checked now; a domain in
 * `discovered_domains` is not enough, since one user of a domain may control their own WebFinger.
 */
export const trustedIdentity = async (
  provider: Pick<OidcProviderRecord, 'dynamic' | 'issuer'>,
  identity: OidcIdentity,
  vouchesFor: OidcServiceDeps['vouchesFor'],
): Promise<OidcIdentity> => {
  if (!provider.dynamic || identity.email_verified !== true) return identity
  const email = identity.email ?? ''
  const vouched = email.includes('@') && (await vouchesFor(provider, email).catch(() => false))
  return vouched ? identity : { ...identity, email_verified: false }
}

const isConfirming = ({ client }: Pick<OidcFlowRecord, 'client'>): boolean =>
  client === 'confirm' || client === 'app_confirm'

const flowClient = (client: OidcClient | undefined, confirming: boolean): OidcFlowClient | null => {
  if (confirming) return client === 'app' ? 'app_confirm' : 'confirm'
  return client ?? null
}

interface ReturnAddress {
  error: (code: OidcErrorCode) => string
  code: (kind: OidcCodeKind, code: string) => string
}

const APP_CODE_PARAMS: Record<OidcCodeKind, string> = {
  link: 'link_code',
  login: 'code',
  signup: 'signup_code',
}

const WEB_CODE_PATHS: Record<OidcCodeKind, string> = {
  link: '/settings/oidc-link',
  login: '/login/oidc',
  signup: '/signup/oidc',
}

const serializeLink = (link: OidcLinkRecord): OidcLink => ({
  created_at: link.created_at.toISOString(),
  email: link.email,
  id: link.id,
  last_login_at: link.last_login_at?.toISOString() ?? null,
  provider_display_name: link.provider_display_name,
  provider_enabled: link.provider_enabled,
  provider_id: link.provider_id,
})

export const createOidcService = (deps: OidcServiceDeps): OidcService => {
  const { store } = deps
  const now = deps.now ?? (() => new Date())
  const randomToken = deps.randomToken ?? newRandomToken
  const log = deps.log ?? console
  const web = deps.webHost.replace(/\/+$/, '')

  const loginError = (code: OidcErrorCode) => `${web}/login?oidc_error=${code}`

  /** Where the browser goes once the provider has answered. */
  const returnTo = ({ client, intent }: Pick<OidcFlowRecord, 'client' | 'intent'>): ReturnAddress => {
    if (client === 'app' || client === 'app_confirm') {
      return {
        code: (kind, code) => `${OIDC_APP_CALLBACK_URL}?${APP_CODE_PARAMS[kind]}=${encodeURIComponent(code)}`,
        error: (code) => `${OIDC_APP_CALLBACK_URL}?error=${code}`,
      }
    }
    if (client === 'confirm') {
      return {
        code: (_kind, code) => `${web}${OIDC_CONFIRM_PATH}#code=${encodeURIComponent(code)}`,
        error: (code) => `${web}${OIDC_CONFIRM_PATH}?oidc_error=${code}`,
      }
    }
    return {
      code: (kind, code) => `${web}${WEB_CODE_PATHS[kind]}#code=${encodeURIComponent(code)}`,
      error:
        intent === 'link' ? (code) => `${web}/settings?oidc_error=${code}#sign-in-providers` : loginError,
    }
  }

  const isFresh = (createdAt: Date, ttlMs: number) => now().getTime() - createdAt.getTime() <= ttlMs

  const prune = () => {
    const at = now().getTime()
    void store
      .pruneOidcFlows(new Date(at - OIDC_FLOW_TTL_MS), new Date(at - OIDC_CODE_TTL_MS.signup))
      .catch((error: unknown) => log.warn('⚠️ Pruning old OIDC flows failed:', error))
    void store
      .pruneDynamicOidcProviders(new Date(at - DYNAMIC_PROVIDER_UNUSED_MS), DYNAMIC_PROVIDERS_KEPT)
      .catch((error: unknown) => log.warn('⚠️ Pruning unused dynamic OIDC providers failed:', error))
  }

  /** A provider found from an email makes no new account or link while the admin switch is off. */
  const dynamicBlocked = async (provider: OidcProviderRecord) =>
    provider.dynamic && !provider.show_on_login && !(await deps.dynamicEnabled())

  /** A verified provider email that an account here has verified already makes no second account. */
  const emailInUse = async (email: string | null | undefined, verified: boolean) =>
    verified && !!email && (await store.getAccountByVerifiedEmail(email)) !== null

  const issueCode = async (
    kind: OidcCodeKind,
    provider: OidcProviderRecord,
    identity: OidcIdentity,
    fields: Pick<OidcCodeRecord, 'answered_at' | 'invitation' | 'username' | 'verifier_hash'>,
  ): Promise<string> => {
    const code = randomToken()
    await store.saveOidcCode({
      answered_at: fields.answered_at,
      code_hash: hashOidcSecret(code),
      created_at: now(),
      email: identity.email ?? null,
      email_verified: identity.email_verified === true,
      invitation: fields.invitation,
      issuer: identity.iss,
      kind,
      name: identity.name ?? null,
      provider_id: provider.id,
      subject: identity.sub,
      username: fields.username,
      verifier_hash: fields.verifier_hash,
    })
    return code
  }

  const freshCode = (code: OidcCodeRecord | null, kind: OidcCodeKind): code is OidcCodeRecord =>
    code !== null && code.kind === kind && isFresh(code.created_at, OIDC_CODE_TTL_MS[kind])

  const ownCode = (
    code: OidcCodeRecord | null,
    kind: OidcCodeKind,
    verifier: string,
  ): code is OidcCodeRecord => freshCode(code, kind) && verifierMatches(verifier, code.verifier_hash)

  const enabledProvider = async (id: string) => {
    const provider = await store.getOidcProvider(id)
    return provider?.enabled ? provider : null
  }

  const identify = async (
    provider: OidcProviderRecord,
    flow: OidcFlowRecord,
    params: URLSearchParams,
    state: string,
  ): Promise<OidcIdentity | null> => {
    try {
      const client = await deps.discover(provider)
      const callbackUrl = new URL(deps.redirectUri)
      for (const [key, value] of params) callbackUrl.searchParams.append(key, value)
      return await client.exchange(callbackUrl, {
        codeVerifier: flow.code_verifier,
        nonce: flow.nonce,
        state,
      })
    } catch (error) {
      log.warn(`⚠️ OIDC sign-in with ${provider.id} failed:`, error)
      if (provider.dynamic && isOidcClientRefusedError(error)) {
        await store
          .expireDynamicOidcRegistration(provider.id, now())
          .catch((expireError: unknown) =>
            log.warn(`⚠️ Marking the registration with ${provider.id} expired failed:`, expireError),
          )
      }
      return null
    }
  }

  const issueLinkCode = async (
    provider: OidcProviderRecord,
    flow: OidcFlowRecord,
    identity: OidcIdentity,
    answeredAt: Date,
  ) => {
    if (!flow.username) return returnTo(flow).error('failed')
    const code = await issueCode('link', provider, identity, {
      answered_at: answeredAt,
      invitation: null,
      username: flow.username,
      verifier_hash: flow.verifier_hash,
    })
    return returnTo(flow).code('link', code)
  }

  const completeLogin = async (
    provider: OidcProviderRecord,
    flow: OidcFlowRecord,
    identity: OidcIdentity,
    answeredAt: Date,
  ) => {
    const address = returnTo(flow)
    const existing = await store.getOidcLinkBySubject(identity.iss, identity.sub)
    if (existing) {
      await store.recordOidcLogin(existing.id, identity.email ?? null, now())
      const code = await issueCode('login', provider, identity, {
        answered_at: answeredAt,
        invitation: null,
        username: existing.username,
        verifier_hash: flow.verifier_hash,
      })
      return address.code('login', code)
    }
    if (isConfirming(flow) || !provider.allow_signup || (await dynamicBlocked(provider))) {
      return address.error('not_linked')
    }
    if (await signupGateRefusal({ centralDb: store, invitationAuth: deps.invitationAuth }, flow.invitation)) {
      return address.error('signup_closed')
    }
    if (await emailInUse(identity.email, identity.email_verified === true)) {
      return address.error('email_in_use')
    }
    const code = await issueCode('signup', provider, identity, {
      answered_at: answeredAt,
      invitation: flow.invitation,
      username: null,
      verifier_hash: flow.verifier_hash,
    })
    return address.code('signup', code)
  }

  return {
    callback: async (params) => {
      const answeredAt = now()
      const state = params.get('state')
      if (!state) return loginError('expired')
      const flow = await store.takeOidcFlow(hashOidcSecret(state))
      if (!flow) return loginError('expired')
      const fail = returnTo(flow).error
      if (!isFresh(flow.created_at, OIDC_FLOW_TTL_MS)) {
        return flow.client === 'confirm' ? fail('expired') : loginError('expired')
      }
      if (params.get('error')) return fail('failed')

      const provider = await enabledProvider(flow.provider_id)
      if (!provider) return fail('failed')
      const identified = await identify(provider, flow, params, state)
      if (!identified) return fail('failed')
      if (provider.dynamic && identified.iss !== provider.issuer) return fail('failed')
      const identity = await trustedIdentity(provider, identified, deps.vouchesFor)
      if (!emailDomainAllowed(provider, identity)) return fail('domain_not_allowed')

      return flow.intent === 'link'
        ? issueLinkCode(provider, flow, identity, answeredAt)
        : completeLogin(provider, flow, identity, answeredAt)
    },

    completeLink: async (username, code, verifier) => {
      const record = await store.takeOidcCode(hashOidcSecret(code))
      if (!ownCode(record, 'link', verifier) || record.username !== username) {
        return { error: OIDC_LINK_EXPIRED_ERROR, ok: false, status: 400 }
      }
      const provider = await enabledProvider(record.provider_id)
      if (!provider || (await dynamicBlocked(provider))) {
        return { error: OIDC_LINK_EXPIRED_ERROR, ok: false, status: 400 }
      }
      const alreadyLinked = {
        error: 'This sign-in is linked to another account already',
        ok: false,
        status: 409,
      } as const
      const existing = await store.getOidcLinkBySubject(record.issuer, record.subject)
      if (existing) return existing.username === username ? { ok: true } : alreadyLinked
      const inserted = await store.insertOidcLink({
        email: record.email,
        issuer: record.issuer,
        provider_id: record.provider_id,
        subject: record.subject,
        username,
      })
      if (!inserted) return alreadyLinked
      await deps.wayInChanged(username, 'provider_linked', provider.display_name)
      return { ok: true }
    },

    exchange: async (code, verifier) => {
      const record = await store.takeOidcCode(hashOidcSecret(code))
      if (!ownCode(record, 'login', verifier) || !record.username) return { ok: false }
      const link = await store.getOidcLinkBySubject(record.issuer, record.subject)
      if (link?.username !== record.username) return { ok: false }
      return {
        is_admin: await store.isAdmin(record.username),
        ok: true,
        // Counts from the provider's answer, so sessions ended since then end this one too.
        token: await deps.createSessionToken(record.username, record.answered_at ?? record.created_at),
        username: record.username,
      }
    },

    listLinks: async (username) => {
      const [links, loginMethods] = await Promise.all([
        store.listOidcLinksForUser(username),
        deps.loginMethods(username),
      ])
      return { links: links.map(serializeLink), login_methods: loginMethods }
    },

    listPublicProviders: async () =>
      (await store.listOidcProviders())
        .filter((provider) => provider.enabled && (!provider.dynamic || provider.show_on_login))
        .map((provider) => ({
          allow_signup: provider.allow_signup,
          display_name: provider.display_name,
          id: provider.id,
          preset: provider.preset,
        })),

    signup: async ({ code, verifier, username, display_name }) => {
      const codeHash = hashOidcSecret(code)
      const record = await store.takeOidcCode(codeHash)
      const expired = {
        error: 'This sign-up link has expired; start again from the sign-up page',
        ok: false as const,
        status: 400 as const,
      }
      if (!ownCode(record, 'signup', verifier)) return expired
      const provider = await enabledProvider(record.provider_id)
      if (!provider || !provider.allow_signup || (await dynamicBlocked(provider))) return expired
      if (await store.getOidcLinkBySubject(record.issuer, record.subject)) {
        return {
          error: 'This identity is linked to an account already; log in instead',
          ok: false,
          status: 409,
        }
      }
      if (await emailInUse(record.email, record.email_verified)) {
        return { error: OIDC_EMAIL_IN_USE_ERROR, ok: false, status: 409 }
      }

      const created = await deps.createAccount({
        display_name,
        invitation: record.invitation ?? undefined,
        notify_admins: false,
        password: randomToken(),
        username,
      })
      if (!created.ok) {
        await store.saveOidcCode(record)
        return created
      }

      const logFailure = (step: string) => (error: unknown) =>
        log.error(`⚠️ OIDC signup of ${username}: ${step} failed:`, error)
      await store.setPasswordLogin(username, false).catch(logFailure('marking the password unused'))
      const link = await store
        .insertOidcLink({
          email: record.email,
          issuer: record.issuer,
          provider_id: provider.id,
          subject: record.subject,
          username,
        })
        .catch(logFailure('linking the identity'))
      if (!link) {
        const unfinished = { error: OIDC_SIGNUP_UNFINISHED_ERROR, ok: false as const, status: 500 as const }
        try {
          await deps.discardAccount(username)
        } catch (error) {
          log.error(
            `⚠️ OIDC signup of ${username}: the identity was not linked and rolling back failed:`,
            error,
          )
          deps.notifyAdminsOfUnfinishedSignup(username)
          await deps.audit(
            username,
            'Single sign-on sign-up could not link the identity; the account was kept',
            {
              provider_id: provider.id,
            },
          )
          await deps.auditAdmins(
            'error',
            `Single sign-on sign-up of ${username} through ${provider.display_name} could not link the identity and rolling back failed; the account was kept`,
            { provider_id: provider.id, username },
            username,
          )
          return unfinished
        }
        log.warn(`⚠️ OIDC signup of ${username}: the identity was not linked; the account was rolled back`)
        await deps.auditAdmins(
          'warn',
          `Single sign-on sign-up of ${username} through ${provider.display_name} could not link the identity; the account was rolled back`,
          { provider_id: provider.id, username },
          username,
        )
        await store.saveOidcCode(record).catch(logFailure('keeping the code for another try'))
        return unfinished
      }
      deps.notifyAdminsOfSignup(username)
      if (record.email) {
        const email = record.email
        await (async () => {
          if (!(await store.setUserEmail(username, email, emailRecoveryHoldEnd(now())))) return
          if (record.email_verified) await store.markEmailVerified(username, email)
          else deps.startEmailVerification?.(username)
        })().catch(logFailure('saving the email'))
      }
      return { is_admin: created.is_admin, ok: true, token: created.token, username }
    },

    signupInfo: async (code) => {
      const record = await store.peekOidcCode(hashOidcSecret(code))
      if (!freshCode(record, 'signup')) return { ok: false }
      const provider = await enabledProvider(record.provider_id)
      if (!provider) return { ok: false }
      const suggestion = usernameFromEmail(record.email)
      return {
        info: {
          display_name: record.name ?? '',
          email: record.email ?? '',
          provider_display_name: provider.display_name,
          suggested_username: suggestion && !(await deps.usernameTaken(suggestion)) ? suggestion : '',
        },
        ok: true,
      }
    },

    start: async (providerId, target) => {
      const found = await enabledProvider(providerId)
      const unknown = { error: 'Unknown sign-in provider', ok: false, status: 404 } as const
      if (!found) return unknown
      if (target.intent === 'link' && (await dynamicBlocked(found))) return unknown
      prune()
      let provider: OidcProviderRecord
      let client: OidcProviderClient
      try {
        provider = await deps.ensureRegistered(found)
        client = await deps.discover(provider)
      } catch (error) {
        log.warn(`⚠️ OIDC discovery for ${found.id} failed:`, error)
        return { error: 'The sign-in provider could not be reached', ok: false, status: 502 }
      }
      const state = randomToken()
      const nonce = randomToken()
      const codeVerifier = randomToken()
      const verifier = randomToken()
      const confirming = target.intent === 'login' && target.confirm === true
      let url: string
      try {
        url = await client.authorizationUrl({
          codeVerifier,
          loginHint: target.login_hint,
          maxAgeSeconds: confirming ? CONFIRM_MAX_AGE_SECONDS : undefined,
          nonce,
          redirectUri: deps.redirectUri,
          state,
        })
      } catch (error) {
        log.warn(`⚠️ OIDC authorization URL for ${provider.id} refused:`, error)
        return { error: 'The sign-in provider could not be reached', ok: false, status: 502 }
      }
      await store.saveOidcFlow({
        client: flowClient(target.client, confirming),
        code_verifier: codeVerifier,
        created_at: now(),
        intent: target.intent,
        invitation: target.intent === 'login' ? (target.invitation ?? null) : null,
        nonce,
        provider_id: provider.id,
        state_hash: hashOidcSecret(state),
        username: target.intent === 'link' ? target.username : null,
        verifier_hash: hashOidcSecret(verifier),
      })
      return { authorization_url: url, ok: true, verifier }
    },

    unlink: async (username, id) => {
      const link = (await store.listOidcLinksForUser(username)).find((candidate) => candidate.id === id)
      if (!link) return { error: 'Link not found', ok: false, status: 404 }
      if ((await deps.loginMethods(username)) - (link.provider_enabled ? 1 : 0) <= 0) {
        return { error: LAST_LOGIN_METHOD_ERROR, ok: false, status: 409 }
      }
      if (!(await store.deleteOidcLink(username, id))) {
        return { error: 'Link not found', ok: false, status: 404 }
      }
      await deps.wayInChanged(username, 'provider_unlinked', link.provider_display_name)
      return { ok: true }
    },
  }
}
