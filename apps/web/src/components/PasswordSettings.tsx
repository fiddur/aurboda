import { useState } from 'preact/hooks'

import { handBackAuthToNative, isEmbedded } from '../embed'
import { apiErrorMessage, changeMyPassword } from '../state/api'
import { passwordChangedMessage, passwordFormError } from './password-change'
import { SettingsSection } from './SettingsSection'

export function PasswordSettings() {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [repeat, setRepeat] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)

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

  return (
    <SettingsSection
      id="password"
      title="Password"
      description="Changing the password signs you out on every other device and browser, the Android app included unless you change it in the app. API tokens and MCP connections keep working. An account made with a sign-in provider or a passkey has no password: set one with a recovery link from the login page."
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
      {done && <p class="success">{done}</p>}
    </SettingsSection>
  )
}
