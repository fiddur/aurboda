import type { ConfirmationProvider, ConfirmationResponse } from '@aurboda/api-spec'

import type { SignInFailure } from '../../state/auth'

export const APP_CANNOT_ASK =
  'This version of the app cannot ask for that here. Log out in the app and log in again, then do this within 30 minutes. Or update the app, or use a browser.'

export const BROWSER_WITHOUT_PASSKEYS =
  'This browser cannot use passkeys. Open Aurboda in a browser or on a device that has your passkey.'

export const NO_ANSWER = 'The server did not answer. Try again.'

export interface ConfirmView {
  password: boolean
  passkey: boolean
  providers: ConfirmationProvider[]
  /** What to do instead, when nothing can be offered here. */
  note: string | null
}

export type Ways = Pick<ConfirmationResponse, 'passkey' | 'password' | 'providers'>

export interface PromptPlace {
  embedded: boolean
  passkeys: boolean
  /** This browser holds another account by now, or none: a new tab would be signed in to that one. */
  otherAccount: boolean
  refusal: string
}

/** When the server did not say: all that can be offered without, and the server decides. */
const UNKNOWN_WAYS: Ways = { passkey: true, password: true, providers: [] }

const whatInstead = ({ passkey, providers }: Ways, { embedded, refusal }: PromptPlace): string => {
  if (embedded) return APP_CANNOT_ASK
  return passkey && providers.length === 0 ? BROWSER_WITHOUT_PASSKEYS : refusal
}

/** What the prompt offers. `ways` is null when the server did not say. */
export const confirmView = (ways: Ways | null, place: PromptPlace): ConfirmView => {
  const known = ways ?? UNKNOWN_WAYS
  const { embedded, otherAccount, passkeys } = place
  const offered: Ways = {
    passkey: known.passkey && passkeys && !embedded,
    password: known.password,
    providers: embedded || otherAccount ? [] : known.providers,
  }
  const some = offered.password || offered.passkey || offered.providers.length > 0
  return { ...offered, note: some ? null : whatInstead(known, place) }
}

export const passwordErrorText = ({ error, reason, status }: SignInFailure): string => {
  if (status === 401) return 'That password is not right. Try again.'
  return reason === 'no_answer' ? NO_ANSWER : error
}

export const passkeyErrorText = ({ error, reason }: SignInFailure): string => {
  if (reason === 'passkey_unused') return 'The passkey was not used. Try again, or pick another way.'
  return reason === 'no_answer' ? NO_ANSWER : error
}

export const otherAccountText = (other: string, user: string): string =>
  `That belongs to the account ${other}. Use one that belongs to ${user}.`
