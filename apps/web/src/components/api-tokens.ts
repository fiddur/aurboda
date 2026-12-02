export const formatTokenDate = (iso: string | null): string =>
  iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'Never'

export const revokeConfirmMessage = (name: string): string =>
  `Revoke "${name}"? Anything using it stops working.`

/** The name for a new token, or null while it is blank or too long to be accepted. */
export const apiTokenName = (input: string): string | null => {
  const name = input.trim()
  return name.length > 0 && name.length <= 100 ? name : null
}
