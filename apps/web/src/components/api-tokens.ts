import type { ApiToken, CreateApiTokenBody, SourceTokenScope, UpdateApiTokenBody } from '@aurboda/api-spec'

import { fullAccessLabel, isSourceTokenScope, isTokenScope, tokenScopeInfo } from '@aurboda/api-spec'
import { format } from 'date-fns'

const DAY_MS = 86_400_000

const formatDate = (iso: string): string =>
  new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' })

export const formatTokenDate = (iso: string | null): string =>
  iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'Never'

export const revokeConfirmMessage = (name: string): string =>
  `Revoke "${name}"? Anything using it stops working.`

/** The name for a new token, or null while it is blank or too long to be accepted. */
export const apiTokenName = (input: string): string | null => {
  const name = input.trim()
  return name.length > 0 && name.length <= 100 ? name : null
}

export type TokenAccess = SourceTokenScope | 'full'

const onlyScope = (scopes: readonly string[]): string => (scopes.length === 1 ? scopes[0]! : '')

/** What a token may do. One this page does not know is limited, never full. */
export const tokenAccessLabel = (scopes: ApiToken['scopes']): string => {
  if (scopes === null) return fullAccessLabel
  const scope = onlyScope(scopes)
  return isTokenScope(scope) ? tokenScopeInfo[scope].label : 'Limited access'
}

/** The choice of the form a token stands for, or null when the form has none for it. */
export const tokenAccessOf = (scopes: ApiToken['scopes']): TokenAccess | null => {
  if (scopes === null) return 'full'
  const scope = onlyScope(scopes)
  return isSourceTokenScope(scope) ? scope : null
}

export type ExpiryChoice = 'keep' | 'never' | '7' | '30' | '90' | 'date'

/**
 * The dates a token may be given, in the browser's time zone, inside the server's bounds of 1 hour and 10 years.
 * Two days short of the latter, which the server counts in UTC: a leap day or a clock change can take up one.
 */
export const expiryDateBounds = (now: Date): { min: string; max: string } => {
  const [year, month, day] = [now.getFullYear(), now.getMonth(), now.getDate()]
  return {
    max: format(new Date(year + 10, month, day - 2), 'yyyy-MM-dd'),
    min: format(new Date(year, month, day + 1), 'yyyy-MM-dd'),
  }
}

export const isOfferedDate = (date: string, now: Date): boolean => {
  const { max, min } = expiryDateBounds(now)
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && date >= min && date <= max
}

/** Counted back from the next day: 23:59 comes twice on the day that ends an hour back. */
const endOfLocalDay = (date: string): Date => {
  const [year, month, day] = date.split('-').map(Number)
  return new Date(new Date(year!, month! - 1, day! + 1).getTime() - 1)
}

/** The `expires_at` to send: null for never, undefined to leave it as it is. `date` has to be an offered one. */
export const expiryFor = (choice: ExpiryChoice, date: string, now: Date): string | null | undefined => {
  if (choice === 'keep') return undefined
  if (choice === 'never') return null
  if (choice === 'date') return endOfLocalDay(date).toISOString()
  return new Date(now.getTime() + Number(choice) * DAY_MS).toISOString()
}

type TokenExpiry = Pick<ApiToken, 'expired' | 'expires_at'>

export const expiryLabel = ({ expired, expires_at }: TokenExpiry): string => {
  if (expires_at === null) return 'Never expires'
  const date = formatTokenDate(expires_at)
  return expired ? `Expired ${date}. It leaves this list 30 days after that.` : `Expires ${date}`
}

export const keepExpiryLabel = ({ expired, expires_at }: TokenExpiry): string => {
  if (expires_at === null) return 'Keep (never expires)'
  return `Keep (${expired ? 'expired' : 'expires'} ${formatTokenDate(expires_at)})`
}

/** Longer than any month, so that a script that runs once a month has shown itself. */
export const LIMIT_OFFER_DAYS = 35

/** The one source a full token could be limited to, when its record is long enough to go by. */
export const limitOffer = (
  { expired, scopes, used_scopes, used_scopes_since }: ApiToken,
  now: Date,
): { scope: SourceTokenScope; text: string } | null => {
  if (scopes !== null || expired || used_scopes_since === null) return null
  const scope = onlyScope(used_scopes)
  if (!isSourceTokenScope(scope)) return null
  if (now.getTime() - Date.parse(used_scopes_since) < LIMIT_OFFER_DAYS * DAY_MS) return null
  return {
    scope,
    text: `Only used for ${tokenScopeInfo[scope].name} since ${formatDate(used_scopes_since)}.`,
  }
}

/** What to ask before a token's access changes, or null when it does not. */
export const accessConfirmMessage = (
  name: string,
  from: TokenAccess | null,
  to: TokenAccess | null,
): string | null => {
  if (to === null || to === from) return null
  return to === 'full'
    ? `Give "${name}" full access? Anyone who has it can then read and change all your data.`
    : `Limit "${name}" to ${tokenScopeInfo[to].name}? Anything else using it stops working.`
}

export interface TokenForm {
  name: string
  /** `source` once one data source is chosen, but not yet which. */
  access: TokenAccess | 'source' | null
  expiry: ExpiryChoice
  /** `yyyy-MM-dd`, or empty; only read when the expiry is a date. */
  date: string
}

export const emptyTokenForm: TokenForm = { access: null, date: '', expiry: 'never', name: '' }

export const tokenFormOf = ({ name, scopes }: ApiToken): TokenForm => ({
  access: tokenAccessOf(scopes),
  date: '',
  expiry: 'keep',
  name,
})

const scopesFor = (access: TokenAccess): CreateApiTokenBody['scopes'] => (access === 'full' ? null : [access])

/** Whether the date, if one is to be chosen, is one that is offered. */
const hasExpiry = ({ date, expiry }: TokenForm, now: Date): boolean =>
  expiry !== 'date' || isOfferedDate(date, now)

/** What to send for a new token, or null while something is still to be chosen. */
export const newTokenBody = (form: TokenForm, now: Date): CreateApiTokenBody | null => {
  const { access, date, expiry } = form
  const name = apiTokenName(form.name)
  if (name === null || access === null || access === 'source' || !hasExpiry(form, now)) return null
  return { expires_at: expiryFor(expiry, date, now), name, scopes: scopesFor(access) }
}

const isSameInstant = (a: string | null, b: string | null): boolean =>
  a === null || b === null ? a === b : Date.parse(a) === Date.parse(b)

/** Only what the form changes, or null when that is nothing or the form is not complete. */
export const tokenPatch = (token: ApiToken, form: TokenForm, now: Date): UpdateApiTokenBody | null => {
  const { access, date, expiry } = form
  const name = apiTokenName(form.name)
  if (name === null || access === 'source' || !hasExpiry(form, now)) return null
  const expires_at = expiryFor(expiry, date, now)
  const patch: UpdateApiTokenBody = {
    ...(name !== token.name && { name }),
    ...(access !== null && access !== tokenAccessOf(token.scopes) && { scopes: scopesFor(access) }),
    ...(expires_at !== undefined && !isSameInstant(expires_at, token.expires_at) && { expires_at }),
  }
  return Object.keys(patch).length > 0 ? patch : null
}
