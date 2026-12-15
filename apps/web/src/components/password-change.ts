/** Why the form cannot be sent yet, or null when it can. */
export const passwordFormError = (current: string, next: string, repeat: string): string | null => {
  if (!current || !next) return 'Fill in the current and the new password.'
  if (next !== repeat) return 'The new passwords do not match.'
  return null
}

export const passwordChangedMessage = (embedded: boolean): string =>
  'Password changed. Every other device and browser was signed out, the Android app included; API tokens and MCP connections keep working.' +
  (embedded ? ' The app will ask you to sign in again with the new password.' : '')
