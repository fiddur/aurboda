import { isEmbedded } from '../embed'
import { signOutEverywhere } from '../state/api'
import { SettingsSection } from './SettingsSection'
import { SignOutEverywhere } from './SignOutEverywhere'

/** Not in the Android app: ending its own session would sign the app out at its next request. */
export function SessionsSettings() {
  if (isEmbedded()) return null
  return (
    <SettingsSection
      id="sessions"
      title="Sessions"
      description="Signs out every browser and app except this one. API tokens and connected assistants are not affected."
    >
      <SignOutEverywhere
        question="Sign out every other browser and app, the Android app included?"
        done="Every other browser and app was signed out."
        onSignOut={signOutEverywhere}
      />
    </SettingsSection>
  )
}
