import { searchFold } from '@aurboda/api-spec'
import { createHash } from 'node:crypto'

const snake = (text: string): string =>
  text
    .replaceAll(/[[\]()]/g, '')
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/g, '_')
    .replaceAll(/^_|_$/g, '')
    .replaceAll(/_+/g, '_')

const startingWithLetter = (key: string): string => (/^[a-z]/.test(key) ? key : `t_${key}`)

/** The key every name got before #2366: `unknown` for a name without an ASCII letter or digit. */
export const legacyActivityTypeKey = (name: string): string => startingWithLetter(snake(name) || 'unknown')

export const HASHED_ACTIVITY_TYPE_PREFIX = 'type_'

/** Transliterated (marks dropped, as `searchFold`), else `type_` and 10 hex chars of the name's hash. */
export const activityTypeKey = (name: string): string => {
  const folded = snake(searchFold(name))
  if (folded) return startingWithLetter(folded)
  const digest = createHash('sha256').update(name.normalize('NFC').trim().toLowerCase()).digest('hex')
  return `${HASHED_ACTIVITY_TYPE_PREFIX}${digest.slice(0, 10)}`
}
