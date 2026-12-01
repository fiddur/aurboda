import { Router } from 'express'

import { createChildRouter } from './child-router.ts'

const STATUS_PATH = '/status'

export function createParentRouter() {
  const router = Router()
  router.use('/child', createChildRouter())
  router.get(STATUS_PATH, (_req, res) => res.json('ok'))
  for (const method of ['put', 'patch'] as const) {
    router[method]('/item/:itemId', (req, res) => res.json(req.params.itemId))
  }
  return router
}
