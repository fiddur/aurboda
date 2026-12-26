import { type PasskeyAdvice, passwordWeakness, passwordWeaknessMessage } from '../utils/password-advice'
import './PasswordAdvice.css'

/** Goes under a new-password field: advice on what is typed there, never a refusal. */
export function PasswordAdvice({
  password,
  username,
  passkey,
  passkeyHref,
}: {
  password: string
  username?: string
  passkey: PasskeyAdvice
  passkeyHref?: string
}) {
  const weakness = passwordWeakness(password, username)
  if (!weakness && passkey !== 'offer') return null

  return (
    <div class="password-advice">
      {weakness && (
        <p class="password-advice-warning" role="status">
          {passwordWeaknessMessage(weakness)} You can still use it.
        </p>
      )}
      {passkey === 'offer' && (
        <p>
          A passkey is safer than a password and there is nothing to remember.
          {passkeyHref && (
            <>
              {' '}
              <a href={passkeyHref}>Add a passkey</a>
            </>
          )}
        </p>
      )}
    </div>
  )
}
