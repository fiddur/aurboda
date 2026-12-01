import { Router } from 'express'

export const createWebhookRouter = () => {
  const router = Router()
  router.get('/', (_req, res) => res.json('challenge'))
  return router
}
