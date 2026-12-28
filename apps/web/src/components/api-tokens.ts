import type {
  ApiToken,
  CreateApiTokenBody,
  SourceTokenScope,
  TokenScope,
  UpdateApiTokenBody,
  WriteTokenScope,
} from '@aurboda/api-spec'

import {
  isLoneTokenScope,
  isSourceTokenScope,
  isTokenScope,
  tokenScopeInfo,
  tokenScopes,
  tokenScopesAllow,
  writeTokenScopes,
} from '@aurboda/api-spec'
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

/** The first choice of the form: what the token is for. */
export type TokenUse = 'source' | 'read' | 'areas' | 'full'

/** The boxes under chosen parts. */
export const areaScopes = ['read', ...writeTokenScopes] as const

export type AreaScope = (typeof areaScopes)[number]

type Scopes = ApiToken['scopes']

/** What someone ticking the box could be surprised by, or null where the label says it all. */
export const writeAreaHelp: Readonly<Record<WriteTokenScope, string | null>> = {
  'write:activities':
    'Also routes, plans, tests, reminders and the rules that add activities. A check-in can log a body metric.',
  'write:body': null,
  'write:food': 'Also looks up foods and recipes elsewhere.',
  'write:journal': 'Also your comments on activities, meals and more.',
  'write:locations': null,
  'write:screen': null,
  'write:settings':
    'Also goals, dashboards, notifications, your public name and picture, who may follow you, keys of data sources, and tag mappings, which change activities.',
  'write:social':
    'Sharing can make any of your data public, whatever else is ticked, also by rules that share new activities.',
  'write:sources': 'An import or a sync can add, change and delete data of every kind.',
}

const isKnown = (scopes: readonly string[]): scopes is readonly TokenScope[] =>
  scopes.length > 0 && scopes.every(isTokenScope)

/** Whether a token can have just these: all known here, and a lone one alone. */
const canBeGiven = (scopes: readonly string[]): scopes is readonly TokenScope[] =>
  isKnown(scopes) && (scopes.length === 1 || !scopes.some(isLoneTokenScope))

const isSameAccess = (a: Scopes | undefined, b: Scopes | undefined): boolean =>
  a && b ? a.every((scope) => b.includes(scope)) && b.every((scope) => a.includes(scope)) : a === b

const inOrder = (scopes: readonly string[]): TokenScope[] =>
  tokenScopes.filter((scope) => scopes.includes(scope))

/** What a token may do. One with a scope this page does not know is limited, never full. */
export const tokenAccessLabel = (scopes: Scopes, isAdmin: boolean): string => {
  const known = scopes ?? (isAdmin ? ['account', 'admin'] : ['account'])
  if (!isKnown(known)) return 'Limited access'
  return inOrder(known)
    .map((scope) => tokenScopeInfo[scope].label)
    .join(' · ')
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

/** Every need these scopes open. Running the server says nothing for someone who does not. */
const opens = (scopes: Scopes, isAdmin: boolean): TokenScope[] =>
  tokenScopes.filter((need) => (need !== 'admin' || isAdmin) && tokenScopesAllow(scopes, need))

const without = (a: readonly TokenScope[], b: readonly TokenScope[]): TokenScope[] =>
  a.filter((scope) => !b.includes(scope))

/** `admin` counts when the token names it, whoever is asking: the page can be wrong about who is an admin. */
const accessChange = (from: Scopes, to: Scopes, isAdmin: boolean) => {
  const countsAdmin = isAdmin || (from?.includes('admin') ?? false)
  const [before, after] = [opens(from, countsAdmin), opens(to, countsAdmin)]
  return { gains: without(after, before), loses: without(before, after) }
}

/** The scopes that cover every recorded use, or null when no token can have just those. */
const scopesForUses = (used: readonly string[]): TokenScope[] | null => {
  if (!isKnown(used)) return null
  const needed = used.includes('account') ? used.filter((use) => use === 'account' || use === 'admin') : used
  return canBeGiven(needed) ? inOrder(needed) : null
}

const isFullAccess = (scopes: Scopes): boolean => scopes === null || isSameAccess(scopes, ['account'])

export interface LimitOffer {
  scopes: TokenScope[]
  text: string
  button: string
}

/** What a token with full access could be limited to, when its record is long enough to go by. */
export const limitOffer = (
  { expired, scopes, used_scopes, used_scopes_since }: ApiToken,
  now: Date,
  isAdmin: boolean,
): LimitOffer | null => {
  if (expired || used_scopes_since === null || !isFullAccess(scopes)) return null
  if (now.getTime() - Date.parse(used_scopes_since) < LIMIT_OFFER_DAYS * DAY_MS) return null
  const offered = scopesForUses(used_scopes)
  // Running the server is on record, and only an admin can give a token that.
  if (!offered || (offered.includes('admin') && !isAdmin)) return null
  const { gains, loses } = accessChange(scopes, offered, isAdmin)
  if (gains.length > 0 || loses.length === 0) return null
  const since = formatDate(used_scopes_since)
  const only = offered[0]!
  if (isSourceTokenScope(only)) {
    const { name } = tokenScopeInfo[only]
    return { button: `Limit to ${name}`, scopes: offered, text: `Only used for ${name} since ${since}.` }
  }
  if (only === 'account') {
    return {
      button: 'Take that away',
      scopes: offered,
      text: `It may run this server. It has been used since ${since}, but not for that.`,
    }
  }
  return {
    button: 'Limit to that',
    scopes: offered,
    text: `Only used for this since ${since}: ${tokenAccessLabel(offered, isAdmin)}.`,
  }
}

const wideningQuestion = (name: string, gains: readonly TokenScope[]): string => {
  if (gains.includes('admin')) return `Let "${name}" run this server?`
  return gains.includes('account') ? `Give "${name}" full access?` : `Change what "${name}" may do?`
}

/** What to ask before a token's access changes, or null when it does not. */
export const accessConfirmMessage = (
  name: string,
  from: Scopes,
  to: Scopes,
  isAdmin: boolean,
): string | null => {
  if (isSameAccess(from, to)) return null
  const { gains, loses } = accessChange(from, to, isAdmin)
  // What a scope this page does not know opened is lost too, unless the whole account is given.
  const losesUnknown = from !== null && !from.every(isTokenScope) && !tokenScopesAllow(to, 'account')
  const losesAny = loses.length > 0 || losesUnknown
  if (gains.length === 0 && !losesAny) return null
  if (gains.length === 0 && !losesUnknown && loses.join() === 'admin') {
    return `Stop "${name}" from running this server? Anything that uses it for that stops working.`
  }
  const can = tokenAccessLabel(to, isAdmin)
  const asked =
    gains.length === 0
      ? `Limit "${name}"? It can then only do this: ${can}.`
      : `${wideningQuestion(name, gains)} Anyone who has it can then do this: ${can}.`
  return losesAny ? `${asked} Anything that uses it for something else stops working.` : asked
}

export interface TokenForm {
  name: string
  use: TokenUse | null
  source: SourceTokenScope | null
  areas: readonly AreaScope[]
  /**
   * Whether it may run the server too: beside chosen areas, or with full access. Only an admin is asked. A token from
   * before that was asked has it whoever its owner is, who can become an admin.
   */
  admin: boolean
  expiry: ExpiryChoice
  /** `yyyy-MM-dd`, or empty; only read when the expiry is a date. */
  date: string
}

type AccessFields = Pick<TokenForm, 'admin' | 'areas' | 'source' | 'use'>

const NO_ACCESS: AccessFields = { admin: false, areas: ['read'], source: null, use: null }

export const emptyTokenForm: TokenForm = { ...NO_ACCESS, date: '', expiry: 'never', name: '' }

/** The choices a token stands for; none made when the form has none for it. */
const accessFieldsOf = (scopes: Scopes): AccessFields => {
  if (scopes === null) return { ...NO_ACCESS, admin: true, use: 'full' }
  if (!canBeGiven(scopes)) return NO_ACCESS
  const [only] = scopes.length === 1 ? scopes : []
  if (only === 'account') return { ...NO_ACCESS, use: 'full' }
  if (only === 'read') return { ...NO_ACCESS, use: 'read' }
  if (only && isSourceTokenScope(only)) return { ...NO_ACCESS, source: only, use: 'source' }
  const areas = areaScopes.filter((scope) => scopes.includes(scope))
  return { ...NO_ACCESS, admin: scopes.includes('admin'), areas, use: 'areas' }
}

export const tokenFormOf = ({ name, scopes }: ApiToken): TokenForm => ({
  ...accessFieldsOf(scopes),
  date: '',
  expiry: 'keep',
  name,
})

/** Another choice starts from its own defaults; back at the token's own one, from what the token has. */
export const chooseUse = (use: TokenUse, token?: ApiToken): AccessFields => {
  const own = token && accessFieldsOf(token.scopes)
  return own?.use === use ? own : { ...NO_ACCESS, use }
}

/** The scopes to ask for, or undefined while something is still to be chosen. */
export const chosenScopes = (
  { admin, areas, source, use }: AccessFields,
  isAdmin: boolean,
): CreateApiTokenBody['scopes'] => {
  const withAdmin = isAdmin && admin
  switch (use) {
    case null:
      return undefined
    case 'source':
      return source === null ? undefined : [source]
    case 'read':
      return ['read']
    case 'areas': {
      const scopes = inOrder(withAdmin ? [...areas, 'admin'] : areas)
      return scopes.length > 0 ? scopes : undefined
    }
    case 'full':
      return withAdmin ? null : ['account']
  }
}

/** Whether the date, if one is to be chosen, is one that is offered. */
const hasExpiry = ({ date, expiry }: TokenForm, now: Date): boolean =>
  expiry !== 'date' || isOfferedDate(date, now)

/** What to send for a new token, or null while something is still to be chosen. */
export const newTokenBody = (form: TokenForm, now: Date, isAdmin: boolean): CreateApiTokenBody | null => {
  const name = apiTokenName(form.name)
  const scopes = chosenScopes(form, isAdmin)
  if (name === null || scopes === undefined || !hasExpiry(form, now)) return null
  return { expires_at: expiryFor(form.expiry, form.date, now), name, scopes }
}

const isSameInstant = (a: string | null, b: string | null): boolean =>
  a === null || b === null ? a === b : Date.parse(a) === Date.parse(b)

const isSameChoice = (a: AccessFields, b: AccessFields): boolean =>
  a.use === b.use && a.source === b.source && a.admin === b.admin && isSameAccess([...a.areas], [...b.areas])

/** Only what the form changes, or null when that is nothing or the form is not complete. */
export const tokenPatch = (
  token: ApiToken,
  form: TokenForm,
  now: Date,
  isAdmin: boolean,
): UpdateApiTokenBody | null => {
  const name = apiTokenName(form.name)
  // Nothing is sent for a choice nobody made: the form cannot show every access as it is.
  const isChosen = !isSameChoice(form, tokenFormOf(token))
  const scopes = chosenScopes(form, isAdmin)
  if (name === null || (isChosen && scopes === undefined) || !hasExpiry(form, now)) return null
  const expires_at = expiryFor(form.expiry, form.date, now)
  const patch: UpdateApiTokenBody = {
    ...(name !== token.name && { name }),
    ...(isChosen && !isSameAccess(scopes, token.scopes) && { scopes }),
    ...(expires_at !== undefined && !isSameInstant(expires_at, token.expires_at) && { expires_at }),
  }
  return Object.keys(patch).length > 0 ? patch : null
}
