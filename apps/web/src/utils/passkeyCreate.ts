import { canCreatePasskeyNatively, createPasskeyNatively, isEmbedded } from '../embed'

/**
 * Pure: whether an embedded page has no way to create a passkey: an app too old for the passkey
 * bridge, in a WebView without WebAuthn.
 */
export function embeddedPasskeyUnavailable(
  embedded: boolean,
  target: Pick<Window, 'AurbodaPasskey'> & { PublicKeyCredential?: unknown },
): boolean {
  return embedded && !canCreatePasskeyNatively(target) && target.PublicKeyCredential === undefined
}

/**
 * Creates a passkey from the server's PublicKeyCredentialCreationOptions JSON and returns the
 * registration response as a JSON string, for the page to post to the verify endpoint: through the
 * Android app when embedded in one that can, else the browser's WebAuthn.
 */
export async function createPasskey(
  optionsJson: string,
  embedded: boolean = isEmbedded(),
  target: Pick<Window, 'AurbodaPasskey'> = window,
): Promise<string> {
  if (embedded && canCreatePasskeyNatively(target)) return createPasskeyNatively(optionsJson, target)
  const { startRegistration } = await import('@simplewebauthn/browser')
  const optionsJSON = JSON.parse(optionsJson) as Parameters<typeof startRegistration>[0]['optionsJSON']
  return JSON.stringify(await startRegistration({ optionsJSON }))
}
