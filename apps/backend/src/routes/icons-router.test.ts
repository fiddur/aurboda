import express from 'express'
import supertest from 'supertest'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import { createIconsRouter } from './icons-router.ts'

vi.mock('../db/icons.ts', () => ({
  deleteIcon: vi.fn(),
  getIcon: vi.fn(),
  insertIcon: vi.fn(),
}))

const icons = await import('../db/icons.ts')

const ICON_ID = '3c1d2b4a-5e6f-4a7b-8c9d-0e1f2a3b4c5d'
const MAX_BYTES = 256 * 1024

const buildApp = () => {
  const app = express()
  const auth = (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = 'tester'
    next()
  }
  app.use('/icons', createIconsRouter(auth) as unknown as express.RequestHandler)
  return app
}

const upload = (data: Buffer, contentType: string, filename: string) =>
  supertest(buildApp()).post('/icons').attach('icon', data, { contentType, filename })

describe('POST /icons', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(icons.insertIcon).mockResolvedValue(ICON_ID)
  })

  test('stores a small icon and answers its path', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><circle r="10"/></svg>')

    const res = await upload(svg, 'image/svg+xml', 'i.svg')

    expect(res.status).toBe(201)
    expect(res.body).toEqual({ id: ICON_ID, success: true, url: `/api/icons/tester/${ICON_ID}` })
  })

  test('answers 413 for an SVG over 256 KB', async () => {
    const res = await upload(Buffer.alloc(MAX_BYTES + 1, 'x'), 'image/svg+xml', 'i.svg')

    expect(res.status).toBe(413)
    expect(res.body).toEqual({ error: expect.stringContaining('SVG exceeds'), success: false })
    expect(icons.insertIcon).not.toHaveBeenCalled()
  })

  test('answers 400 for a picture that cannot be read', async () => {
    const res = await upload(Buffer.alloc(MAX_BYTES + 1, 7), 'image/png', 'i.png')

    expect(res.status).toBe(400)
    expect(res.body).toEqual({ error: 'The picture could not be read', success: false })
    expect(icons.insertIcon).not.toHaveBeenCalled()
  })

  test('answers 400 for a type other than an image', async () => {
    const res = await upload(Buffer.from('%PDF-'), 'application/pdf', 'i.pdf')

    expect(res.status).toBe(400)
    expect(icons.insertIcon).not.toHaveBeenCalled()
  })
})

describe('DELETE /icons/:id', () => {
  beforeEach(() => vi.clearAllMocks())

  test('deletes the icon, and 404s an unknown one', async () => {
    vi.mocked(icons.deleteIcon).mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    const app = buildApp()

    expect((await supertest(app).delete(`/icons/${ICON_ID}`)).body).toEqual({ success: true })
    expect((await supertest(app).delete(`/icons/${ICON_ID}`)).status).toBe(404)
  })
})
