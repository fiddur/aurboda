/** Why the form cannot be sent yet, or null when it can. */
export const passwordFormError = (current: string, next: string, repeat: string): string | null => {
  if (!current || !next) return 'Fill in the current and the new password.'
  if (next !== repeat) return 'The new passwords do not match.'
  return null
}

export const passwordChangedMessage = (embedded: boolean, appKeepsSession: boolean): string => {
  const base =
    'Password changed. Every other device and browser was signed out; API tokens and MCP connections keep working.'
  if (!embedded) return `${base} The Android app was signed out too.`
  return appKeepsSession
    ? `${base} The app stays signed in.`
    : `${base} The app will ask you to sign in again with the new password.`
}
