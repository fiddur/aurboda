import { typedRouter } from '../typed-router.ts'

export const createNotesRouter = () => {
  const router = typedRouter()
  router.get<string>('/:id', (req, res) => res.json(req.params.id))
  router.post('/', (_req, res) => res.json('created'))
  return router
}
