const BARE_INVITATION = /^[A-Za-z0-9+/=]+-[A-Za-z0-9+/=]+-[A-Za-z0-9+/=]+$/

/** The invitation token in a pasted invitation link or a bare token, or null when it is neither. */
export const invitationFromInput = (text: string): string | null => {
  const trimmed = text.trim()
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      return new URL(trimmed).searchParams.get('invite') || null
    } catch {
      return null
    }
  }
  return BARE_INVITATION.test(trimmed) ? trimmed : null
}
