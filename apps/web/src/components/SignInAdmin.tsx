import type { UpdateSignInSettingsBody } from '@aurboda/api-spec'

import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useState } from 'preact/hooks'

import { apiErrorMessage, fetchSignInSettings, updateSignInSettings } from '../state/api'
import { oidcDynamicRegistration, passwordSignIn } from '../state/auth'
import { PASSWORD_ONLY_KEEP_SENTENCE, passwordOnlySentence } from '../utils/login'
import { OidcProvidersAdmin } from './OidcProvidersAdmin'

const useSignInSettings = () => {
  const queryClient = useQueryClient()
  const { data } = useQuery({ queryFn: fetchSignInSettings, queryKey: ['adminSignInSettings'] })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = async (body: UpdateSignInSettingsBody) => {
    setError(null)
    setSaving(true)
    try {
      const settings = await updateSignInSettings(body)
      queryClient.setQueryData(['adminSignInSettings'], settings)
      oidcDynamicRegistration.value = settings.dynamic_registration
      passwordSignIn.value = settings.password_sign_in
    } catch (err) {
      setError(apiErrorMessage(err, 'The setting could not be saved'))
    }
    setSaving(false)
  }

  return { data, error, save, saving }
}

function PasswordSignInSetting() {
  const { data, error, save, saving } = useSignInSettings()
  const on = data?.password_sign_in ?? true
  const count = data?.password_only_accounts ?? 0

  const toggle = (next: boolean) => {
    if (!next) {
      const question = `Turn password sign-in off? ${passwordOnlySentence(count)} ${PASSWORD_ONLY_KEEP_SENTENCE}`
      if (!window.confirm(question)) return
    }
    void save({ password_sign_in: next })
  }

  return (
    <div class="form-field">
      <label class="toggle-row">
        <input
          type="checkbox"
          checked={on}
          disabled={!data || saving}
          onChange={(e) => toggle((e.target as HTMLInputElement).checked)}
        />
        Allow password sign-in
      </label>
      <p class="field-description">
        Off: no password signup and no password change or reset. Passkeys are always allowed.
      </p>
      {data && (
        <p class="field-description">
          {passwordOnlySentence(count)} {!on && PASSWORD_ONLY_KEEP_SENTENCE}
        </p>
      )}
      {error && <p class="error">{error}</p>}
    </div>
  )
}

function DynamicRegistrationSetting() {
  const { data, error, save, saving } = useSignInSettings()

  return (
    <div class="form-field">
      <label class="toggle-row">
        <input
          type="checkbox"
          checked={data?.dynamic_registration ?? false}
          disabled={!data || saving}
          onChange={(e) => void save({ dynamic_registration: (e.target as HTMLInputElement).checked })}
        />
        Allow sign-in through providers found from the email (dynamic registration)
      </label>
      <p class="field-description">
        Aurboda asks the email's domain for its sign-in provider and registers with it by itself. Off: no new
        provider is registered and none found that way makes a new account or link, unless you show it on the
        login page below; accounts already linked keep signing in.
      </p>
      {error && <p class="error">{error}</p>}
    </div>
  )
}

/** Everything about how people get in: passwords, providers found from the email, and the provider list. */
export function SignInAdmin() {
  return (
    <section id="sign-in" class="settings-section">
      <h2>Sign-in</h2>
      <PasswordSignInSetting />
      <DynamicRegistrationSetting />
      <OidcProvidersAdmin />
    </section>
  )
}
