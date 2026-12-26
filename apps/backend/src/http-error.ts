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
