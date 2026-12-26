import type { LinkNextcloudContactsBody } from '@aurboda/api-spec'

import express from 'express'
import supertest from 'supertest'
import { describe, expect, test, vi } from 'vitest'

import { NextcloudApiError, NextcloudInputError } from '../integrations/nextcloud/errors.ts'
import { createNextcloudRouter } from './nextcloud-router.ts'

const calendars = {
  data: [{ display_name: 'Home', href: '/dav/home/', selected: false }],
  success: true,
}

const PERSON_ID = '00000000-0000-4000-8000-000000000001'
const HREF = '/dav/contacts/'

const contacts = {
  addressbooks: [{ display_name: 'Contacts', href: HREF }],
  data: [{ addressbook_href: HREF, addressbook_name: 'Contacts', dates: [], name: 'Anna', uid: 'u1' }],
  success: true,
}

const linked = {
  data: [{ addressbook_href: HREF, created: true, person: { id: PERSON_ID, name: 'Anna' }, uid: 'u1' }],
  failed: [],
  success: true,
}

const folder = { folder_path: '/Sport', success: true }
const folders = { folders: [{ name: 'Rides', path: '/Sport/Rides' }], path: '/Sport', success: true }

const buildApp = () => {
  const nextcloud = {
    disconnect: vi.fn(async () => ({ revoked: true, success: true })),
    getConnection: vi.fn(async () => ({ connected: false, success: true })),
    getFilesFolder: vi.fn(async () => folder),
    linkContacts: vi.fn(async (_user: string, _body: LinkNextcloudContactsBody) => linked),
    listCalendars: vi.fn(async () => calendars),
    listContacts: vi.fn(async () => contacts),
    listFolders: vi.fn(async (_user: string, _path: string) => folders),
    pollLogin: vi.fn(async () => ({ connected: false, status: 'pending' as const, success: true })),
    setCalendars: vi.fn(async (_user: string, _hrefs: string[]) => calendars),
    setFilesFolder: vi.fn(async (_user: string, _path: string | null) => folder),
    startLogin: vi.fn(async (_user: string, _address: string) => ({
      expires_at: '2026-06-01T06:20:00.000Z',
      login_url: 'https://cloud.example.org/login/v2/flow/a',
      success: true,
    })),
    unlinkContact: vi.fn(async (_user: string, _personId: string) => true),
  }
  const app = express()
  app.use(express.json())
  const auth = (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    req.user = 'tester'
    next()
  }
  app.use('/nextcloud', createNextcloudRouter(auth, nextcloud))
  return { app, nextcloud }
}

describe('/nextcloud', () => {
  test('answers and drops the connection', async () => {
    const { app, nextcloud } = buildApp()
    expect((await supertest(app).get('/nextcloud')).body).toEqual({ connected: false, success: true })
    expect((await supertest(app).delete('/nextcloud')).body).toEqual({ revoked: true, success: true })
    expect(nextcloud.disconnect).toHaveBeenCalledWith('tester')
  })

  test('starts and polls a sign-in', async () => {
    const { app, nextcloud } = buildApp()
    const start = await supertest(app).post('/nextcloud/login').send({ server_url: ' cloud.example.org ' })
    expect(start.status).toBe(200)
    expect(nextcloud.startLogin).toHaveBeenCalledWith('tester', 'cloud.example.org')
    const poll = await supertest(app).post('/nextcloud/login/poll')
    expect(poll.body).toEqual({ connected: false, status: 'pending', success: true })
  })

  test('lists and chooses the calendars', async () => {
    const { app, nextcloud } = buildApp()
    expect((await supertest(app).get('/nextcloud/calendars')).body).toEqual(calendars)
    const put = await supertest(app)
      .put('/nextcloud/calendars')
      .send({ hrefs: ['/dav/home/'] })
    expect(put.body).toEqual(calendars)
    expect(nextcloud.setCalendars).toHaveBeenCalledWith('tester', ['/dav/home/'])
  })

  test('lists and links the contacts', async () => {
    const { app, nextcloud } = buildApp()
    expect((await supertest(app).get('/nextcloud/contacts')).body).toEqual(contacts)
    const body = {
      contacts: [{ addressbook_href: HREF, uid: 'u1' }],
      notify_days_before: 3,
    }
    const post = await supertest(app).post('/nextcloud/contacts/links').send(body)
    expect(post.status).toBe(200)
    expect(post.body).toEqual(linked)
    expect(nextcloud.linkContacts).toHaveBeenCalledWith('tester', body)
  })

  test('unlinks a person, and answers 404 for one without a link or a malformed id', async () => {
    const { app, nextcloud } = buildApp()
    const unlink = (id: string) => supertest(app).delete(`/nextcloud/contacts/links/${id}`)
    expect((await unlink(PERSON_ID)).body).toEqual({ success: true })
    expect(nextcloud.unlinkContact).toHaveBeenCalledExactlyOnceWith('tester', PERSON_ID)

    const missing = { error: 'This person is not linked to a contact', success: false }
    expect(await unlink('nobody')).toMatchObject({ body: missing, status: 404 })
    expect(nextcloud.unlinkContact).toHaveBeenCalledTimes(1)
    nextcloud.unlinkContact.mockResolvedValue(false)
    expect(await unlink(PERSON_ID)).toMatchObject({ body: missing, status: 404 })
  })

  test('answers and chooses the folder of activity files', async () => {
    const { app, nextcloud } = buildApp()
    expect((await supertest(app).get('/nextcloud/files/folder')).body).toEqual(folder)
    const put = (folder_path: string | null) =>
      supertest(app).put('/nextcloud/files/folder').send({ folder_path })
    expect((await put(' /Sport/ ')).body).toEqual(folder)
    expect(nextcloud.setFilesFolder).toHaveBeenLastCalledWith('tester', '/Sport')
    expect((await put(null)).status).toBe(200)
    expect(nextcloud.setFilesFolder).toHaveBeenLastCalledWith('tester', null)
  })

  test('lists the folders of a folder, of all files without one', async () => {
    const { app, nextcloud } = buildApp()
    const list = (query: object) => supertest(app).get('/nextcloud/files/folders').query(query)
    expect((await list({ path: '/Sport/2026 år' })).body).toEqual(folders)
    expect(nextcloud.listFolders).toHaveBeenLastCalledWith('tester', '/Sport/2026 år')
    await list({})
    expect(nextcloud.listFolders).toHaveBeenLastCalledWith('tester', '/')
    expect((await list({ path: '/../bob' })).status).toBe(400)
    expect(nextcloud.listFolders).toHaveBeenCalledTimes(2)
  })

  test('refuses a body that is not valid', async () => {
    const { app, nextcloud } = buildApp()
    expect((await supertest(app).post('/nextcloud/login').send({ server_url: ' ' })).status).toBe(400)
    expect((await supertest(app).put('/nextcloud/calendars').send({})).status).toBe(400)
    expect((await supertest(app).post('/nextcloud/contacts/links').send({ contacts: [] })).status).toBe(400)
    expect((await supertest(app).put('/nextcloud/files/folder').send({ folder_path: 'Sport' })).status).toBe(
      400,
    )
    expect(nextcloud.setFilesFolder).not.toHaveBeenCalled()
    expect(nextcloud.linkContacts).not.toHaveBeenCalled()
    expect(nextcloud.startLogin).not.toHaveBeenCalled()
    expect(nextcloud.setCalendars).not.toHaveBeenCalled()
  })

  test.each([
    [400, new NextcloudInputError('Nextcloud is not connected')],
    [502, new NextcloudApiError('Nextcloud answered 503', 503)],
  ])('answers %i with the reason', async (status, error) => {
    const { app, nextcloud } = buildApp()
    nextcloud.startLogin.mockRejectedValue(error)
    nextcloud.pollLogin.mockRejectedValue(error)
    nextcloud.listCalendars.mockRejectedValue(error)
    nextcloud.setCalendars.mockRejectedValue(error)
    nextcloud.listContacts.mockRejectedValue(error)
    nextcloud.linkContacts.mockRejectedValue(error)
    nextcloud.setFilesFolder.mockRejectedValue(error)
    nextcloud.listFolders.mockRejectedValue(error)
    const responses = [
      await supertest(app).post('/nextcloud/login').send({ server_url: 'x' }),
      await supertest(app).post('/nextcloud/login/poll'),
      await supertest(app).get('/nextcloud/calendars'),
      await supertest(app).put('/nextcloud/calendars').send({ hrefs: [] }),
      await supertest(app).get('/nextcloud/contacts'),
      await supertest(app).put('/nextcloud/files/folder').send({ folder_path: '/Sport' }),
      await supertest(app).get('/nextcloud/files/folders'),
      await supertest(app)
        .post('/nextcloud/contacts/links')
        .send({ contacts: [{ addressbook_href: HREF, uid: 'u1' }] }),
    ]
    for (const response of responses) {
      expect(response.status).toBe(status)
      expect(response.body).toEqual({ error: error.message, success: false })
    }
  })
})
