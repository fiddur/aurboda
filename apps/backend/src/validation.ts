import type { Request, RequestHandler, Response } from 'express'
import type { ParamsDictionary } from 'express-serve-static-core'
import type { z } from 'zod'

import { UUID_RE } from '@aurboda/api-spec'

import { auditWarn } from './services/audit-log.ts'
import { trimStrings } from './trim-input.ts'

/**
 * Field errors keyed by field, plus object-level messages (a `.refine` without a `path`) under
 * `_errors`, which `flatten().fieldErrors` alone would drop.
 */
export const validationErrors = (error: z.ZodError): Record<string, string[]> => {
  const { fieldErrors, formErrors } = error.flatten()
  return formErrors.length > 0 ? { ...fieldErrors, _errors: formErrors } : { ...fieldErrors }
}

const MESSAGE_ERROR_LIMIT = 3

/** The first few of `errors` as one line, for a 400's `error`; `details` carries them all. */
export const validationMessage = (errors: Record<string, string[]>): string => {
  const messages = Object.entries(errors).flatMap(([field, list]) =>
    list.map((message) => (field === '_errors' ? message : `${field}: ${message}`)),
  )
  if (messages.length === 0) return 'Invalid request'
  const more = messages.length - MESSAGE_ERROR_LIMIT
  const listed = messages.slice(0, MESSAGE_ERROR_LIMIT).join('; ')
  return `Invalid request: ${listed}${more > 0 ? ` (and ${more} more)` : ''}`
}

/** Answers 400 with the field errors, logged to the audit log for an authenticated user. */
const refuse = (req: Pick<Request, 'method' | 'path' | 'user'>, res: Response, error: z.ZodError): void => {
  const details = validationErrors(error)
  if (req.user) {
    auditWarn(req.user, 'data', `Validation error: ${req.method} ${req.path}`, { errors: details })
  }
  res.status(400).json({ details, error: validationMessage(details), success: false })
}

/**
 * Returns 400 with detailed validation errors on failure.
 * Logs to audit log for authenticated users.
 *
 * Returns a handler typed with the schema's output as ReqBody so downstream
 * handlers in the chain see the coerced type (not the raw `unknown`).
 */
export const validateBody =
  // oxlint-disable-next-line typescript/no-explicit-any -- query/params unconstrained
  <T extends z.ZodTypeAny>(schema: T): RequestHandler<ParamsDictionary, any, z.infer<T>, any> =>
    (req, res, next) => {
      const result = schema.safeParse(trimStrings(req.body))
      if (!result.success) {
        refuse(req, res, result.error)
        return
      }
      req.body = result.data
      next()
    }

/**
 * `validateQuery` for a route whose query comes in more than one shape: `select` picks the
 * schema from the raw query (e.g. by which params are present), and that schema alone
 * validates it, so its errors are the ones reported. The handler sees the union of the outputs.
 */
export const validateQueryOneOf =
  <T extends z.ZodTypeAny>(
    select: (query: Request['query']) => T,
    // oxlint-disable-next-line typescript/no-explicit-any -- params/body unconstrained
  ): RequestHandler<ParamsDictionary, any, any, z.infer<T>> =>
  (req, res, next) => {
    const result = select(req.query as Request['query']).safeParse(trimStrings(req.query))
    if (!result.success) {
      refuse(req, res, result.error)
      return
    }
    // Use Object.defineProperty since req.query may be a getter-only property
    Object.defineProperty(req, 'query', {
      configurable: true,
      value: result.data,
      writable: true,
    })
    next()
  }

/**
 * Returns 400 with detailed validation errors on failure.
 * Logs to audit log for authenticated users.
 *
 * Returns a handler typed with the schema's output as ReqQuery so downstream
 * handlers in the chain see the coerced type (not the raw `ParsedQs`).
 */
export const validateQuery = <T extends z.ZodTypeAny>(
  schema: T,
  // oxlint-disable-next-line typescript/no-explicit-any -- params/body unconstrained
): RequestHandler<ParamsDictionary, any, any, z.infer<T>> => validateQueryOneOf(() => schema)

/** Answers 400, as `validateBody` does, when the path params do not match `schema`; the params pass on unchanged. */
export const validateParams =
  // oxlint-disable-next-line typescript/no-explicit-any -- body/query unconstrained
  (schema: z.ZodTypeAny): RequestHandler<ParamsDictionary, any, any, any> =>
    (req, res, next) => {
      const result = schema.safeParse(req.params)
      if (!result.success) {
        refuse(req, res, result.error)
        return
      }
      next()
    }

/**
 * Answers 404 when path param `param` is not a uuid, before a handler takes it to the database,
 * whose uuid cast fails on it (a 500) rather than finding no row. `toUuid` takes an id that
 * carries a uuid behind a prefix, such as an activity's `merged:<uuid>`, to that uuid.
 */
export const requireUuidParam =
  (
    param = 'id',
    toUuid: (raw: string) => string = (raw) => raw,
    // oxlint-disable-next-line typescript/no-explicit-any -- body/query unconstrained
  ): RequestHandler<ParamsDictionary, any, any, any> =>
  (req, res, next) => {
    const raw = req.params[param]
    if (typeof raw === 'string' && UUID_RE.test(toUuid(raw))) {
      next()
      return
    }
    res.status(404).json({ error: 'Not found', success: false })
  }
