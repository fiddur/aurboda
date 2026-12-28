import { canHandBackAuth, handBackAuthToNative, isEmbedded } from '../embed'
import { signOutEverywhere } from '../state/api'
import { SettingsSection } from './SettingsSection'
import { SignOutEverywhere } from './SignOutEverywhere'

/** In the Android app only where it can take the new token: ending its own session would sign it out. */
export function SessionsSettings() {
  const embedded = isEmbedded()
  if (embedded && !canHandBackAuth()) return null

  const onSignOut = async () => {
    const token = await signOutEverywhere()
    if (embedded) handBackAuthToNative(token)
  }

  return (
    <SettingsSection
      id="sessions"
      title="Sessions"
      description="Signs out every browser and app except this one. API tokens and connected assistants are not affected."
    >
      <SignOutEverywhere
        question={
          embedded
            ? 'Sign out every browser and every other device? This app stays signed in.'
            : 'Sign out every other browser and app, the Android app included?'
        }
        done="Every other browser and app was signed out."
        onSignOut={onSignOut}
      />
    </SettingsSection>
  )
}
