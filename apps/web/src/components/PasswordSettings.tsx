import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'preact/hooks'

import { handBackAuthToNative, isEmbedded } from '../embed'
import { apiErrorMessage, changeMyPassword, fetchOidcLinks, removeMyPassword } from '../state/api'
import { listPasskeys } from '../state/api/webauthn'
import { ensureStatusLoaded, passwordSignIn } from '../state/auth'
import {
  canRemovePassword,
  passkeyAdvice,
  passwordChangedMessage,
  passwordFormError,
  passwordRemovedMessage,
} from './password-change'
import { PasswordAdvice } from './PasswordAdvice'
import { SettingsSection } from './SettingsSection'

const REMOVE_PASSWORD_QUESTION =
  'Remove your password? You will sign in with your passkeys and providers only.'

function RemovePassword({ onRemoved }: { onRemoved: (message: string) => void }) {
  const queryClient = useQueryClient()
  const [current, setCurrent] = useState('')
  const [removing, setRemoving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const onSubmit = async (e: Event) => {
    e.preventDefault()
    if (!current) {
      setError('Fill in the current password.')
      return
    }
    if (!window.confirm(REMOVE_PASSWORD_QUESTION)) return
    setError(null)
    setRemoving(true)
    try {
      const { token } = await removeMyPassword({ current_password: current })
      setCurrent('')
      const appKeepsSession = isEmbedded() && handBackAuthToNative(token)
      onRemoved(passwordRemovedMessage(isEmbedded(), appKeepsSession))
      void queryClient.invalidateQueries({ queryKey: ['oidcLinks'] })
    } catch (err) {
      setError(apiErrorMessage(err, 'The password could not be removed'))
    } finally {
      setRemoving(false)
    }
  }

  return (
    <form onSubmit={onSubmit} class="remove-password">
      <h3>Remove my password</h3>
      <p class="field-description">You have another way in, so you can remove the password.</p>
      <div class="form-field">
        <label for="remove-password-current">Current password</label>
        <input
          id="remove-password-current"
          type="password"
          autoComplete="current-password"
          value={current}
          onInput={(e) => setCurrent((e.target as HTMLInputElement).value)}
        />
      </div>
      <button type="submit" disabled={removing}>
        {removing ? 'Removing…' : 'Remove my password'}
      </button>
      {error && <p class="error">{error}</p>}
    </form>
  )
}

export function PasswordSettings() {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [repeat, setRepeat] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)
  const { data: links } = useQuery({ queryFn: fetchOidcLinks, queryKey: ['oidcLinks'] })
  const { data: passkeys } = useQuery({ queryFn: listPasskeys, queryKey: ['passkeys'] })

  useEffect(() => {
    void ensureStatusLoaded()
  }, [])

  const onSubmit = async (e: Event) => {
    e.preventDefault()
    setDone(null)
    const invalid = passwordFormError(current, next, repeat)
    if (invalid) {
      setError(invalid)
      return
    }
    setError(null)
    setSaving(true)
    try {
      const { token } = await changeMyPassword({ current_password: current, new_password: next })
      setCurrent('')
      setNext('')
      setRepeat('')
      const appKeepsSession = isEmbedded() && handBackAuthToNative(token)
      setDone(passwordChangedMessage(isEmbedded(), appKeepsSession))
    } catch (err) {
      setError(apiErrorMessage(err, 'The password could not be changed'))
    } finally {
      setSaving(false)
    }
  }

  const removable = canRemovePassword(links, passkeys)

  if (!passwordSignIn.value) {
    return (
      <SettingsSection id="password" title="Password">
        <p class="no-data">Password sign-in is turned off on this server.</p>
      </SettingsSection>
    )
  }

  return (
    <SettingsSection
      id="password"
      title="Password"
      description="Changing the password signs you out on every other device and browser, the Android app included unless you change it in the app. Passkeys, linked sign-in providers, API tokens and MCP connections keep working. An account made with a sign-in provider or a passkey has no password: set one with a recovery link from the login page."
    >
      <form onSubmit={onSubmit}>
        <div class="form-field">
          <label for="current-password">Current password</label>
          <input
            id="current-password"
            type="password"
            autoComplete="current-password"
            value={current}
            onInput={(e) => setCurrent((e.target as HTMLInputElement).value)}
          />
        </div>
        <div class="form-field">
          <label for="new-password">New password</label>
          <input
            id="new-password"
            type="password"
            autoComplete="new-password"
            value={next}
            onInput={(e) => setNext((e.target as HTMLInputElement).value)}
          />
          <PasswordAdvice password={next} passkey={passkeyAdvice(passkeys)} passkeyHref="#passkeys" />
        </div>
        <div class="form-field">
          <label for="repeat-password">Repeat the new password</label>
          <input
            id="repeat-password"
            type="password"
            autoComplete="new-password"
            value={repeat}
            onInput={(e) => setRepeat((e.target as HTMLInputElement).value)}
          />
        </div>
        <button type="submit" class="primary" disabled={saving}>
          {saving ? 'Changing…' : 'Change password'}
        </button>
      </form>
      {error && <p class="error">{error}</p>}
      {removable && <RemovePassword onRemoved={setDone} />}
      {done && <p class="success">{done}</p>}
    </SettingsSection>
  )
}
