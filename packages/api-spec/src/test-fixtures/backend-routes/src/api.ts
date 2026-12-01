import express from 'express'

import { fetchStatus } from './client.ts'
import { createNotesRouter } from './routes/notes-router.ts'
import { createParentRouter } from './routes/parent-router.ts'
import { createWebhookRouter } from './routes/webhook-router.ts'
import { mountHelpers, registerHealth } from './setup.ts'

export const main = () => {
  const httpd = express()
  const webhooks = createWebhookRouter()

  httpd.get('/version', (_req, res) => res.json('1'))
  httpd.use('/notes', createNotesRouter())
  httpd.use('/parent', createParentRouter())
  httpd.use('/webhook', (req: unknown, res: unknown) => webhooks.use(req, res))
  registerHealth(httpd)
  mountHelpers({ httpd, name: 'helpers' })
  void fetchStatus()
  httpd.listen(80)
}
