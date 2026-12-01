import { typedRouter } from './typed-router.ts'

export const createOrphanRouter = (prefix: string) => {
  const router = typedRouter()
  router.get(`${prefix}/x`, (_req, res) => res.json('x'))
  return router
}
