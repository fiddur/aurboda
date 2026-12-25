/** What the routes for connected apps share: reading their JSON or form bodies, and answers no cache keeps. */
import express, { type RequestHandler } from 'express'

import type { AnyMiddleware } from '../typed-router.ts'

import { isHttpError } from '../http-error.ts'

const parsers: RequestHandler[] = [express.json(), express.urlencoded({ extended: false })]

/**
 * Reads a JSON or form body. A parser's own error message quotes the body, which can hold a client
 * secret, so an unreadable body is answered here rather than passed on.
 */
export const readBody =
  (error: string): AnyMiddleware =>
  (req, res, next) => {
    const parse = ([parser, ...rest]: RequestHandler[]): void => {
      if (!parser) return next()
      void parser(req, res, (err?: unknown) => {
        if (!err) return parse(rest)
        if (!isHttpError(err) || err.status >= 500) return next(err)
        res.status(err.status).json({ error })
      })
    }
    parse(parsers)
  }

export const noStore: AnyMiddleware = (_req, res, next) => {
  res.set('Cache-Control', 'no-store')
  next()
}
