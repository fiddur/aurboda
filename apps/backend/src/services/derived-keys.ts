import { hkdfSync } from 'node:crypto'

export const SESSION_SECRET_ERROR = 'SESSION_SECRET must be set and be exactly 32 bytes (256 bits)'

export const assertSessionSecret = (secret: string): void => {
  if (!secret || Buffer.from(secret).length !== 32) throw new Error(SESSION_SECRET_ERROR)
}

export type KeyPurpose = 'invitation' | 'export' | 'recipe-site-state'

export const deriveKey = (secret: string, purpose: KeyPurpose): Buffer => {
  assertSessionSecret(secret)
  return Buffer.from(hkdfSync('sha256', secret, Buffer.alloc(0), `aurboda/${purpose}/v1`, 32))
}
