import express from 'express'
import supertest from 'supertest'
import { describe, expect, test, vi } from 'vitest'

import { createDropboxRouter } from './dropbox-router.ts'

const folder = { connected: true, folder_path: '/Apps/WahooFitness', success: true }

const buildApp = () => {
  const dropbox = {
    getFolder: vi.fn(async () => folder),
    setFolder: vi.fn(async (_user: string, folder_path: string) => ({ ...folder, folder_path })),
  }
  const app = express()
  app.use(express.json())
  const auth = (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = 'tester'
    next()
  }
  app.use('/dropbox', createDropboxRouter(auth, dropbox))
  return { app, dropbox }
}

describe('/dropbox/folder', () => {
  test('GET answers the folder and the connection', async () => {
    const { app } = buildApp()
    const response = await supertest(app).get('/dropbox/folder')
    expect(response.status).toBe(200)
    expect(response.body).toEqual(folder)
  })

  test('PUT stores the folder trimmed and without its trailing slash', async () => {
    const { app, dropbox } = buildApp()
    const response = await supertest(app).put('/dropbox/folder').send({ folder_path: ' /Rides/ ' })
    expect(response.status).toBe(200)
    expect(dropbox.setFolder).toHaveBeenCalledWith('tester', '/Rides')
    expect(response.body.folder_path).toBe('/Rides')
  })

  test('PUT refuses a path that does not start with /', async () => {
    const { app, dropbox } = buildApp()
    const response = await supertest(app).put('/dropbox/folder').send({ folder_path: 'Rides' })
    expect(response.status).toBe(400)
    expect(dropbox.setFolder).not.toHaveBeenCalled()
  })
})
