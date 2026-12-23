/** Replaces `secret` in `message`, also in its JSON-escaped and URL-encoded forms. */
export const redactSecret = (message: string, secret: string): string => {
  if (!secret) return message
  const forms = [secret, JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret)]
  return forms.reduce((acc, form) => (form ? acc.split(form).join('[REDACTED]') : acc), message)
}

/** `redactSecret` for each of `secrets`. */
export const redactSecrets = (message: string, secrets: readonly string[]): string =>
  secrets.reduce((acc, secret) => redactSecret(acc, secret), message)
