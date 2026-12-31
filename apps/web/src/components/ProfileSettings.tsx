import { useQuery, useQueryClient } from '@tanstack/react-query'
import axios from 'axios'
import { useRef, useState } from 'preact/hooks'

import {
  fetchMyEmail,
  fetchUserSettings,
  sendEmailVerification,
  updateMyEmail,
  updateUserSettings,
} from '../state/api'
import { auth } from '../state/auth'
import {
  canResendVerification,
  type EmailState,
  emailStatus,
  recoveryHoldText,
} from '../utils/accountRecovery'
import { apiErrorText } from '../utils/profile'
import { wasLeft } from '../utils/wasLeft'
import { type SaveStatus, SaveStatusIndicator } from './SaveStatusIndicator'
import { SettingsSection } from './SettingsSection'

const saveError = (err: unknown): string =>
  axios.isAxiosError(err)
    ? apiErrorText((err.response?.data as { error?: unknown } | undefined)?.error, err.message)
    : err instanceof Error
      ? err.message
      : 'Failed to save'

interface FieldSave {
  text: string
  user: string | undefined
}

/**
 * A text field that is saved on its own, one save at a time: a value given while another one is on its
 * way is sent after it, so the last one is what the server ends up with. A waiting value is not sent once
 * the account has changed. `send` gets null for an empty field.
 */
const useSavedField = (stored: string, send: (value: string | null) => Promise<void>) => {
  const [typed, setTyped] = useState<string | null>(null)
  const wanted = useRef<FieldSave | null>(null)
  const saving = useRef<Promise<void> | null>(null)
  const value = typed ?? stored
  const trimmed = value.trim()

  const run = async (save: FieldSave): Promise<void> => {
    const waiting = (): FieldSave | null => {
      const next = wanted.current
      if (!next || next.user !== auth.value.user) return null
      return next.text === save.text && next.user === save.user ? null : next
    }
    const accountChanged = () => save.user !== auth.value.user
    try {
      await send(save.text || null)
    } catch (error) {
      if (!waiting()) {
        if (accountChanged()) setTyped(null)
        throw error
      }
    }
    const next = waiting()
    if (next) return run(next)
    setTyped((now) => (now?.trim() === save.text || accountChanged() ? null : now))
  }
  const save = () => {
    const asked = { text: trimmed, user: auth.value.user }
    wanted.current = asked
    saving.current ??= run(asked).finally(() => {
      wanted.current = null
      saving.current = null
    })
    return saving.current
  }
  return { isChanged: () => trimmed !== (wanted.current?.text ?? stored), save, setTyped, typed, value }
}

/** "Verified", or "Not verified" with a button to send the link again. */
function EmailVerificationLine({ state }: { state: EmailState | undefined }) {
  const queryClient = useQueryClient()
  const [resend, setResend] = useState<
    { state: 'idle' | 'sending' | 'sent' } | { state: 'error'; error: string }
  >({ state: 'idle' })

  const onResend = async () => {
    setResend({ state: 'sending' })
    try {
      const result = await sendEmailVerification()
      if (result.status === 'already_verified') {
        await queryClient.invalidateQueries({ queryKey: ['myEmail'] })
        setResend({ state: 'idle' })
      } else {
        setResend({ state: 'sent' })
      }
    } catch (err) {
      setResend({ error: saveError(err), state: 'error' })
    }
  }

  const status = emailStatus(state)
  if (status === 'verified') return <p class="email-status verified">Verified</p>
  if (status !== 'unverified') return null
  return (
    <>
      <p class="email-status unverified">
        Not verified
        {canResendVerification(state) && (
          <>
            {' · '}
            {resend.state === 'sent' ? (
              <span>A new link is on its way.</span>
            ) : (
              <button
                type="button"
                class="link-button"
                disabled={resend.state === 'sending'}
                onClick={() => void onResend()}
              >
                {resend.state === 'sending' ? 'Sending…' : 'Send the link again'}
              </button>
            )}
          </>
        )}
      </p>
      {resend.state === 'error' && <p class="error">{resend.error}</p>}
    </>
  )
}

const recoveryHint = (email_enabled: boolean): string =>
  email_enabled
    ? 'Once you confirm it with the emailed link, it lets you reset your password or recover a lost passkey. A password reset signs you out everywhere else, the Android app included; passkeys, linked sign-in providers, API tokens and MCP connections keep working.'
    : 'This server does not send email yet; once it does, a confirmed address lets you reset your password or recover a lost passkey.'

/** Display name (a user setting, federated) and email (private, on the account). */
export function ProfileSettings() {
  const queryClient = useQueryClient()
  const { data: settings } = useQuery({ queryFn: fetchUserSettings, queryKey: ['userSettings'] })
  const { data: emailData } = useQuery({ queryFn: fetchMyEmail, queryKey: ['myEmail'] })

  const [status, setStatus] = useState<SaveStatus>({ status: 'idle' })
  const name = useSavedField(settings?.display_name ?? '', async (display_name) => {
    queryClient.setQueryData(['userSettings'], await updateUserSettings({ display_name }))
  })
  const email = useSavedField(emailData?.email ?? '', async (address) => {
    queryClient.setQueryData(['myEmail'], await updateMyEmail({ email: address }))
  })
  const holdText = recoveryHoldText(emailData)

  /** Counts what was given to save: a save that ends says "Saved" only when nothing came after it. */
  const given = useRef(0)

  const save = async (field: { save: () => Promise<void> }) => {
    const turn = ++given.current
    setStatus({ status: 'saving' })
    try {
      await field.save()
      if (turn === given.current) setStatus({ status: 'saved', time: new Date() })
    } catch (err) {
      setStatus({ error: saveError(err), status: 'error' })
    }
  }

  const saveEmail = (input: HTMLInputElement) => {
    if (!email.isChanged()) return
    if (input.checkValidity()) {
      void save(email)
      return
    }
    given.current++
    setStatus({ error: 'Not a valid email address', status: 'error' })
  }

  return (
    <SettingsSection title="Profile" headerExtra={<SaveStatusIndicator state={status} />}>
      <div class="form-field">
        <label for="display-name">Display name</label>
        <input
          id="display-name"
          type="text"
          autoComplete="name"
          maxLength={100}
          value={name.value}
          onInput={(e) => name.setTyped((e.target as HTMLInputElement).value)}
          onBlur={() => {
            if (name.isChanged()) void save(name)
          }}
        />
        <p class="field-description">Shown on your profile and posts. Leave empty to show your username.</p>
      </div>

      <div class="form-field">
        <label for="email">Email (optional)</label>
        <input
          id="email"
          type="email"
          autoComplete="email"
          maxLength={254}
          value={email.value}
          onInput={(e) => email.setTyped((e.target as HTMLInputElement).value)}
          onBlur={(e) => {
            if (wasLeft(e)) saveEmail(e.currentTarget)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') saveEmail(e.currentTarget)
          }}
        />
        {email.typed === null && <EmailVerificationLine key={emailData?.email ?? ''} state={emailData} />}
        {email.typed === null && holdText && <p class="email-status">{holdText}</p>}
        <p class="field-description">
          Private: only you and the server&apos;s admins see it. Saves when you leave the field or press
          Enter. {emailData && recoveryHint(emailData.email_enabled)}
        </p>
      </div>
    </SettingsSection>
  )
}
