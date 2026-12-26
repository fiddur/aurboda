export const WEAK_PASSWORD_LENGTH = 12

export type PasswordWeakness = 'common' | 'short'

/** `has`: the account has a passkey. `unavailable`: none can be made here, or it is not known yet. */
export type PasskeyAdvice = 'offer' | 'has' | 'unavailable'

const COMMON_PASSWORDS = new Set([
  '000000',
  '111111',
  '123123',
  '12345',
  '123456',
  '1234567',
  '12345678',
  '123456789',
  '1234567890',
  '123456789012',
  '1q2w3e4r',
  '1q2w3e4r5t6y',
  '1qaz2wsx',
  '654321',
  'abc123',
  'admin',
  'administrator',
  'aurboda',
  'baseball',
  'changeme',
  'dragon',
  'football',
  'iloveyou',
  'letmein',
  'letmeinplease',
  'login',
  'master',
  'monkey',
  'password',
  'password1',
  'password123',
  'password1234',
  'passwordpassword',
  'princess',
  'qwerty',
  'qwerty123',
  'qwerty123456',
  'qwertyuiop',
  'secret',
  'sunshine',
  'welcome',
])

/** Advice only: any non-empty password is accepted, here and on the server. */
export const passwordWeakness = (password: string, username?: string): PasswordWeakness | null => {
  if (!password) return null
  const characters = [...password]
  const lowerCased = password.toLowerCase()
  if (
    COMMON_PASSWORDS.has(lowerCased) ||
    lowerCased === username?.toLowerCase() ||
    (characters.length > 1 && new Set(characters).size === 1)
  ) {
    return 'common'
  }
  return characters.length < WEAK_PASSWORD_LENGTH ? 'short' : null
}

const WEAKNESS_MESSAGES: Record<PasswordWeakness, string> = {
  common: 'This password is easy to guess.',
  short: 'Short passwords are easy to guess. Twelve characters or more is safer.',
}

export const passwordWeaknessMessage = (weakness: PasswordWeakness): string => WEAKNESS_MESSAGES[weakness]
