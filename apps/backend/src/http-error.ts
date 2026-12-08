/**
 * Uses Object.assign rather than a class to align with the project's functional style.
 */

export interface HttpError extends Error {
  status: number
  /** Fields a 4xx body carries beside `error`, such as a code for clients to key on. */
  details?: Record<string, unknown>
}

export const httpError = (status: number, message: string, details?: Record<string, unknown>): HttpError =>
  Object.assign(new Error(message), { status }, details === undefined ? {} : { details })

export const isHttpError = (err: unknown): err is HttpError =>
  err instanceof Error && typeof (err as HttpError).status === 'number'

export interface DatabaseErrorLike extends Error {
  code: string
  severity: string
}

export const isDatabaseError = (err: unknown): err is DatabaseErrorLike =>
  err instanceof Error &&
  typeof (err as DatabaseErrorLike).severity === 'string' &&
  typeof (err as DatabaseErrorLike).code === 'string'

const isProgrammingError = (err: Error): boolean =>
  err instanceof TypeError || err instanceof ReferenceError || err instanceof RangeError

/**
 * A 5xx must not echo a Postgres message, which can name columns, types and the offending input,
 * nor a programming error's, which describes the code that failed.
 */
export const errorResponseBody = (
  err: Error,
  status: number,
): Record<string, unknown> & { error: string; success: false } => ({
  ...(status < 500 && isHttpError(err) ? err.details : undefined),
  error:
    status >= 500 && (isDatabaseError(err) || isProgrammingError(err))
      ? 'Internal server error'
      : err.message,
  success: false,
})
