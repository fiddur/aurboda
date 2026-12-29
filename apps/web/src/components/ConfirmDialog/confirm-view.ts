import type { ConfirmationResponse } from '@aurboda/api-spec'

import type { SignInFailure } from '../../state/auth'

export const APP_CANNOT_ASK =
  'This version of the app cannot ask for that here. Log out in the app and log in again, then do this within 30 minutes. Or update the app, or use a browser.'

export const BROWSER_WITHOUT_PASSKEYS =
  'This browser cannot use passkeys. Open Aurboda in a browser or on a device that has your passkey.'

const NO_ANSWER = 'The server did not answer. Try again.'

export interface ConfirmView {
  password: boolean
  passkey: boolean
  /** What to do instead, when nothing can be offered here. */
  note: string | null
}

/** What the prompt offers. `ways` is null when the server did not say: then all there is, and the server decides. */
export const confirmView = (
  ways: Pick<ConfirmationResponse, 'passkey' | 'password' | 'providers'> | null,
  { embedded, passkeys, refusal }: { embedded: boolean; passkeys: boolean; refusal: string },
): ConfirmView => {
  const password = ways?.password ?? true
  const passkey = (ways?.passkey ?? true) && passkeys && !embedded
  if (password || passkey) return { note: null, passkey, password }
  const onlyPasskeys = ways?.passkey === true && ways.providers.length === 0
  const note = embedded ? APP_CANNOT_ASK : onlyPasskeys ? BROWSER_WITHOUT_PASSKEYS : refusal
  return { note, passkey, password }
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
