import type { QueryResult, QueryResultRow } from 'pg'

import { httpError } from '../http-error.ts'
import { queryWithTimeLimit } from './connection.ts'
import { isInvalidPattern, isStatementTimeout } from './pg-errors.ts'

const USER_PATTERN_STATEMENT_MS = 5000

/** Runs a statement that matches a user-written pattern; a slow or invalid pattern is a 400. */
export const queryUserPattern = async <T extends QueryResultRow = QueryResultRow>(
  user: string,
  sql: string,
  params: unknown[],
  limitMs = USER_PATTERN_STATEMENT_MS,
): Promise<QueryResult<T>> => {
  try {
    return await queryWithTimeLimit<T>(user, sql, params, limitMs)
  } catch (error) {
    if (isStatementTimeout(error)) throw httpError(400, 'The pattern took too long to match')
    if (isInvalidPattern(error)) throw httpError(400, 'Not a valid pattern')
    throw error
  }
}
