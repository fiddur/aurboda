import type { Response } from 'express'

/**
 * Uses Object.assign rather than a class to align with the project's functional style.
 */

export interface HttpError extends Error {
  status: number
  /** Fields a 4xx body carries beside `error`, such as a code for clients to key on. */
  details?: Record<string, unknown>
}

const madeByHttpError = new WeakSet<Error>()

export const httpError = (status: number, message: string, details?: Record<string, unknown>): HttpError => {
  const err = Object.assign(new Error(message), { status }, details === undefined ? {} : { details })
  madeByHttpError.add(err)
  return err
}

export const isHttpError = (err: unknown): err is HttpError =>
  err instanceof Error && typeof (err as HttpError).status === 'number'

/**
 * A 5xx sends only a message written for the client with `httpError()`. Any other can name internal
 * hosts, columns or code, and a numeric `status` proves nothing: an AxiosError has one too.
 */
export const errorResponseBody = (
  err: Error,
  status: number,
): Record<string, unknown> & { error: string; success: false } => ({
  ...(status < 500 && isHttpError(err) ? err.details : undefined),
  error: status < 500 || madeByHttpError.has(err) ? err.message : 'Internal server error',
  success: false,
})

const PROGRAMMING_ERRORS = new Set([
  'AggregateError',
  'EvalError',
  'RangeError',
  'ReferenceError',
  'SyntaxError',
  'TypeError',
  'URIError',
])
const SYSTEM_ERROR_CODE = /^(E[A-Z0-9_]+|UND_ERR_[A-Z_]+|ERR_[A-Z0-9_]+)$/

/** What `pg` and `pg-pool` raise as plain Errors, without a code, when a connection fails. */
const PG_CONNECTION_MESSAGES = new Set([
  'Cannot use a pool after calling end on the pool',
  'Client has encountered a connection error and is not queryable',
  'Client was closed and is not queryable',
  'Connection terminated',
  'Connection terminated due to connection timeout',
  'Connection terminated unexpectedly',
  'Query read timeout',
  'The server does not support SSL connections',
  'There was an error establishing an SSL connection',
  'timeout expired',
])

/** `connection-budget.ts` adds what is exhausted to `pg-pool`'s own message. */
const POOL_EXHAUSTED_MESSAGE = 'timeout exceeded when trying to connect'

type ErrorFields = Error & { code?: unknown; isAxiosError?: unknown; response?: unknown; syscall?: unknown }

const isDatabaseErrorLike = (error: ErrorFields): boolean =>
  typeof error.code === 'string' &&
  ['severity', 'routine', 'schema', 'table'].some((field) => Object.hasOwn(error, field))

const isAxiosErrorLike = (error: unknown): boolean =>
  error instanceof Error && (error as ErrorFields).isAxiosError === true

/** An answered Axios error has an `ERR_` code too, but its message holds only the status. */
const isSystemErrorLike = (error: ErrorFields): boolean =>
  isAxiosErrorLike(error)
    ? !error.response
    : typeof error.syscall === 'string' ||
      (typeof error.code === 'string' && SYSTEM_ERROR_CODE.test(error.code))

const isInternalError = (error: unknown): boolean =>
  error instanceof Error &&
  (isDatabaseErrorLike(error) ||
    isSystemErrorLike(error) ||
    PROGRAMMING_ERRORS.has(error.name) ||
    PG_CONNECTION_MESSAGES.has(error.message) ||
    error.message.startsWith(POOL_EXHAUSTED_MESSAGE))

export const isClientFacingError = (error: unknown): error is Error =>
  error instanceof Error &&
  (madeByHttpError.has(error) ||
    (error.message !== '' && !isInternalError(error) && !isInternalError(error.cause)))

/**
 * The message a route's own 5xx may send. Integration and service errors are written for the user and
 * pass; a database, network or programming error is not, and can name hosts, columns or code.
 */
export const routeErrorMessage = (error: unknown, fallback = 'Internal server error'): string =>
  isClientFacingError(error) ? error.message : fallback

/** An Axios error carries its request, tokens and all, so only its stack is logged. */
const loggable = (error: unknown): unknown =>
  error instanceof Error && (isAxiosErrorLike(error) || isAxiosErrorLike(error.cause)) ? error.stack : error

/** Logs an error whose message is kept from the client. */
export const logHiddenError = (label: string, error: unknown): void => {
  if (!isClientFacingError(error)) console.error(`${label} failed:`, loggable(error))
}

/** Answers a route's caught error with a 500, and logs it when its message is kept from the client. */
export const sendRouteFailure = (res: Response, error: unknown, fallback?: string): void => {
  const { baseUrl, method, route } = res.req
  logHiddenError(`${method} ${baseUrl}${route?.path ?? ''}`, error)
  res.status(500).json({ error: routeErrorMessage(error, fallback), success: false })
}
