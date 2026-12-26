import { addMinutes } from 'date-fns'
import { describe, expect, test, vi } from 'vitest'

import type {
  ChosenNextcloudCalendar,
  NextcloudCalendarRow,
  NextcloudConnection,
  NextcloudLogin,
} from '../db/index.ts'
import type { ListedCalendar } from '../integrations/nextcloud/calendar-home.ts'

import { chooseCalendars, createNextcloudService, type NextcloudServiceDeps, runParts } from './nextcloud.ts'

const NOW = new Date('2026-06-01T06:00:00Z')
const BASE = 'https://cloud.example.org'

const connection: NextcloudConnection = {
  app_password: 'old-secret',
  login_name: 'alice',
  server_url: BASE,
  user_id: 'alice',
}

const started = {
  login_url: `${BASE}/login/v2/flow/a`,
  poll_endpoint: `${BASE}/login/v2/poll`,
  poll_token: 'token-secret',
}

const pending: NextcloudLogin = { ...started, server_url: BASE, started_at: NOW }

const row = (name: string, overrides: Partial<NextcloudCalendarRow> = {}): NextcloudCalendarRow => ({
  color: null,
  ctag: 'c1',
  display_name: name,
  error: null,
  href: `/dav/${name}/`,
  last_synced_at: null,
  name,
  ...overrides,
})

const listed = (display_name: string, href = `/dav/${display_name}/`): ListedCalendar => ({
  display_name,
  href,
})

const setup = ({
  calendars = [] as NextcloudCalendarRow[],
  connected = null as NextcloudConnection | null,
  icsNames = [] as string[],
  listing = [] as ListedCalendar[],
  login = null as NextcloudLogin | null,
  now = NOW,
} = {}) => {
  const stored = { calendars, connection: connected, login }
  const client = {
    getUserId: vi.fn(async () => 'alice'),
    listCalendars: vi.fn(async () => listing),
    pollLogin: vi.fn(
      async (): Promise<{ app_password: string; login_name: string } | null> => ({
        app_password: 'new-secret',
        login_name: 'alice',
      }),
    ),
    revokeAppPassword: vi.fn(async () => true),
    startLogin: vi.fn(async () => started),
  }
  const deps = {
    clearAuthFailures: vi.fn(async () => {}),
    client,
    contacts: {
      clearContacts: vi.fn(async () => {}),
      linkContacts: vi.fn(async () => ({ data: [], failed: [], success: true })),
      listContacts: vi.fn(async () => ({ addressbooks: [], data: [], success: true })),
      unlinkContact: vi.fn(async () => true),
    },
    files: {
      clearFiles: vi.fn(async () => {}),
      getFolder: vi.fn(async () => ({ folder_path: null, success: true })),
      listFolders: vi.fn(async () => ({ folders: [], path: '/', success: true })),
      setFolder: vi.fn(async () => ({ folder_path: null, success: true })),
    },
    deleteConnection: vi.fn(async () => void (stored.connection = null)),
    deleteLogin: vi.fn(async () => void (stored.login = null)),
    getCalendars: async () => stored.calendars,
    getConnection: async () => stored.connection,
    getIcsCalendarNames: async () => icsNames,
    getLogin: async () => stored.login,
    getVisibleSyncStates: async () => [],
    now: () => now,
    resetSyncState: vi.fn(async () => {}),
    runPass: vi.fn(async () => {}),
    setCalendars: vi.fn(async (_user: string, chosen: ChosenNextcloudCalendar[]) => {
      stored.calendars = chosen.map(
        ({ color, display_name, href, name }) =>
          stored.calendars.find((calendar) => calendar.href === href) ??
          row(name, { color: color ?? null, ctag: null, display_name, href }),
      )
    }),
    setConnection: vi.fn(async (_user: string, next: NextcloudConnection) => void (stored.connection = next)),
    setLogin: vi.fn(async (_user: string, next: NextcloudLogin) => void (stored.login = next)),
  } satisfies NextcloudServiceDeps
  return { client, deps, service: createNextcloudService(deps), stored }
}

describe('getConnection', () => {
  test('tells the server, the name and a pending sign-in, and no secret', async () => {
    const { service } = setup({ connected: connection, login: pending })
    const answer = await service.getConnection('alice')
    expect(answer).toEqual({
      connected: true,
      login_name: 'alice',
      pending_login: { expires_at: '2026-06-01T06:20:00.000Z', login_url: started.login_url },
      server_url: BASE,
      success: true,
    })
    expect(JSON.stringify(answer)).not.toContain('secret')
  })

  test('leaves out an expired sign-in', async () => {
    const { service } = setup({ login: pending, now: addMinutes(NOW, 20) })
    expect(await service.getConnection('alice')).toEqual({ connected: false, success: true })
  })
})

describe('signing in', () => {
  test('starts at the base of the address and stores the pending sign-in', async () => {
    const { client, deps, service } = setup()
    const answer = await service.startLogin('alice', 'cloud.example.org/index.php/login')
    expect(answer).toEqual({
      expires_at: '2026-06-01T06:20:00.000Z',
      login_url: started.login_url,
      success: true,
    })
    expect(client.startLogin).toHaveBeenCalledWith(BASE)
    expect(deps.setLogin).toHaveBeenCalledWith('alice', pending)
  })

  test('a poll without a started sign-in says so, and whether one is connected', async () => {
    const { client, service } = setup({ connected: connection })
    expect(await service.pollLogin('alice')).toMatchObject({ connected: true, status: 'not_started' })
    expect(client.pollLogin).not.toHaveBeenCalled()
  })

  test('is pending until the user is done', async () => {
    const { client, deps, service } = setup({ login: pending })
    client.pollLogin.mockResolvedValue(null)
    expect(await service.pollLogin('alice')).toEqual({ connected: false, status: 'pending', success: true })
    expect(client.pollLogin).toHaveBeenCalledTimes(1)
    expect(deps.deleteLogin).not.toHaveBeenCalled()
  })

  test('expires after 20 minutes without asking Nextcloud', async () => {
    const { client, service, stored } = setup({ login: pending, now: addMinutes(NOW, 20) })
    expect(await service.pollLogin('alice')).toMatchObject({ status: 'expired' })
    expect(client.pollLogin).not.toHaveBeenCalled()
    expect(stored.login).toBeNull()
  })

  test('stores the connection in the poll that gets it, for the address the user entered', async () => {
    const { client, deps, service, stored } = setup({ login: pending })
    client.getUserId.mockResolvedValue('u-1')
    const answer = await service.pollLogin('alice')
    expect(answer).toEqual({
      connected: true,
      login_name: 'alice',
      server_url: BASE,
      status: 'connected',
      success: true,
    })
    expect(stored.connection).toEqual({
      app_password: 'new-secret',
      login_name: 'alice',
      server_url: BASE,
      user_id: 'u-1',
    })
    expect(stored.login).toBeNull()
    expect(deps.clearAuthFailures).toHaveBeenCalledWith('alice')
    expect(deps.runPass).toHaveBeenCalledExactlyOnceWith('alice')
    expect(client.revokeAppPassword).not.toHaveBeenCalled()

    expect(await service.pollLogin('alice')).toMatchObject({ connected: true, status: 'not_started' })
    expect(client.pollLogin).toHaveBeenCalledTimes(1)
  })

  test('again as the same user withdraws the old app password and keeps the chosen calendars and contacts', async () => {
    const { client, deps, service, stored } = setup({
      calendars: [row('Home')],
      connected: connection,
      login: pending,
    })
    client.revokeAppPassword.mockResolvedValue(false)
    await service.pollLogin('alice')
    expect(client.revokeAppPassword).toHaveBeenCalledExactlyOnceWith(connection)
    expect(stored.connection?.app_password).toBe('new-secret')
    expect(stored.calendars).toHaveLength(1)
    expect(deps.contacts.clearContacts).not.toHaveBeenCalled()
    expect(deps.files.clearFiles).not.toHaveBeenCalled()
  })

  test.each([
    ['user', { user_id: 'bob' }],
    ['server', { server_url: 'https://other.example.org' }],
  ])('as another %s forgets the chosen calendars and contacts', async (_what, before) => {
    const { deps, service, stored } = setup({
      calendars: [row('Home')],
      connected: { ...connection, ...before },
      login: pending,
    })
    await service.pollLogin('alice')
    expect(stored.calendars).toEqual([])
    expect(deps.contacts.clearContacts).toHaveBeenCalledExactlyOnceWith('alice')
    expect(deps.files.clearFiles).toHaveBeenCalledExactlyOnceWith('alice')
  })
})

describe('disconnect', () => {
  test.each([true, false])('forgets everything when the app password was withdrawn: %s', async (revoked) => {
    const { client, deps, service, stored } = setup({
      calendars: [row('Home')],
      connected: connection,
      login: pending,
    })
    client.revokeAppPassword.mockResolvedValue(revoked)
    expect(await service.disconnect('alice')).toEqual({ revoked, success: true })
    expect(stored).toEqual({ calendars: [], connection: null, login: null })
    expect(deps.contacts.clearContacts).toHaveBeenCalledWith('alice')
    expect(deps.files.clearFiles).toHaveBeenCalledWith('alice')
    expect(deps.resetSyncState).toHaveBeenCalledWith('alice')
  })

  test('without a connection drops the pending sign-in and has nothing to withdraw', async () => {
    const { client, service, stored } = setup({ login: pending })
    expect(await service.disconnect('alice')).toEqual({ revoked: false, success: true })
    expect(client.revokeAppPassword).not.toHaveBeenCalled()
    expect(stored.login).toBeNull()
  })
})

describe('chooseCalendars', () => {
  const namesOf = (...args: Parameters<typeof chooseCalendars>) =>
    chooseCalendars(...args).map(({ name }) => name)

  test('takes the Nextcloud name when it is free', () => {
    expect(namesOf([listed(' Home '), listed('Work')], [], ['Other'])).toEqual(['Home', 'Work'])
  })

  test('adds to a name an ICS calendar or another Nextcloud calendar has', () => {
    const selected = [listed('Home', '/a/'), listed('Home', '/b/'), listed('Home', '/c/')]
    expect(namesOf(selected, [], ['Home'])).toEqual([
      'Home (Nextcloud)',
      'Home (Nextcloud 2)',
      'Home (Nextcloud 3)',
    ])
  })

  test('one that stays chosen keeps its name, also when a new one comes first', () => {
    const selected = [listed('Home', '/new/'), listed('Renamed', '/kept/')]
    const before = [
      { href: '/kept/', name: 'Home' },
      { href: '/dropped/', name: 'Home (Nextcloud)' },
    ]
    expect(chooseCalendars(selected, before, [])).toMatchObject([
      { display_name: 'Home', name: 'Home (Nextcloud)' },
      { display_name: 'Renamed', name: 'Home' },
    ])
  })

  test('names an unnamed one, and keeps names within 200 characters', () => {
    expect(namesOf([listed('  ', '/a/')], [], [])).toEqual(['Nextcloud calendar'])
    const [name] = namesOf([listed('x'.repeat(300), '/a/')], [], ['x'.repeat(200)])
    expect(name).toBe(`${'x'.repeat(188)} (Nextcloud)`)
  })
})

describe('the calendars', () => {
  test('need a connection', async () => {
    const { service } = setup()
    await expect(service.listCalendars('alice')).rejects.toThrow('Nextcloud is not connected')
    await expect(service.setCalendars('alice', [])).rejects.toThrow('Nextcloud is not connected')
  })

  test('are listed with the chosen ones marked and a missing one last', async () => {
    const { service } = setup({
      calendars: [
        row('Gone', { error: 'The calendar is no longer on Nextcloud' }),
        row('Home (Nextcloud)', { color: '#0082c9', href: '/dav/Home/', last_synced_at: NOW }),
      ],
      connected: connection,
      listing: [{ color: '#00679e', ...listed('Home') }, listed('Work')],
    })
    expect(await service.listCalendars('alice')).toEqual({
      data: [
        {
          color: '#00679e',
          display_name: 'Home',
          href: '/dav/Home/',
          last_synced_at: NOW.toISOString(),
          name: 'Home (Nextcloud)',
          selected: true,
        },
        { display_name: 'Work', href: '/dav/Work/', selected: false },
        {
          display_name: 'Gone',
          error: 'The calendar is no longer on Nextcloud',
          href: '/dav/Gone/',
          missing: true,
          name: 'Gone',
          selected: true,
        },
      ],
      success: true,
    })
  })

  test('an href that Nextcloud does not list is refused and nothing is stored', async () => {
    const { deps, service } = setup({ connected: connection, listing: [listed('Home')] })
    await expect(service.setCalendars('alice', ['/dav/Home/', '/dav/Other/'])).rejects.toThrow(
      'Not one of your Nextcloud calendars: /dav/Other/',
    )
    expect(deps.setCalendars).not.toHaveBeenCalled()
  })

  test('choosing sets the whole selection, a repeated href once', async () => {
    const { deps, service } = setup({
      calendars: [row('Work')],
      connected: connection,
      icsNames: ['Home'],
      listing: [listed('Home'), listed('Work')],
    })
    const { data } = await service.setCalendars('alice', ['/dav/Home/', '/dav/Home/'])
    expect(deps.setCalendars).toHaveBeenCalledExactlyOnceWith('alice', [
      { color: undefined, display_name: 'Home', href: '/dav/Home/', name: 'Home (Nextcloud)' },
    ])
    expect(data.map(({ name, selected }) => [name, selected])).toEqual([
      ['Home (Nextcloud)', true],
      [undefined, false],
    ])
  })
})

test('a sync starts only while connected', async () => {
  expect(await setup().service.startSync('alice')).toBe('not_connected')
  const { deps, service } = setup({ connected: connection })
  expect(await service.startSync('alice')).toBe('syncing')
  expect(deps.runPass).toHaveBeenCalledWith('alice')
})

describe('runParts', () => {
  test('runs every part in order, and fails with the first error once all have run', async () => {
    const ran: string[] = []
    const part = (name: string, error?: string) => async () => {
      ran.push(name)
      if (error) throw new Error(error)
    }
    await expect(runParts([part('a', 'first'), part('b'), part('c', 'second')])).rejects.toThrow('first')
    expect(ran).toEqual(['a', 'b', 'c'])
    await runParts([part('d')])
    expect(ran).toEqual(['a', 'b', 'c', 'd'])
  })
})
