import type { RequestHandler } from 'express'

export const ROBOTS_HEADER = 'X-Robots-Tag'

/**
 * Keeps every backend response out of search indexes unless its handler says otherwise: the share
 * page handler removes the header for an indexable information page. Mounted before every router.
 */
export const robotsNoindex: RequestHandler = (_req, res, next) => {
  res.setHeader(ROBOTS_HEADER, 'noindex')
  next()
}
