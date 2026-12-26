import { isForeignKeyViolation, isUniqueViolation } from '../db/pg-errors.ts'

/** The answer to adding or renaming a flag to a name another flag has. */
export const flagNameConflictMessage = (error: unknown): string | undefined =>
  isUniqueViolation(error) ? 'A sensitivity flag with that name already exists' : undefined

/** The answer to assigning a flag that does not exist to a food item. */
export const unknownFlagMessage = (error: unknown): string | undefined =>
  isForeignKeyViolation(error) ? 'One or more of the sensitivity flags do not exist' : undefined
