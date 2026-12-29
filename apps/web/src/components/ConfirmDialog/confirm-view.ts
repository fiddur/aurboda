import type { ConfirmationProvider, ConfirmationResponse } from '@aurboda/api-spec'

import type { NativeConfirmError } from '../../embed'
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
  /** The app around the page signs in for it. An older app does not. */
  appSignsIn: boolean
  passkeys: boolean
  /** This browser, or the app around the page, holds another account, or none: it would sign in to that one. */
  otherAccount: boolean
  refusal: string
}

/** When the server did not say: all that can be offered without, and the server decides. */
const UNKNOWN_WAYS: Ways = { passkey: true, password: true, providers: [] }

const whatInstead = (
  { passkey, providers }: Ways,
  { appSignsIn, embedded, refusal }: PromptPlace,
): string => {
  if (embedded) return appSignsIn ? refusal : APP_CANNOT_ASK
  return passkey && providers.length === 0 ? BROWSER_WITHOUT_PASSKEYS : refusal
}

/** What the prompt offers. `ways` is null when the server did not say. */
export const confirmView = (ways: Ways | null, place: PromptPlace): ConfirmView => {
  const known = ways ?? UNKNOWN_WAYS
  const { appSignsIn, embedded, otherAccount, passkeys } = place
  const appCan = appSignsIn && !otherAccount
  const offered: Ways = {
    passkey: known.passkey && (embedded ? appCan : passkeys),
    password: known.password,
    providers: (embedded ? appCan : !otherAccount) ? known.providers : [],
  }
  const some = offered.password || offered.passkey || offered.providers.length > 0
  return { ...offered, note: some ? null : whatInstead(known, place) }
}

export const passwordErrorText = ({ error, reason, status }: SignInFailure): string => {
  if (status === 401) return 'That password is not right. Try again.'
  return reason === 'no_answer' ? NO_ANSWER : error
}

const PASSKEY_UNUSED = 'The passkey was not used. Try again, or pick another way.'

export const passkeyErrorText = ({ error, reason }: SignInFailure): string => {
  if (reason === 'passkey_unused') return PASSKEY_UNUSED
  return reason === 'no_answer' ? NO_ANSWER : error
}

export const otherAccountText = (other: string | undefined, user: string): string =>
  `That belongs to ${other ? `the account ${other}` : 'another account'}. Use one that belongs to ${user}.`

/** Null when there is nothing to say: the person has asked the app for something else since. */
export const appErrorText = (
  { code, message, username }: NativeConfirmError,
  user: string,
): string | null => {
  switch (code) {
    case 'cancelled':
      return PASSKEY_UNUSED
    case 'no_answer':
      return NO_ANSWER
    case 'not_linked':
      return 'That sign-in is not linked to your account. Try again with the one you linked.'
    case 'other_account':
      return otherAccountText(username, user)
    case 'replaced':
      return null
    default:
      return message
  }
}
