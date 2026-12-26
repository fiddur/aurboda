import type { AxiosRequestConfig } from 'axios'

import { describe, expect, test, vi } from 'vitest'

import { publicOnlyAgents, SafeFetchError } from '../../services/safe-fetch.ts'
import { ADDRESSBOOK_CARDS_XML, ADDRESSBOOK_HOME_XML, BOOK_PATH } from '../carddav/addressbook.fixtures.ts'
import { SPORT_FOLDER_XML } from '../dav/files.fixtures.ts'
import { CALENDAR_HOME_XML } from './calendar-home.fixtures.ts'
import { createNextcloudClient, normalizeServerUrl } from './client.ts'
import { isOversizedAnswer } from './errors.ts'

const BASE = 'https://cloud.example.org'
const APP_PASSWORD = 'app-pass-word'
const TOKEN = 'poll-token'
const connection = { app_password: APP_PASSWORD, login_name: 'alice', server_url: BASE, user_id: 'alice' }
const login = { poll_endpoint: `${BASE}/login/v2/poll`, poll_token: TOKEN }
const basic = `Basic ${Buffer.from(`alice:${APP_PASSWORD}`).toString('base64')}`

const started = (overrides: { endpoint?: string; login?: string } = {}) => ({
  login: overrides.login ?? `${BASE}/login/v2/flow/abc`,
  poll: { endpoint: overrides.endpoint ?? `${BASE}/login/v2/poll`, token: TOKEN },
})

const setup = (
  answer: { body?: unknown; status?: number } | Error = {},
  { allowPrivate = false }: { allowPrivate?: boolean } = {},
) => {
  const http = vi.fn(async (_config: AxiosRequestConfig) => {
    if (answer instanceof Error) throw answer
    const { body = '', status = 200 } = answer
    const data = typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body)
    return { data, status }
  })
  const assertPublic = vi.fn(async (_url: string) => {})
  const client = createNextcloudClient({ allowPrivate: () => allowPrivate, assertPublic, http })
  return { assertPublic, client, http, sent: () => http.mock.calls[0]?.[0] }
}

const messageOf = async (promise: Promise<unknown>): Promise<string> => {
  try {
    await promise
  } catch (error) {
    if (error instanceof Error) return error.message
  }
  throw new Error('expected a rejection')
}

describe('normalizeServerUrl', () => {
  test.each([
    ['https://cloud.example.org', BASE],
    ['  cloud.example.org/ ', BASE],
    ['cloud.example.org:8443', 'https://cloud.example.org:8443'],
    ['http://nextcloud.lan/', 'http://nextcloud.lan'],
    ['HTTPS://Cloud.Example.org', BASE],
    ['https://alice:pw@cloud.example.org/?a=1#b', BASE],
    ['https://cloud.example.org/index.php/apps/calendar/dayGridMonth/now', BASE],
    ['https://cloud.example.org/login?redirect_url=/apps/files', BASE],
    ['https://cloud.example.org/login/v2', BASE],
    ['https://example.org/nextcloud/', 'https://example.org/nextcloud'],
    ['https://example.org/nextcloud/index.php/login', 'https://example.org/nextcloud'],
    ['https://example.org/logins', 'https://example.org/logins'],
  ])('reads %s as %s', (raw, expected) => {
    expect(normalizeServerUrl(raw)).toBe(expected)
  })

  test.each(['ftp://cloud.example.org', 'javascript:alert(1)', 'https://', 'not an address'])(
    'refuses %s',
    (raw) => {
      expect(() => normalizeServerUrl(raw)).toThrow(/^The Nextcloud address /)
    },
  )
})

describe('startLogin', () => {
  test('posts to the login flow and answers where to sign in and poll', async () => {
    const { client, sent } = setup({ body: started() })
    expect(await client.startLogin(BASE)).toEqual({
      login_url: `${BASE}/login/v2/flow/abc`,
      poll_endpoint: `${BASE}/login/v2/poll`,
      poll_token: TOKEN,
    })
    expect(sent()).toMatchObject({
      headers: { 'User-Agent': 'Aurboda' },
      maxRedirects: 0,
      method: 'POST',
      url: `${BASE}/index.php/login/v2`,
    })
    expect(sent()?.data).toBeUndefined()
  })

  test.each([
    ['poll endpoint', { endpoint: 'https://evil.example.com/login/v2/poll' }],
    ['login page', { login: 'https://evil.example.com/login' }],
    ['login page on another scheme', { login: 'http://cloud.example.org/login' }],
    ['login page that is a script', { login: 'javascript:alert(1)' }],
  ])('refuses a %s of another origin', async (_what, overrides) => {
    const { client } = setup({ body: started(overrides) })
    await expect(client.startLogin(BASE)).rejects.toThrow(
      'Nextcloud answered with a sign-in address on another host',
    )
  })

  test.each([['<html>Hello</html>'], [{ poll: {} }], ['']])('refuses an answer such as %j', async (body) => {
    const { client } = setup({ body })
    await expect(client.startLogin(BASE)).rejects.toThrow(
      'That address does not answer like a Nextcloud server',
    )
  })
})

describe('pollLogin', () => {
  test('a 404 means not signed in yet', async () => {
    const { client, sent } = setup({ body: [], status: 404 })
    expect(await client.pollLogin(login)).toBeNull()
    expect(sent()).toMatchObject({
      data: `token=${TOKEN}`,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      method: 'POST',
      url: login.poll_endpoint,
    })
  })

  test('answers the credentials and leaves out the server Nextcloud names', async () => {
    const { client } = setup({
      body: { appPassword: APP_PASSWORD, loginName: 'alice', server: 'https://wrong.example.com' },
    })
    expect(await client.pollLogin(login)).toEqual({ app_password: APP_PASSWORD, login_name: 'alice' })
  })

  test('any other status is an error', async () => {
    const { client } = setup({ status: 503 })
    await expect(client.pollLogin(login)).rejects.toMatchObject({
      message: 'Nextcloud answered 503',
      status: 503,
    })
  })
})

describe('getUserId', () => {
  const credentials = { app_password: APP_PASSWORD, login_name: 'alice' }

  test('asks Nextcloud who signed in', async () => {
    const { client, sent } = setup({ body: { ocs: { data: { id: 'u-123' }, meta: {} } } })
    expect(await client.getUserId(BASE, credentials)).toBe('u-123')
    expect(sent()).toMatchObject({
      headers: { Authorization: basic, 'OCS-APIRequest': 'true' },
      method: 'GET',
      url: `${BASE}/ocs/v2.php/cloud/user?format=json`,
    })
  })

  test.each([
    [{ body: { ocs: { data: [] } }, status: 401 }],
    [{ body: '<html/>' }],
    [Object.assign(new Error('x'), { code: 'ECONNRESET' })],
  ])('is the login name when that fails', async (answer) => {
    expect(await setup(answer).client.getUserId(BASE, credentials)).toBe('alice')
  })
})

describe('revokeAppPassword', () => {
  test('deletes the app password', async () => {
    const { client, sent } = setup({ status: 200 })
    expect(await client.revokeAppPassword(connection)).toBe(true)
    expect(sent()).toMatchObject({
      headers: { Authorization: basic, 'OCS-APIRequest': 'true' },
      method: 'DELETE',
      url: `${BASE}/ocs/v2.php/core/apppassword`,
    })
  })

  test('one Nextcloud refuses already is gone too; any other failure is not', async () => {
    expect(await setup({ status: 401 }).client.revokeAppPassword(connection)).toBe(true)
    expect(await setup({ status: 403 }).client.revokeAppPassword(connection)).toBe(false)
    expect(await setup(new Error('x')).client.revokeAppPassword(connection)).toBe(false)
  })
})

describe('listCalendars', () => {
  test('asks for the calendar home of the user id', async () => {
    const { client, sent } = setup({ body: CALENDAR_HOME_XML, status: 207 })
    const calendars = await client.listCalendars(connection)
    expect(calendars.map(({ display_name }) => display_name)).toEqual([
      'Personal',
      'Contact birthdays',
      'Family & friends 🎂 (Bob)',
    ])
    expect(sent()).toMatchObject({
      headers: { Authorization: basic, 'Content-Type': 'application/xml; charset=utf-8', Depth: '1' },
      method: 'PROPFIND',
      url: `${BASE}/remote.php/dav/calendars/alice/`,
    })
    for (const property of ['resourcetype', 'displayname', 'getctag', 'calendar-color', 'deleted-at']) {
      expect(sent()?.data).toContain(`:${property}/>`)
    }
  })

  test('the user id is encoded, and the path of the instance is kept', async () => {
    const { client, sent } = setup({ body: CALENDAR_HOME_XML, status: 207 })
    await client.listCalendars({ ...connection, server_url: 'https://example.org/nc', user_id: 'a b@c/d' })
    expect(sent()?.url).toBe('https://example.org/nc/remote.php/dav/calendars/a%20b%40c%2Fd/')
  })

  test('a refused sign-in carries its status', async () => {
    await expect(setup({ status: 401 }).client.listCalendars(connection)).rejects.toMatchObject({
      message: 'Nextcloud refused the sign-in (401): sign in again',
      status: 401,
    })
  })

  test('a 200 is not a calendar list', async () => {
    await expect(setup({ body: '<html/>' }).client.listCalendars(connection)).rejects.toThrow(
      'Nextcloud answered 200',
    )
  })
})

describe('listAddressBooks', () => {
  test('asks for the address book home of the user id', async () => {
    const { client, sent } = setup({ body: ADDRESSBOOK_HOME_XML, status: 207 })
    const books = await client.listAddressBooks(connection)
    expect(books.map(({ display_name }) => display_name)).toEqual([
      'Contacts',
      'Accounts',
      'Recently contacted',
    ])
    expect(sent()).toMatchObject({
      headers: { Authorization: basic, 'Content-Type': 'application/xml; charset=utf-8', Depth: '1' },
      maxContentLength: 5 * 1024 * 1024,
      method: 'PROPFIND',
      url: `${BASE}/remote.php/dav/addressbooks/users/alice/`,
    })
  })

  test('the user id is encoded, and the path of the instance is kept', async () => {
    const { client, sent } = setup({ body: ADDRESSBOOK_HOME_XML, status: 207 })
    await client.listAddressBooks({ ...connection, server_url: 'https://example.org/nc', user_id: 'a b@c/d' })
    expect(sent()?.url).toBe('https://example.org/nc/remote.php/dav/addressbooks/users/a%20b%40c%2Fd/')
  })

  test('a refused sign-in and another document are errors', async () => {
    await expect(setup({ status: 401 }).client.listAddressBooks(connection)).rejects.toMatchObject({
      status: 401,
    })
    await expect(setup({ body: '<html/>', status: 207 }).client.listAddressBooks(connection)).rejects.toThrow(
      'Nextcloud did not answer with a list of address books',
    )
  })
})

describe('listContacts', () => {
  test('reports on the address book, with room for photos nobody asked for', async () => {
    const { client, sent } = setup({ body: ADDRESSBOOK_CARDS_XML, status: 207 })
    const contacts = await client.listContacts(
      { ...connection, server_url: 'https://cloud.example.org/nc' },
      BOOK_PATH,
    )
    expect(contacts.map(({ name, uid }) => [name, uid])).toEqual([
      ['Anna Lind', 'uid-anna-1'],
      ['Omit Year', 'uid-apple-3'],
      ['Érik Åström', 'uid-erik-2'],
    ])
    expect(sent()).toMatchObject({
      headers: { Authorization: basic, Depth: '1' },
      maxContentLength: 20 * 1024 * 1024,
      method: 'REPORT',
      url: `${BASE}${BOOK_PATH}`,
    })
    expect(sent()?.data).toContain('<card:prop name="X-ABLABEL"/>')
    expect(sent()?.data).not.toContain('PHOTO')
  })

  test('another status and another document are errors', async () => {
    await expect(setup({ status: 404 }).client.listContacts(connection, BOOK_PATH)).rejects.toMatchObject({
      status: 404,
    })
    await expect(
      setup({ body: 'x', status: 207 }).client.listContacts(connection, BOOK_PATH),
    ).rejects.toThrow('Nextcloud did not answer with a list of contacts')
  })
})

describe('listFolder', () => {
  test('asks one level deep and answers what is in the folder', async () => {
    const { client, sent } = setup({ body: SPORT_FOLDER_XML, status: 207 })
    const { entries, etag } = await client.listFolder(connection, '/Sport')
    expect(etag).toBe('"6b2efde41284b"')
    expect(entries.map(({ path }) => path)).toEqual(['/Sport/2026 år/', '/Sport/morning.fit'])
    expect(sent()).toMatchObject({
      headers: { Authorization: basic, Depth: '1' },
      maxContentLength: 20 * 1024 * 1024,
      method: 'PROPFIND',
      url: `${BASE}/remote.php/dav/files/alice/Sport/`,
    })
  })

  test('tells a folder that is not there from an answer that is no folder', async () => {
    await expect(setup({ status: 404 }).client.listFolder(connection, '/x')).rejects.toMatchObject({
      status: 404,
    })
    await expect(setup({ body: 'x', status: 207 }).client.listFolder(connection, '/x')).rejects.toMatchObject(
      { message: 'Nextcloud did not answer with a folder listing', status: 207 },
    )
  })
})

describe('downloadFile', () => {
  const bytes = new Uint8Array([1, 2, 3])
  const download = (answer: Parameters<typeof setup>[0], maxBytes = 3) =>
    setup(answer).client.downloadFile(connection, '/Sport/a.fit', maxBytes)

  test('gets the bytes, with the same guard as every request', async () => {
    const { assertPublic, client, sent } = setup({ body: bytes })
    expect(await client.downloadFile(connection, '/Sport/2026 år/a#1.fit', 3)).toEqual(bytes)
    const url = `${BASE}/remote.php/dav/files/alice/Sport/2026%20%C3%A5r/a%231.fit`
    expect(assertPublic).toHaveBeenCalledWith(url)
    expect(sent()).toMatchObject({
      headers: { Authorization: basic, 'User-Agent': 'Aurboda' },
      httpsAgent: publicOnlyAgents.httpsAgent,
      maxRedirects: 0,
      method: 'GET',
      proxy: false,
      responseType: 'arraybuffer',
      timeout: 300_000,
      url,
    })
  })

  test('one longer than listed is told from other errors', async () => {
    const error = await download({ body: bytes }, 2).catch((err: unknown) => err)
    expect(isOversizedAnswer(error)).toBe(true)
    expect(error).not.toHaveProperty('status', expect.anything())
  })

  test.each([302, 401, 404, 423, 503])(
    'a %i is an error with that status, however long its body',
    async (status) => {
      const error = await download({ body: bytes, status }, 1).catch((err: unknown) => err)
      expect(error).toMatchObject({ status })
      expect(isOversizedAnswer(error)).toBe(false)
    },
  )
})

describe('what may be reached', () => {
  test('without the flag only https, on agents that stay off private addresses', async () => {
    const { assertPublic, client, http, sent } = setup({ body: started() })
    await expect(client.startLogin('http://cloud.example.org')).rejects.toThrow(
      'The Nextcloud address must use https',
    )
    expect(http).not.toHaveBeenCalled()

    await client.startLogin(BASE)
    expect(assertPublic).toHaveBeenCalledWith(`${BASE}/index.php/login/v2`)
    expect(sent()).toMatchObject({ httpsAgent: publicOnlyAgents.httpsAgent, proxy: false })
  })

  test('with the flag also http and private addresses', async () => {
    const base = 'http://nextcloud.lan'
    const body = started({ endpoint: `${base}/login/v2/poll`, login: `${base}/login/v2/flow/abc` })
    const { assertPublic, client, sent } = setup({ body }, { allowPrivate: true })
    await client.startLogin(base)
    expect(assertPublic).not.toHaveBeenCalled()
    expect(sent()?.httpsAgent).toBeUndefined()
  })

  test('a private address names the flag', async () => {
    const { assertPublic, client } = setup()
    assertPublic.mockRejectedValue(new SafeFetchError('Refusing (10.0.0.1)', 'private_address'))
    await expect(client.startLogin(BASE)).rejects.toThrow('CALENDAR_ALLOW_PRIVATE_ADDRESSES=true')
  })

  test('a redirect is an error', async () => {
    await expect(setup({ status: 302 }).client.startLogin(BASE)).rejects.toThrow(
      'Nextcloud answered 302 (a redirect): check the address',
    )
  })
})

test('no error message carries a credential or the URL', async () => {
  const leaky = Object.assign(new Error(`failed ${BASE} ${APP_PASSWORD} ${TOKEN} ${basic}`), {
    code: 'ECONNREFUSED',
    config: { headers: { Authorization: basic }, url: BASE },
  })
  const answers = [
    leaky,
    ...[302, 401, 404, 500].map((status) => ({ body: `${APP_PASSWORD} ${TOKEN}`, status })),
    { body: { login: 'x', poll: { endpoint: BASE, token: TOKEN } } },
  ]
  for (const answer of answers) {
    const { client } = setup(answer)
    const messages = await Promise.all([
      messageOf(client.startLogin(BASE)),
      messageOf(client.listCalendars(connection)),
      messageOf(client.listAddressBooks(connection)),
      messageOf(client.listContacts(connection, BOOK_PATH)),
      messageOf(client.listFolder(connection, '/Sport')),
      messageOf(client.downloadFile(connection, '/Sport/a.fit', 1)),
      ...('status' in answer && answer.status === 404 ? [] : [messageOf(client.pollLogin(login))]),
    ])
    for (const message of messages) {
      expect(message).not.toMatch(/app-pass-word|poll-token|Basic|cloud\.example\.org/)
    }
  }
  expect(await messageOf(setup(leaky).client.startLogin(BASE))).toBe(
    'Could not reach Nextcloud (ECONNREFUSED)',
  )
})
