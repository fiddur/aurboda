import http, { type IncomingMessage } from 'node:http'
import { afterEach, expect, test } from 'vitest'

import { basicAuthorization } from '../ical/credentials.ts'
import { createFetchIcs } from '../ical/fetch.ts'
import { CALENDAR_HOME_XML } from './calendar-home.fixtures.ts'
import { calendarExportUrl, createNextcloudClient } from './client.ts'

const ICS = 'BEGIN:VCALENDAR\nEND:VCALENDAR'
const credentials = { password: 'app-pass-wörd', username: 'alice@example.org' }
const servers: http.Server[] = []

const bodyOf = async (req: IncomingMessage): Promise<string> => {
  let body = ''
  for await (const chunk of req) body += String(chunk)
  return body
}

/** Signs the user in at the second poll. */
const serveNextcloud = async () => {
  const requests: string[] = []
  let polls = 0
  const server = http.createServer(async (req, res) => {
    const base = `http://${req.headers.host}`
    const route = `${req.method} ${req.url}`
    requests.push(route)
    const body = await bodyOf(req)
    const isSignedIn = req.headers.authorization === basicAuthorization(credentials)
    const json = (status: number, value: unknown) =>
      res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(value))

    if (route === 'POST /index.php/login/v2') {
      return json(200, { login: `${base}/login/v2/flow/a`, poll: { endpoint: `${base}/poll`, token: 't&1' } })
    }
    if (route === 'POST /poll' && new URLSearchParams(body).get('token') === 't&1') {
      polls++
      if (polls === 1) return json(404, [])
      const { password, username } = credentials
      return json(200, { appPassword: password, loginName: username, server: 'https://wrong.example.com' })
    }
    if (!isSignedIn) return json(401, {})
    if (route === 'GET /ocs/v2.php/cloud/user?format=json') {
      return json(200, { ocs: { data: { id: 'alice' } } })
    }
    if (route === 'PROPFIND /remote.php/dav/calendars/alice/' && req.headers.depth === '1') {
      return res.writeHead(207, { 'Content-Type': 'application/xml; charset=utf-8' }).end(CALENDAR_HOME_XML)
    }
    if (route === 'GET /remote.php/dav/calendars/alice/personal/?export') return res.end(ICS)
    res.writeHead(404).end()
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('expected a port')
  return { base: `http://127.0.0.1:${address.port}`, requests }
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((server) => new Promise((resolve) => server.close(() => resolve(undefined)))),
  )
})

test('signs in, lists the calendars and exports one over real HTTP', async () => {
  const { base, requests } = await serveNextcloud()
  const client = createNextcloudClient({ allowPrivate: () => true })

  const login = await client.startLogin(base)
  expect(await client.pollLogin(login)).toBeNull()
  const signedIn = await client.pollLogin(login)
  if (!signedIn) throw new Error('expected credentials')
  const user_id = await client.getUserId(base, signedIn)
  expect(user_id).toBe('alice')

  const [personal] = await client.listCalendars({ ...signedIn, server_url: base, user_id })
  if (!personal) throw new Error('expected a calendar')
  const ics = await createFetchIcs({ allowPrivate: true })(calendarExportUrl(base, personal.href), {
    password: signedIn.app_password,
    username: signedIn.login_name,
  })
  expect(ics).toBe(ICS)
  expect(requests).toEqual([
    'POST /index.php/login/v2',
    'POST /poll',
    'POST /poll',
    'GET /ocs/v2.php/cloud/user?format=json',
    'PROPFIND /remote.php/dav/calendars/alice/',
    'GET /remote.php/dav/calendars/alice/personal/?export',
  ])
})
