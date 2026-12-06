import type { UnknownPeopleError } from '@aurboda/api-spec'

import axios from 'axios'

const unknownPeopleOf = (error: unknown): UnknownPeopleError | undefined => {
  if (!axios.isAxiosError(error)) return undefined
  const body = error.response?.data as Partial<UnknownPeopleError> | undefined
  return body?.error_code === 'unknown_people' && Array.isArray(body.unknown_ids)
    ? (body as UnknownPeopleError)
    : undefined
}

/** A failed correlation's text: `message`, unless people no longer listed are why, who are counted, not named. */
export const correlationErrorText = (error: unknown, message: string): string => {
  const count = unknownPeopleOf(error)?.unknown_ids.length
  if (count === undefined) return message
  return count > 1
    ? `This analysis uses ${count} people no longer listed.`
    : 'This analysis uses a person no longer listed.'
}
