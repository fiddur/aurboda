import type { Router } from 'express'

import { typedRouter } from '../typed-router.ts'

export const createChildRouter = () => {
  const router = typedRouter()
  router.delete('/:childId', (req, res) => res.json(req.params.childId))
  return router as unknown as Router
}
