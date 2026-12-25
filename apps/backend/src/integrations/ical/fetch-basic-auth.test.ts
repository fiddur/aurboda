import http, { type RequestListener } from 'node:http'
import { afterEach, describe, expect, test } from 'vitest'

import { basicAuthorization } from './credentials.ts'
import { createFetchIcs } from './fetch.ts'

const ICS = 'BEGIN:VCALENDAR\nEND:VCALENDAR'
const credentials = { password: 'lösenord', username: 'alice' }
const servers: http.Server[] = []

const serve = async (listener: RequestListener): Promise<string> => {
  const server = http.createServer(listener)
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('expected a port')
  return `http://127.0.0.1:${address.port}`
}

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map((server) => new Promise((resolve) => server.close(() => resolve(undefined)))),
  )
})

const requiringSignIn: RequestListener = (req, res) => {
  if (req.headers.authorization === basicAuthorization(credentials)) return res.end(ICS)
  res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="calendar"' }).end()
}

describe('a calendar behind HTTP Basic Auth, over real HTTP', () => {
  const fetchIcs = createFetchIcs({ allowPrivate: true })

  test('is fetched with the right credentials, given or in the URL', async () => {
    const base = await serve(requiringSignIn)
    expect(await fetchIcs(`${base}/home.ics`, credentials)).toBe(ICS)
    const inUrl = base.replace('://', `://alice:${encodeURIComponent(credentials.password)}@`)
    expect(await fetchIcs(`${inUrl}/home.ics`)).toBe(ICS)
  })

  test('refuses wrong ones with its status', async () => {
    const base = await serve(requiringSignIn)
    await expect(fetchIcs(`${base}/home.ics`, { ...credentials, password: 'wrong' })).rejects.toMatchObject({
      message:
        'The calendar refused the request (401 Unauthorized). Check its user name and password; Nextcloud wants an app password.',
      status: 401,
    })
  })

  test('a server on another port, reached by redirect, gets no credentials', async () => {
    const received: (string | undefined)[] = []
    const other = await serve((req, res) => {
      received.push(req.headers.authorization)
      res.end(ICS)
    })
    const withUserinfo = other.replace('://', '://alice:planted@')
    const first = await serve((req, res) => {
      received.push(req.headers.authorization)
      res.writeHead(302, { Location: `${withUserinfo}/feed.ics` }).end()
    })
    expect(await fetchIcs(`${first}/home.ics`, credentials)).toBe(ICS)
    expect(received).toEqual([basicAuthorization(credentials), undefined])
  })
})
