const hasCode = (error: unknown, code: string): boolean =>
  error instanceof Error && (error as Error & { code?: string }).code === code

/**
 * True when a query failed because the target database does not exist
 * (`invalid_catalog_name`). Public routes address a user's database directly by
 * username, so this is how "no such user" surfaces — map it to a 404.
 */
export const isMissingDatabase = (error: unknown): boolean => hasCode(error, '3D000')

/** True when a query violated a unique constraint or index (`unique_violation`). */
export const isUniqueViolation = (error: unknown): boolean => hasCode(error, '23505')

/** True when a row referred to one that does not exist (`foreign_key_violation`). */
export const isForeignKeyViolation = (error: unknown): boolean => hasCode(error, '23503')

/** True when Postgres cancelled a statement, as `statement_timeout` does (`query_canceled`). */
export const isStatementTimeout = (error: unknown): boolean => hasCode(error, '57014')

/** True when Postgres could not run a regular expression (`invalid_regular_expression`). */
export const isInvalidPattern = (error: unknown): boolean => hasCode(error, '2201B')
