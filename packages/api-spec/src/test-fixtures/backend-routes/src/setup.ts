import type { Express } from 'express'

export const registerHealth = (app: Express) => {
  app.get('/health', (_req, res) => res.json('ok'))
}

export const mountHelpers = ({ httpd, name }: { httpd: Express; name: string }) => {
  const route = (path: string) => httpd.post(path, (_req, res) => res.json(name))
  route('/helpers/a')
  route('/helpers/b')
  const provider = (slug: string) => {
    httpd.get(`/helpers/${slug}/status`, (_req, res) => res.json(name))
    route(`/helpers/${slug}/start`)
  }
  provider('c')
}
