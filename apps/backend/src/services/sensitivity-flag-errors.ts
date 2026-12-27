import { isForeignKeyViolation, isUniqueViolation } from '../db/pg-errors.ts'

export const flagNameConflictMessage = (error: unknown): string | undefined =>
  isUniqueViolation(error) ? 'A sensitivity flag with that name already exists' : undefined

export const unknownFlagMessage = (error: unknown): string | undefined =>
  isForeignKeyViolation(error) ? 'One or more of the sensitivity flags do not exist' : undefined
