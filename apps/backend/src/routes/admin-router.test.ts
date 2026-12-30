import express, { type RequestHandler } from 'express'
import supertest from 'supertest'
import { describe, expect, test, vi } from 'vitest'

import type { AccountDeleter } from '../services/account-deletion.ts'
import type { AccountPlans } from '../services/account-plan.ts'
import type { AdminUsers } from '../services/admin-users.ts'
import type { CentralDb } from '../services/central-db.ts'
import type { Mailer } from '../services/email.ts'
import type { InvitationAuth } from '../services/invitation.ts'
import type { OuraWebhookManager } from '../services/oura-webhook-manager.ts'
import type { PublicTagModeration } from '../services/public-tag-moderation.ts'
import type { RelayActions } from '../services/relays.ts'

import { dropboxRedirectUri } from '../integrations/dropbox/client.ts'
import { garminOAuthRedirectUri } from '../integrations/garmin/oauth-client.ts'
import { garminPushUrl } from '../integrations/garmin/push.ts'
import { gravlRedirectUri } from '../integrations/gravl/client.ts'
import { wahooRedirectUri, wahooWebhookUrl } from '../integrations/wahoo/client.ts'
import { withingsNotifyUrl, withingsRedirectUri } from '../integrations/withings/client.ts'
import { createInvitationAuth, readInvitationsCancelledAt } from '../services/invitation.ts'
import { createTokenBucketLimiter } from '../services/rate-limit.ts'
import { createAdminRouter } from './admin-router.ts'

const redirectUris = {
  dropbox: dropboxRedirectUri('https://api.example.test/api'),
  garmin: garminOAuthRedirectUri('https://api.example.test/api'),
  garminPush: garminPushUrl('https://api.example.test/api', 'fake-session-secret'),
  gravl: gravlRedirectUri('https://api.example.test/api'),
  withings: withingsRedirectUri('https://api.example.test/api'),
  withingsNotify: withingsNotifyUrl('https://api.example.test/api'),
  wahoo: wahooRedirectUri('https://api.example.test/api'),
  wahooWebhook: wahooWebhookUrl('https://api.example.test/api'),
}

const centralDb = {
  getAdminCount: vi.fn().mockResolvedValue(1),
  getAuditLogRetentionDays: vi.fn().mockResolvedValue(3),
  getLastFmApiKey: vi.fn().mockResolvedValue(null),
  getOuraWebhookEnabled: vi.fn().mockResolvedValue(false),
  getServerSetting: vi.fn().mockResolvedValue(null),
  getSignupMode: vi.fn().mockResolvedValue('closed'),
  listFailingDeliveryHosts: vi.fn().mockResolvedValue([
    {
      failures: 2,
      first_failed_at: new Date('2026-11-14T10:00:00Z'),
      inbox_host: 'down.example',
      last_error: 'Error: ECONNREFUSED',
      last_failed_at: new Date('2026-11-14T11:00:00Z'),
      last_inbox: 'https://down.example/inbox',
      last_status: null,
      last_succeeded_at: new Date('2026-11-13T09:00:00Z'),
    },
  ]),
  listInstanceTagFollows: vi.fn().mockResolvedValue([]),
  setServerSetting: vi.fn().mockResolvedValue(undefined),
} as unknown as CentralDb

const pass: RequestHandler = (req, _res, next) => {
  req.user = 'root'
  next()
}
const forbid: RequestHandler = (_req, res) => {
  res.status(403).json({ error: 'Forbidden', success: false })
}

const noPlan = {
  ends_at: null,
  paid_until: null,
  plan: null,
  plan_note: null,
  read_only_at: null,
  state: 'active' as const,
  trial_ends_at: null,
}

const overview = {
  ...noPlan,
  created_at: null,
  email: 'alice@example.com',
  ingest: { items_30d: 0, last_at: null, per_day_30d: 0, per_day_7d: 0, sources: [] },
  is_admin: true,
  last_api_at: null,
  last_ui_at: '2026-11-06T10:00:00.000Z',
  pre_existing: true,
  retired_tools_30d: [],
  storage_bytes: 1024,
  use: {
    android: { active_days_30d: 0, last_at: null, reads_30d: 0, writes_30d: 0 },
    api: { active_days_30d: 0, last_at: null, reads_30d: 0, writes_30d: 0 },
    mcp: { active_days_30d: 0, last_at: null, reads_30d: 0, writes_30d: 0 },
    web: { active_days_30d: 1, last_at: '2026-11-06T10:00:00.000Z', reads_30d: 3, writes_30d: 0 },
  },
  username: 'alice',
}

const adminUsers: AdminUsers = {
  getUserUsage: vi.fn(async (username: string) =>
    username === 'alice'
      ? {
          ...noPlan,
          created_at: null,
          daily: [],
          email: 'alice@example.com',
          is_admin: true,
          largest_tables: [{ bytes: 512, table: 'time_series' }],
          pre_existing: true,
          since: '2026-08-09',
          storage_bytes: 1024,
          username,
        }
      : null,
  ),
  listUsersOverview: vi.fn(async () => [overview]),
}

const deleteAccount = vi.fn<AccountDeleter>(async (username, { confirmUsername }) => {
  if (confirmUsername !== username) {
    return { error: 'confirmation_mismatch', message: 'mismatch', ok: false }
  }
  if (username === 'root') return { error: 'last_admin', message: 'last admin', ok: false }
  if (username !== 'alice') return { error: 'not_found', message: 'User not found', ok: false }
  return { ok: true }
})

const accountPlans: AccountPlans = {
  billingSettingsChanged: vi.fn(async () => {}),
  getMyPlan: vi.fn(),
  setUserPlan: vi.fn(async (username: string, body) =>
    username === 'alice'
      ? {
          ...noPlan,
          paid_until: body.paid_until ?? null,
          plan: 'paid' as const,
          plan_note: body.plan_note ?? null,
        }
      : null,
  ),
}

const relayRecord = {
  actor_uri: null,
  created_at: new Date('2026-11-10T00:00:00Z'),
  follow_activity_id: 'https://web.example.test/actor/follows/11111111-1111-4111-8111-111111111111',
  id: '11111111-1111-4111-8111-111111111111',
  inbox_uri: 'https://tags.pub/user/_____relay_____/inbox',
  last_error: null,
  state: 'pending' as const,
  style: 'mastodon' as const,
  updated_at: new Date('2026-11-10T00:00:00Z'),
  url: 'https://tags.pub/user/_____relay_____/inbox',
}

const relayActions: RelayActions = {
  add: vi.fn(async ({ url }) =>
    url === relayRecord.url
      ? { ok: true as const, record: relayRecord }
      : { error: 'That relay is already added.', ok: false as const, status: 409 },
  ),
  list: vi.fn(async () => []),
  remove: vi.fn(async (id: string) => id === relayRecord.id),
}

const publicTagActions = { apply: vi.fn(async () => ({ followed: [], unresolved: [] })) }

const POST_ID = '22222222-2222-4222-8222-222222222222'
const hiddenPost = {
  actor_uri: 'https://spam.example/users/x',
  hidden_at: '2026-11-15T00:00:00.000Z',
  hidden_by: 'root',
  id: '33333333-3333-4333-8333-333333333333',
  note_uri: 'https://spam.example/notes/1',
}
const block = {
  created_at: '2026-11-15T00:00:00.000Z',
  created_by: 'root',
  id: '44444444-4444-4444-8444-444444444444',
  kind: 'domain' as const,
  value: 'spam.example',
}

const moderation: PublicTagModeration = {
  addBlock: vi.fn(async (input) =>
    input.value === 'web.example.test'
      ? { error: 'own host', ok: false as const, status: 400 as const }
      : { block, ok: true as const, removed_posts: 3 },
  ),
  hide: vi.fn(async (id: string) => (id === POST_ID ? hiddenPost : null)),
  listBlocks: vi.fn(async () => [block]),
  listHidden: vi.fn(async () => [hiddenPost]),
  removeBlock: vi.fn(async (id: string) => id === block.id),
  unhide: vi.fn(async (id: string) => id === hiddenPost.id),
}

const postUpdates = {
  start: vi.fn(
    async (): Promise<{ done: Promise<void>; posts: number } | null> => ({
      done: Promise.resolve(),
      posts: 7,
    }),
  ),
}

const buildApp = (
  adminMiddleware: RequestHandler = pass,
  ouraWebhookManager: OuraWebhookManager | null = null,
) => {
  const app = express()
  app.use(express.json())
  app.use(
    '/admin',
    createAdminRouter(
      pass,
      adminMiddleware,
      centralDb,
      adminUsers,
      {} as InvitationAuth,
      'https://web.example.test',
      redirectUris,
      async (username) => username === 'fiddur' || username === 'alice',
      ouraWebhookManager,
      deleteAccount,
      accountPlans,
      relayActions,
      publicTagActions,
      postUpdates,
      moderation,
    ),
  )
  return app
}

describe('invitations', () => {
  const buildInvitationApp = (adminMiddleware: RequestHandler = pass) => {
    const settings: Record<string, unknown> = {}
    const db = {
      ...centralDb,
      getServerSetting: vi.fn(async (key: string) => settings[key] ?? null),
      setServerSetting: vi.fn(async (key: string, value: unknown) => {
        settings[key] = value
      }),
    } as unknown as CentralDb
    const invitationAuth = createInvitationAuth('test-secret-key-32-bytes-long!!!', {
      cancelledAt: () => readInvitationsCancelledAt(db),
    })
    const audit = vi.fn(async () => {})
    const app = express()
    app.use(express.json())
    app.use(
      '/admin',
      createAdminRouter(
        pass,
        adminMiddleware,
        db,
        adminUsers,
        invitationAuth,
        'https://web.example.test',
        redirectUris,
        async () => true,
        null,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        audit,
      ),
    )
    return { app, audit, db, invitationAuth }
  }

  test('cancelling refuses the invitations created before, and the settings show when', async () => {
    const { app, invitationAuth } = buildInvitationApp()
    expect((await supertest(app).get('/admin/settings')).body.invitations_cancelled_at).toBeNull()
    const { token } = (await supertest(app).post('/admin/invitations').send({})).body
    expect(await invitationAuth.validateInvitationToken(token)).toEqual({ valid: true })

    const res = await supertest(app).post('/admin/invitations/cancel')

    expect(res.status).toBe(200)
    expect(res.body).toEqual({ cancelled_at: expect.any(String), success: true })
    expect(await invitationAuth.validateInvitationToken(token)).toMatchObject({ cancelled: true })
    const settings = await supertest(app).get('/admin/settings')
    expect(settings.body.invitations_cancelled_at).toBe(res.body.cancelled_at)
  })

  test('cancelling needs an admin with a session', async () => {
    const asUser = buildInvitationApp(forbid)
    expect((await supertest(asUser.app).post('/admin/invitations/cancel')).status).toBe(403)
    expect(asUser.db.setServerSetting).not.toHaveBeenCalled()

    const withApiToken = buildInvitationApp()
    const res = await supertest(withApiToken.app)
      .post('/admin/invitations/cancel')
      .set('Authorization', 'Bearer aur_pat_anything')
    expect(res.status).toBe(403)
    expect(withApiToken.db.setServerSetting).not.toHaveBeenCalled()
  })

  test("creating and cancelling are written to the admin's audit log, without the token", async () => {
    const { app, audit } = buildInvitationApp()
    const created = await supertest(app).post('/admin/invitations').send({})
    expect(audit.mock.calls).toEqual([
      ['root', 'settings', 'Created an invitation', { expires_at: created.body.expires_at }],
    ])
    expect(JSON.stringify(audit.mock.calls)).not.toContain(created.body.token)

    audit.mockClear()
    const cancelled = await supertest(app).post('/admin/invitations/cancel')
    expect(audit.mock.calls).toEqual([
      [
        'root',
        'settings',
        'Cancelled the outstanding invitations',
        { cancelled_at: cancelled.body.cancelled_at },
      ],
    ])
  })

  test('an invitation lasts at most 30 days', async () => {
    const { app } = buildInvitationApp()
    const res = await supertest(app).post('/admin/invitations').send({ expiry_hours: 721 })
    expect(res.status).toBe(400)
    expect(JSON.stringify(res.body)).toContain('An invitation lasts at most 30 days (720 hours)')
    expect((await supertest(app).post('/admin/invitations').send({ expiry_hours: 720 })).status).toBe(200)
  })
})

describe('admin settings', () => {
  test('GET returns the absolute Gravl redirect URI the OAuth flow uses', async () => {
    const res = await supertest(buildApp()).get('/admin/settings')
    expect(res.status).toBe(200)
    expect(res.body.gravl_redirect_uri).toBe('https://api.example.test/api/auth/gravlcb')
  })

  test('PATCH returns it too, so the cached settings keep it', async () => {
    const res = await supertest(buildApp()).patch('/admin/settings').send({ gravl_client_id: 'abc' })
    expect(res.status).toBe(200)
    expect(res.body.gravl_redirect_uri).toBe('https://api.example.test/api/auth/gravlcb')
  })

  test('GET returns the Garmin redirect URI and whether the Garmin credentials are set', async () => {
    vi.mocked(centralDb.getServerSetting).mockImplementation(async (key) =>
      key === 'garmin_client_id' ? 'fake-garmin-client-id' : null,
    )
    try {
      const res = await supertest(buildApp()).get('/admin/settings')
      expect(res.body.garmin_redirect_uri).toBe('https://api.example.test/api/auth/garmincb')
      expect(res.body.garmin_client_id_set).toBe(true)
      expect(res.body.garmin_client_secret_set).toBe(false)
      expect(JSON.stringify(res.body)).not.toContain('fake-garmin-client-id')
    } finally {
      vi.mocked(centralDb.getServerSetting).mockReset().mockResolvedValue(null)
    }
  })

  test('GET returns the Dropbox redirect URI and whether the app key and secret are set', async () => {
    vi.mocked(centralDb.getServerSetting).mockImplementation(async (key) =>
      key === 'dropbox_app_key' ? 'fake-dropbox-key' : null,
    )
    try {
      const res = await supertest(buildApp()).get('/admin/settings')
      expect(res.body.dropbox_redirect_uri).toBe('https://api.example.test/api/auth/dropboxcb')
      expect(res.body.dropbox_app_key_set).toBe(true)
      expect(res.body.dropbox_app_secret_set).toBe(false)
      expect(JSON.stringify(res.body)).not.toContain('fake-dropbox-key')

      vi.mocked(centralDb.getServerSetting).mockImplementation(async (key) =>
        key === 'dropbox_app_secret' ? 'fake-dropbox-secret' : null,
      )
      const withSecret = await supertest(buildApp()).get('/admin/settings')
      expect(withSecret.body.dropbox_app_secret_set).toBe(true)
      expect(JSON.stringify(withSecret.body)).not.toContain('fake-dropbox-secret')
    } finally {
      vi.mocked(centralDb.getServerSetting).mockReset().mockResolvedValue(null)
    }
  })

  test('PATCH stores the Dropbox app key and secret and clears them with null', async () => {
    vi.mocked(centralDb.setServerSetting).mockClear()
    await supertest(buildApp())
      .patch('/admin/settings')
      .send({ dropbox_app_key: 'fake-key', dropbox_app_secret: 'fake-secret' })
    expect(centralDb.setServerSetting).toHaveBeenCalledWith('dropbox_app_key', 'fake-key')
    expect(centralDb.setServerSetting).toHaveBeenCalledWith('dropbox_app_secret', 'fake-secret')
    await supertest(buildApp()).patch('/admin/settings').send({ dropbox_app_key: null })
    expect(centralDb.setServerSetting).toHaveBeenCalledWith('dropbox_app_key', '')
  })

  test('GET returns the Wahoo redirect URI and whether the client ID and secret are set', async () => {
    vi.mocked(centralDb.getServerSetting).mockImplementation(async (key) =>
      key === 'wahoo_client_secret'
        ? 'fake-wahoo-secret'
        : key === 'wahoo_webhook_token'
          ? 'fake-webhook-token'
          : null,
    )
    try {
      const res = await supertest(buildApp()).get('/admin/settings')
      expect(res.body.wahoo_redirect_uri).toBe('https://api.example.test/api/auth/wahoocb')
      expect(res.body.wahoo_webhook_url).toBe('https://api.example.test/api/webhooks/wahoo')
      expect(res.body.wahoo_client_id_set).toBe(false)
      expect(res.body.wahoo_client_secret_set).toBe(true)
      expect(res.body.wahoo_webhook_token_set).toBe(true)
      expect(JSON.stringify(res.body)).not.toContain('fake-wahoo-secret')
      expect(JSON.stringify(res.body)).not.toContain('fake-webhook-token')
    } finally {
      vi.mocked(centralDb.getServerSetting).mockReset().mockResolvedValue(null)
    }
  })

  test('PATCH stores the Wahoo client ID and secret and clears them with null', async () => {
    vi.mocked(centralDb.setServerSetting).mockClear()
    await supertest(buildApp())
      .patch('/admin/settings')
      .send({ wahoo_client_id: 'fake-id', wahoo_client_secret: 'fake-secret' })
    expect(centralDb.setServerSetting).toHaveBeenCalledWith('wahoo_client_id', 'fake-id')
    expect(centralDb.setServerSetting).toHaveBeenCalledWith('wahoo_client_secret', 'fake-secret')
    await supertest(buildApp()).patch('/admin/settings').send({ wahoo_client_secret: null })
    expect(centralDb.setServerSetting).toHaveBeenCalledWith('wahoo_client_secret', '')
  })

  test('PATCH stores a Wahoo webhook token of 24 characters or more, refuses a shorter one 400 and clears it', async () => {
    const patch = (wahoo_webhook_token: string | null) =>
      supertest(buildApp()).patch('/admin/settings').send({ wahoo_webhook_token })
    vi.mocked(centralDb.setServerSetting).mockClear()

    expect((await patch('x'.repeat(23))).status).toBe(400)
    expect(centralDb.setServerSetting).not.toHaveBeenCalled()

    const token = 'fake-token-of-24-letters'
    const stored = await patch(token)
    expect(stored.status).toBe(200)
    expect(JSON.stringify(stored.body)).not.toContain(token)
    expect(centralDb.setServerSetting).toHaveBeenLastCalledWith('wahoo_webhook_token', token)

    for (const cleared of [null, '']) {
      vi.mocked(centralDb.setServerSetting).mockClear()
      expect((await patch(cleared)).status).toBe(200)
      expect(centralDb.setServerSetting).toHaveBeenCalledWith('wahoo_webhook_token', '')
    }
  })

  test('GET returns the Garmin push URL with its secret path', async () => {
    const res = await supertest(buildApp()).get('/admin/settings')
    expect(res.body.garmin_push_url).toBe(redirectUris.garminPush)
    expect(res.body.garmin_push_url).toMatch(
      /^https:\/\/api\.example\.test\/api\/webhooks\/garmin\/[\w-]{43}$/,
    )
  })

  test('PATCH stores the Garmin credentials and clears them with null', async () => {
    vi.mocked(centralDb.setServerSetting).mockClear()
    const set = await supertest(buildApp())
      .patch('/admin/settings')
      .send({ garmin_client_id: 'fake-garmin-client-id', garmin_client_secret: 'fake-garmin-client-secret' })
    expect(set.status).toBe(200)
    expect(centralDb.setServerSetting).toHaveBeenCalledWith('garmin_client_id', 'fake-garmin-client-id')
    expect(centralDb.setServerSetting).toHaveBeenCalledWith(
      'garmin_client_secret',
      'fake-garmin-client-secret',
    )
    expect(JSON.stringify(set.body)).not.toContain('fake-garmin-client-secret')

    vi.mocked(centralDb.setServerSetting).mockClear()
    await supertest(buildApp()).patch('/admin/settings').send({ garmin_client_secret: null })
    expect(centralDb.setServerSetting).toHaveBeenCalledWith('garmin_client_secret', '')
    expect(centralDb.setServerSetting).not.toHaveBeenCalledWith('garmin_client_id', expect.anything())
  })
})

describe('Withings credentials', () => {
  test('GET returns the Withings callback and notify URLs', async () => {
    const res = await supertest(buildApp()).get('/admin/settings')
    expect(res.body.withings_redirect_uri).toBe('https://api.example.test/api/auth/withingscb')
    expect(res.body.withings_notify_url).toBe('https://api.example.test/api/webhooks/withings')
    expect(res.body.withings_client_id_set).toBe(false)
  })

  test('GET tells that the client secret is set, never the secret', async () => {
    vi.mocked(centralDb.getServerSetting).mockImplementation(async (key) =>
      key === 'withings_client_secret' ? 'fake-withings-secret' : null,
    )
    try {
      const res = await supertest(buildApp()).get('/admin/settings')
      expect(res.body.withings_client_secret_set).toBe(true)
      expect(JSON.stringify(res.body)).not.toContain('fake-withings-secret')
    } finally {
      vi.mocked(centralDb.getServerSetting).mockReset().mockResolvedValue(null)
    }
  })

  test('PATCH stores the Withings credentials and clears them with null', async () => {
    vi.mocked(centralDb.setServerSetting).mockClear()
    const set = await supertest(buildApp())
      .patch('/admin/settings')
      .send({ withings_client_id: 'fake-withings-id', withings_client_secret: 'fake-withings-secret' })
    expect(set.status).toBe(200)
    expect(centralDb.setServerSetting).toHaveBeenCalledWith('withings_client_id', 'fake-withings-id')
    expect(centralDb.setServerSetting).toHaveBeenCalledWith('withings_client_secret', 'fake-withings-secret')

    vi.mocked(centralDb.setServerSetting).mockClear()
    await supertest(buildApp()).patch('/admin/settings').send({ withings_client_secret: null })
    expect(centralDb.setServerSetting).toHaveBeenCalledWith('withings_client_secret', '')
  })
})

describe('Oura webhook setting', () => {
  const setup = (possible: boolean) => {
    const manager = {
      canEnable: vi.fn(async () => possible),
      disable: vi.fn(async () => {}),
      enable: vi.fn(async () => {}),
    } as unknown as OuraWebhookManager
    const stored = vi.fn(async () => {})
    Object.assign(centralDb, { setOuraWebhookEnabled: stored })
    vi.mocked(centralDb.setServerSetting).mockClear()
    const patch = (body: object) => supertest(buildApp(pass, manager)).patch('/admin/settings').send(body)
    return { manager, patch, stored }
  }

  test('PATCH refuses to turn it on where Oura could not call it, storing nothing', async () => {
    const { manager, patch, stored } = setup(false)
    const res = await patch({ oura_client_id: 'id', oura_webhook_enabled: true })
    expect(res.status).toBe(400)
    expect(res.body.error).toContain('https')
    expect(stored).not.toHaveBeenCalled()
    expect(centralDb.setServerSetting).not.toHaveBeenCalled()
    expect(manager.enable).not.toHaveBeenCalled()
  })

  test('PATCH turns it on, also with credentials that come in the same request', async () => {
    const { manager, patch, stored } = setup(true)
    const credentials = { oura_client_id: 'id', oura_client_secret: 'secret' }
    expect((await patch({ ...credentials, oura_webhook_enabled: true })).status).toBe(200)
    expect(manager.canEnable).toHaveBeenCalledWith(credentials)
    expect(stored).toHaveBeenCalledWith(true)
    expect(manager.enable).toHaveBeenCalledTimes(1)
  })

  test('PATCH turns it off wherever the server is', async () => {
    const { manager, patch, stored } = setup(false)
    expect((await patch({ oura_webhook_enabled: false })).status).toBe(200)
    expect(stored).toHaveBeenCalledWith(false)
    expect(manager.disable).toHaveBeenCalledTimes(1)
  })
})

describe('official feed setting', () => {
  test('GET returns it off when nothing is set', async () => {
    const res = await supertest(buildApp()).get('/admin/settings')
    expect(res.body.official_feed).toEqual({ remote_authors: [], tags: [], users: [] })
    expect(res.body).not.toHaveProperty('blog_username')
  })

  test('GET reads a legacy blog user as a one-user feed', async () => {
    vi.mocked(centralDb.getServerSetting).mockImplementation(async (key) =>
      key === 'blog_username' ? 'fiddur' : null,
    )
    try {
      const res = await supertest(buildApp()).get('/admin/settings')
      expect(res.body.official_feed).toEqual({ remote_authors: [], tags: [], users: ['fiddur'] })
    } finally {
      vi.mocked(centralDb.getServerSetting).mockReset().mockResolvedValue(null)
    }
  })

  test('PATCH stores existing users and normalised tags, and retires blog_username', async () => {
    vi.mocked(centralDb.setServerSetting).mockClear()
    const res = await supertest(buildApp())
      .patch('/admin/settings')
      .send({ official_feed: { tags: ['#Aurboda', 'qs', 'aurboda'], users: ['fiddur', 'alice', 'fiddur'] } })
    expect(res.status).toBe(200)
    expect(centralDb.setServerSetting).toHaveBeenCalledWith('official_feed', {
      remote_authors: [],
      tags: ['aurboda', 'qs'],
      users: ['fiddur', 'alice'],
    })
    expect(centralDb.setServerSetting).toHaveBeenCalledWith('blog_username', '')
  })

  test('PATCH stores remote authors as user@host, moving one on this server to users, and applies the tags', async () => {
    vi.mocked(centralDb.setServerSetting).mockClear()
    publicTagActions.apply.mockClear()
    const stored = {
      remote_authors: ['bob@peer.example'],
      tags: ['aurbodablog'],
      users: ['fiddur'],
    }
    vi.mocked(centralDb.getServerSetting).mockImplementation(async (key) =>
      key === 'official_feed' ? stored : key === 'public_tag_pages' ? ['running'] : null,
    )
    try {
      const res = await supertest(buildApp())
        .patch('/admin/settings')
        .send({
          official_feed: {
            remote_authors: ['@bob@Peer.Example', 'bob@peer.example', '@fiddur@web.example.test'],
            tags: ['aurbodablog'],
            users: [],
          },
        })
      expect(res.status).toBe(200)
      expect(centralDb.setServerSetting).toHaveBeenCalledWith('official_feed', stored)
      expect(publicTagActions.apply).toHaveBeenCalledWith(['running', 'aurbodablog'])
    } finally {
      vi.mocked(centralDb.getServerSetting).mockReset().mockResolvedValue(null)
    }
  })

  test('PATCH rejects remote authors without a tag, and an invalid handle, storing nothing', async () => {
    vi.mocked(centralDb.setServerSetting).mockClear()
    const noTag = await supertest(buildApp())
      .patch('/admin/settings')
      .send({ official_feed: { remote_authors: ['bob@peer.example'], tags: [], users: [] } })
    expect(noTag.status).toBe(400)
    expect(noTag.body.error).toContain('at least one tag')
    const badHandle = await supertest(buildApp())
      .patch('/admin/settings')
      .send({ official_feed: { remote_authors: ['https://peer.example/@bob'], tags: ['qs'], users: [] } })
    expect(badHandle.status).toBe(400)
    expect(centralDb.setServerSetting).not.toHaveBeenCalled()
  })

  test('PATCH rejects unknown users with 400, naming each, and stores nothing', async () => {
    vi.mocked(centralDb.setServerSetting).mockClear()
    const res = await supertest(buildApp())
      .patch('/admin/settings')
      .send({ official_feed: { tags: [], users: ['fiddur', 'ghost', 'nobody'] } })
    expect(res.status).toBe(400)
    expect(res.body.error).toContain('"ghost"')
    expect(res.body.error).toContain('"nobody"')
    expect(centralDb.setServerSetting).not.toHaveBeenCalled()
  })

  test('PATCH rejects an invalid tag or more than 20 users', async () => {
    const badTag = await supertest(buildApp())
      .patch('/admin/settings')
      .send({ official_feed: { tags: ['not a tag'], users: ['fiddur'] } })
    expect(badTag.status).toBe(400)
    const tooMany = await supertest(buildApp())
      .patch('/admin/settings')
      .send({ official_feed: { tags: [], users: Array.from({ length: 21 }, () => 'fiddur') } })
    expect(tooMany.status).toBe(400)
  })

  test('PATCH with the deprecated blog_username sets a one-user feed, null turns it off', async () => {
    vi.mocked(centralDb.setServerSetting).mockClear()
    const res = await supertest(buildApp()).patch('/admin/settings').send({ blog_username: 'fiddur' })
    expect(res.status).toBe(200)
    expect(centralDb.setServerSetting).toHaveBeenCalledWith('official_feed', {
      remote_authors: [],
      tags: [],
      users: ['fiddur'],
    })
    vi.mocked(centralDb.setServerSetting).mockClear()
    await supertest(buildApp()).patch('/admin/settings').send({ blog_username: null })
    expect(centralDb.setServerSetting).toHaveBeenCalledWith('official_feed', {
      remote_authors: [],
      tags: [],
      users: [],
    })
  })

  test('PATCH with the deprecated blog_username rejects an unknown user', async () => {
    vi.mocked(centralDb.setServerSetting).mockClear()
    const res = await supertest(buildApp()).patch('/admin/settings').send({ blog_username: 'ghost' })
    expect(res.status).toBe(400)
    expect(res.body.error).toContain('ghost')
    expect(centralDb.setServerSetting).not.toHaveBeenCalled()
  })
})

describe('tag actor host setting', () => {
  test('GET defaults to tags.pub', async () => {
    const res = await supertest(buildApp()).get('/admin/settings')
    expect(res.body.tag_actor_host).toBe('tags.pub')
  })

  test('PATCH stores a trimmed lowercase hostname; empty resets to the default', async () => {
    vi.mocked(centralDb.setServerSetting).mockClear()
    const res = await supertest(buildApp())
      .patch('/admin/settings')
      .send({ tag_actor_host: ' Tags.Example ' })
    expect(res.status).toBe(200)
    expect(centralDb.setServerSetting).toHaveBeenCalledWith('tag_actor_host', 'tags.example')
    vi.mocked(centralDb.setServerSetting).mockClear()
    await supertest(buildApp()).patch('/admin/settings').send({ tag_actor_host: '' })
    expect(centralDb.setServerSetting).toHaveBeenCalledWith('tag_actor_host', '')
  })

  test.each([
    'https://tags.pub',
    'tags.pub/user',
    'tags.pub:443',
    'a b',
    'running@tags.pub',
    'tags.pub?x',
    'a#b',
    'tags.pub.',
  ])('PATCH rejects %j', async (tag_actor_host) => {
    vi.mocked(centralDb.setServerSetting).mockClear()
    const res = await supertest(buildApp()).patch('/admin/settings').send({ tag_actor_host })
    expect(res.status).toBe(400)
    expect(centralDb.setServerSetting).not.toHaveBeenCalled()
  })
})

describe('support contact settings', () => {
  test('GET reports both empty when unset', async () => {
    const res = await supertest(buildApp()).get('/admin/settings')
    expect(res.body).toMatchObject({ contact_fediverse: '', contact_reddit: '' })
  })

  test('GET reads the stored contacts', async () => {
    vi.mocked(centralDb.getServerSetting).mockImplementation(async (key) =>
      key === 'contact_fediverse' ? 'fiddur@aurboda.net' : key === 'contact_reddit' ? 'fiddur' : null,
    )
    try {
      const res = await supertest(buildApp()).get('/admin/settings')
      expect(res.body).toMatchObject({ contact_fediverse: 'fiddur@aurboda.net', contact_reddit: 'fiddur' })
    } finally {
      vi.mocked(centralDb.getServerSetting).mockReset().mockResolvedValue(null)
    }
  })

  test('PATCH stores the normalised handle and username', async () => {
    vi.mocked(centralDb.setServerSetting).mockClear()
    const res = await supertest(buildApp()).patch('/admin/settings').send({
      contact_fediverse: '@fiddur@Aurboda.net',
      contact_reddit: 'https://www.reddit.com/user/fiddur/',
    })
    expect(res.status).toBe(200)
    expect(vi.mocked(centralDb.setServerSetting).mock.calls).toEqual([
      ['contact_fediverse', 'fiddur@aurboda.net'],
      ['contact_reddit', 'fiddur'],
    ])
  })

  test('PATCH with empty strings clears them', async () => {
    vi.mocked(centralDb.setServerSetting).mockClear()
    const res = await supertest(buildApp())
      .patch('/admin/settings')
      .send({ contact_fediverse: '', contact_reddit: '' })
    expect(res.status).toBe(200)
    expect(vi.mocked(centralDb.setServerSetting).mock.calls).toEqual([
      ['contact_fediverse', ''],
      ['contact_reddit', ''],
    ])
  })

  test.each([
    [{ contact_fediverse: 'fiddur' }],
    [{ contact_fediverse: '@fiddur' }],
    [{ contact_fediverse: 'https://aurboda.net/@fiddur' }],
    [{ contact_reddit: 'ab' }],
    [{ contact_reddit: 'u/has space' }],
    [{ contact_reddit: 'https://example.com/user/fiddur' }],
  ])('PATCH rejects %j', async (body) => {
    vi.mocked(centralDb.setServerSetting).mockClear()
    const res = await supertest(buildApp()).patch('/admin/settings').send(body)
    expect(res.status).toBe(400)
    expect(centralDb.setServerSetting).not.toHaveBeenCalled()
  })
})

describe('Garmin Personal API key switch', () => {
  test('GET reports it on when unset', async () => {
    const res = await supertest(buildApp()).get('/admin/settings')
    expect(res.body.garmin_personal_key_enabled).toBe(true)
  })

  test('GET reports it off once stored off', async () => {
    vi.mocked(centralDb.getServerSetting).mockImplementation(async (key) =>
      key === 'garmin_personal_key_enabled' ? false : null,
    )
    try {
      const res = await supertest(buildApp()).get('/admin/settings')
      expect(res.body.garmin_personal_key_enabled).toBe(false)
    } finally {
      vi.mocked(centralDb.getServerSetting).mockReset().mockResolvedValue(null)
    }
  })

  test('PATCH stores it', async () => {
    vi.mocked(centralDb.setServerSetting).mockClear()
    const res = await supertest(buildApp())
      .patch('/admin/settings')
      .send({ garmin_personal_key_enabled: false })
    expect(res.status).toBe(200)
    expect(vi.mocked(centralDb.setServerSetting).mock.calls).toEqual([['garmin_personal_key_enabled', false]])
  })
})

describe('admin billing settings', () => {
  test('GET reports billing off with the default trial and grace days', async () => {
    const res = await supertest(buildApp()).get('/admin/settings')
    expect(res.body).toMatchObject({
      billing_enabled: false,
      grace_days: 14,
      payment_url: '',
      price_text: '',
      trial_days: 90,
    })
  })

  test('PATCH stores the billing fields and tells the plans service what billing was before', async () => {
    vi.mocked(centralDb.setServerSetting).mockClear()
    const res = await supertest(buildApp()).patch('/admin/settings').send({
      billing_enabled: true,
      grace_days: 7,
      payment_url: 'https://patreon.example/aurboda',
      price_text: '3 € / month',
      trial_days: 30,
    })

    expect(res.status).toBe(200)
    expect(vi.mocked(centralDb.setServerSetting).mock.calls).toEqual([
      ['trial_days', 30],
      ['grace_days', 7],
      ['price_text', '3 € / month'],
      ['payment_url', 'https://patreon.example/aurboda'],
      ['billing_enabled', true],
    ])
    expect(accountPlans.billingSettingsChanged).toHaveBeenCalledWith(false)
  })

  test('PATCH without billing fields leaves billing alone', async () => {
    vi.mocked(accountPlans.billingSettingsChanged).mockClear()
    await supertest(buildApp()).patch('/admin/settings').send({ gravl_client_id: 'abc' })
    expect(accountPlans.billingSettingsChanged).not.toHaveBeenCalled()
  })

  test.each([
    [{ trial_days: -1 }],
    [{ trial_days: 3651 }],
    [{ grace_days: 366 }],
    [{ payment_url: 'http://patreon.example/aurboda' }],
    [{ payment_url: 'not a url' }],
    [{ price_text: 'x'.repeat(201) }],
  ])('PATCH rejects %j', async (body) => {
    const res = await supertest(buildApp()).patch('/admin/settings').send(body)
    expect(res.status).toBe(400)
  })

  test('PATCH accepts an empty payment link to clear it', async () => {
    const res = await supertest(buildApp()).patch('/admin/settings').send({ payment_url: '' })
    expect(res.status).toBe(200)
  })
})

describe('PATCH /admin/users/:username/plan', () => {
  test("updates the user's plan and returns it", async () => {
    const res = await supertest(buildApp())
      .patch('/admin/users/alice/plan')
      .send({ paid_until: '2027-06-01T00:00:00.000Z', plan_note: 'Patreon' })

    expect(res.status).toBe(200)
    expect(res.body).toEqual({
      status: { ...noPlan, paid_until: '2027-06-01T00:00:00.000Z', plan: 'paid', plan_note: 'Patreon' },
      success: true,
    })
    expect(accountPlans.setUserPlan).toHaveBeenLastCalledWith('alice', {
      paid_until: '2027-06-01T00:00:00.000Z',
      plan_note: 'Patreon',
    })
  })

  test('404 for an unknown user', async () => {
    const res = await supertest(buildApp()).patch('/admin/users/mallory/plan').send({ plan: 'exempt' })
    expect(res.status).toBe(404)
    expect(res.body).toEqual({ error: 'User not found', success: false })
  })

  test.each([[{ plan: 'gold' }], [{ paid_until: 'tomorrow' }], [{ plan_note: 'x'.repeat(1001) }]])(
    '400 for %j',
    async (body) => {
      const res = await supertest(buildApp()).patch('/admin/users/alice/plan').send(body)
      expect(res.status).toBe(400)
    },
  )

  test('non-admins are refused', async () => {
    vi.mocked(accountPlans.setUserPlan).mockClear()
    const res = await supertest(buildApp(forbid)).patch('/admin/users/alice/plan').send({ plan: 'exempt' })
    expect(res.status).toBe(403)
    expect(accountPlans.setUserPlan).not.toHaveBeenCalled()
  })
})

describe('admin users', () => {
  test('GET /users lists every user', async () => {
    const res = await supertest(buildApp()).get('/admin/users')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ success: true, users: [overview] })
  })

  test('GET /users/:username returns the usage, 90 days by default', async () => {
    const res = await supertest(buildApp()).get('/admin/users/alice')
    expect(res.status).toBe(200)
    expect(res.body.success).toBe(true)
    expect(res.body.user).toMatchObject({ largest_tables: [{ bytes: 512, table: 'time_series' }] })
    expect(adminUsers.getUserUsage).toHaveBeenLastCalledWith('alice', 90)
  })

  test('GET /users/:username passes days through and rejects out-of-range values', async () => {
    await supertest(buildApp()).get('/admin/users/alice?days=14')
    expect(adminUsers.getUserUsage).toHaveBeenLastCalledWith('alice', 14)

    const res = await supertest(buildApp()).get('/admin/users/alice?days=401')
    expect(res.status).toBe(400)
  })

  test('GET /users/:username answers 404 for an unknown user', async () => {
    const res = await supertest(buildApp()).get('/admin/users/mallory')
    expect(res.status).toBe(404)
    expect(res.body).toEqual({ error: 'User not found', success: false })
  })

  test('non-admins are refused', async () => {
    vi.mocked(adminUsers.listUsersOverview).mockClear()
    vi.mocked(adminUsers.getUserUsage).mockClear()
    const app = buildApp(forbid)
    expect((await supertest(app).get('/admin/users')).status).toBe(403)
    expect((await supertest(app).get('/admin/users/alice')).status).toBe(403)
    expect(adminUsers.listUsersOverview).not.toHaveBeenCalled()
    expect(adminUsers.getUserUsage).not.toHaveBeenCalled()
  })
})

describe('DELETE /admin/users/:username', () => {
  test('deletes the user, with the admin as actor', async () => {
    const res = await supertest(buildApp()).delete('/admin/users/alice').send({ confirm_username: 'alice' })
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ success: true })
    expect(deleteAccount).toHaveBeenCalledWith('alice', { actor: 'root', confirmUsername: 'alice' })
  })

  test('400 on a confirmation mismatch, 404 for an unknown user, 409 for the last admin', async () => {
    const app = buildApp()
    expect((await supertest(app).delete('/admin/users/alice').send({ confirm_username: 'bob' })).status).toBe(
      400,
    )
    expect(
      (await supertest(app).delete('/admin/users/mallory').send({ confirm_username: 'mallory' })).status,
    ).toBe(404)
    expect((await supertest(app).delete('/admin/users/root').send({ confirm_username: 'root' })).status).toBe(
      409,
    )
  })

  test('non-admins are refused', async () => {
    deleteAccount.mockClear()
    const res = await supertest(buildApp(forbid))
      .delete('/admin/users/alice')
      .send({ confirm_username: 'alice' })
    expect(res.status).toBe(403)
    expect(deleteAccount).not.toHaveBeenCalled()
  })
})

describe('admin relays', () => {
  test('GET /relays lists them', async () => {
    const res = await supertest(buildApp()).get('/admin/relays')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ relays: [], success: true })
  })

  test('POST /relays adds one, mastodon by default, and serialises it', async () => {
    const res = await supertest(buildApp()).post('/admin/relays').send({ url: relayRecord.url })
    expect(res.status).toBe(201)
    expect(relayActions.add).toHaveBeenLastCalledWith({ style: 'mastodon', url: relayRecord.url })
    expect(res.body.relay).toMatchObject({ created_at: '2026-11-10T00:00:00.000Z', state: 'pending' })
    expect(res.body.relay.follow_activity_id).toBeUndefined()
  })

  test('POST /relays passes the service status through and validates the body', async () => {
    const conflict = await supertest(buildApp())
      .post('/admin/relays')
      .send({ url: 'https://other.example/inbox' })
    expect(conflict.status).toBe(409)
    expect(conflict.body).toEqual({ error: 'That relay is already added.', success: false })

    const invalid = await supertest(buildApp())
      .post('/admin/relays')
      .send({ style: 'diaspora', url: relayRecord.url })
    expect(invalid.status).toBe(400)
  })

  test('DELETE /relays/:id removes it, 404 when unknown', async () => {
    expect((await supertest(buildApp()).delete(`/admin/relays/${relayRecord.id}`)).status).toBe(200)
    expect((await supertest(buildApp()).delete('/admin/relays/nope')).status).toBe(404)
  })

  test('non-admins are refused', async () => {
    vi.mocked(relayActions.add).mockClear()
    const app = buildApp(forbid)
    expect((await supertest(app).get('/admin/relays')).status).toBe(403)
    expect((await supertest(app).post('/admin/relays').send({ url: relayRecord.url })).status).toBe(403)
    expect((await supertest(app).delete(`/admin/relays/${relayRecord.id}`)).status).toBe(403)
    expect(relayActions.add).not.toHaveBeenCalled()
  })
})

describe('public tag page moderation', () => {
  test('DELETE /public-tag-posts/:id hides the post as the admin, 404 when unknown', async () => {
    const res = await supertest(buildApp()).delete(`/admin/public-tag-posts/${POST_ID}`)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ hidden: hiddenPost, success: true })
    expect(moderation.hide).toHaveBeenLastCalledWith(POST_ID, 'root')
    expect((await supertest(buildApp()).delete('/admin/public-tag-posts/nope')).status).toBe(404)
  })

  test('GET /public-tag-hidden and /public-tag-blocks list them', async () => {
    expect((await supertest(buildApp()).get('/admin/public-tag-hidden')).body).toEqual({
      hidden: [hiddenPost],
      success: true,
    })
    expect((await supertest(buildApp()).get('/admin/public-tag-blocks')).body).toEqual({
      blocks: [block],
      success: true,
    })
  })

  test('POST /public-tag-blocks adds one and says how many posts it removed', async () => {
    const res = await supertest(buildApp())
      .post('/admin/public-tag-blocks')
      .send({ kind: 'domain', value: 'spam.example' })
    expect(res.status).toBe(201)
    expect(res.body).toEqual({ block, removed_posts: 3, success: true })
    expect(moderation.addBlock).toHaveBeenLastCalledWith({ kind: 'domain', value: 'spam.example' }, 'root')
  })

  test('POST /public-tag-blocks passes a refusal through and validates the body', async () => {
    const own = await supertest(buildApp())
      .post('/admin/public-tag-blocks')
      .send({ kind: 'domain', value: 'web.example.test' })
    expect(own.status).toBe(400)
    expect(own.body).toEqual({ error: 'own host', success: false })
    const invalid = await supertest(buildApp())
      .post('/admin/public-tag-blocks')
      .send({ kind: 'server', value: 'x' })
    expect(invalid.status).toBe(400)
  })

  test('DELETE unhides and unblocks, 404 when unknown', async () => {
    expect((await supertest(buildApp()).delete(`/admin/public-tag-hidden/${hiddenPost.id}`)).status).toBe(200)
    expect((await supertest(buildApp()).delete(`/admin/public-tag-hidden/${POST_ID}`)).status).toBe(404)
    expect((await supertest(buildApp()).delete(`/admin/public-tag-blocks/${block.id}`)).status).toBe(200)
    expect((await supertest(buildApp()).delete(`/admin/public-tag-blocks/${POST_ID}`)).status).toBe(404)
  })

  test('non-admins are refused', async () => {
    vi.mocked(moderation.hide).mockClear()
    vi.mocked(moderation.addBlock).mockClear()
    const app = buildApp(forbid)
    expect((await supertest(app).delete(`/admin/public-tag-posts/${POST_ID}`)).status).toBe(403)
    expect((await supertest(app).get('/admin/public-tag-hidden')).status).toBe(403)
    expect((await supertest(app).delete(`/admin/public-tag-hidden/${hiddenPost.id}`)).status).toBe(403)
    expect((await supertest(app).get('/admin/public-tag-blocks')).status).toBe(403)
    expect(
      (await supertest(app).post('/admin/public-tag-blocks').send({ kind: 'domain', value: 'a.example' }))
        .status,
    ).toBe(403)
    expect((await supertest(app).delete(`/admin/public-tag-blocks/${block.id}`)).status).toBe(403)
    expect(moderation.hide).not.toHaveBeenCalled()
    expect(moderation.addBlock).not.toHaveBeenCalled()
  })
})

describe('re-sending post Updates', () => {
  test('POST /federation/resend-post-updates starts a re-send and answers how many posts', async () => {
    const res = await supertest(buildApp()).post('/admin/federation/resend-post-updates')
    expect(res.status).toBe(202)
    expect(res.body).toEqual({ posts: 7, success: true })
  })

  test('409 while a re-send is still running', async () => {
    postUpdates.start.mockResolvedValueOnce(null)
    const res = await supertest(buildApp()).post('/admin/federation/resend-post-updates')
    expect(res.status).toBe(409)
    expect(res.body.success).toBe(false)
  })

  test('non-admins are refused', async () => {
    postUpdates.start.mockClear()
    expect((await supertest(buildApp(forbid)).post('/admin/federation/resend-post-updates')).status).toBe(403)
    expect(postUpdates.start).not.toHaveBeenCalled()
  })
})

describe('federation delivery failures', () => {
  test('GET /federation/delivery-failures lists the failing servers', async () => {
    const res = await supertest(buildApp()).get('/admin/federation/delivery-failures')
    expect(res.status).toBe(200)
    expect(res.body).toEqual({
      failures: [
        {
          failures: 2,
          first_failed_at: '2026-11-14T10:00:00.000Z',
          inbox_host: 'down.example',
          last_error: 'Error: ECONNREFUSED',
          last_failed_at: '2026-11-14T11:00:00.000Z',
          last_inbox: 'https://down.example/inbox',
          last_status: null,
          last_succeeded_at: '2026-11-13T09:00:00.000Z',
        },
      ],
      success: true,
    })
  })

  test('non-admins are refused', async () => {
    expect((await supertest(buildApp(forbid)).get('/admin/federation/delivery-failures')).status).toBe(403)
  })
})

describe('public tag pages setting', () => {
  test('GET returns none and the default retention when nothing is set', async () => {
    const res = await supertest(buildApp()).get('/admin/settings')
    expect(res.body.public_tag_pages).toEqual([])
    expect(res.body.public_tag_retention_days).toBe(30)
    expect(res.body.public_tag_follows).toEqual([])
  })

  test('GET reports each configured tag’s follow state', async () => {
    vi.mocked(centralDb.getServerSetting).mockImplementation(async (key) =>
      key === 'public_tag_pages' ? ['aurboda', 'running', 'cycling'] : null,
    )
    vi.mocked(centralDb.listInstanceTagFollows).mockResolvedValueOnce([
      { accepted: true, tag: 'aurboda' },
      { accepted: false, tag: 'running' },
    ] as Awaited<ReturnType<CentralDb['listInstanceTagFollows']>>)
    try {
      const res = await supertest(buildApp()).get('/admin/settings')
      expect(res.body.public_tag_follows).toEqual([
        { state: 'accepted', tag: 'aurboda' },
        { state: 'pending', tag: 'running' },
        { state: 'unresolved', tag: 'cycling' },
      ])
    } finally {
      vi.mocked(centralDb.getServerSetting).mockReset().mockResolvedValue(null)
    }
  })

  test('PATCH stores normalised tags, then applies the stored tags', async () => {
    vi.mocked(centralDb.setServerSetting).mockClear()
    publicTagActions.apply.mockClear()
    vi.mocked(centralDb.getServerSetting).mockImplementation(async (key) =>
      key === 'public_tag_pages' ? ['aurboda', 'running'] : null,
    )
    try {
      const res = await supertest(buildApp())
        .patch('/admin/settings')
        .send({ public_tag_pages: ['#Aurboda', 'aurboda', 'Running'], public_tag_retention_days: 14 })
      expect(res.status).toBe(200)
      expect(centralDb.setServerSetting).toHaveBeenCalledWith('public_tag_pages', ['aurboda', 'running'])
      expect(centralDb.setServerSetting).toHaveBeenCalledWith('public_tag_retention_days', 14)
      expect(publicTagActions.apply).toHaveBeenCalledWith(['aurboda', 'running'])
    } finally {
      vi.mocked(centralDb.getServerSetting).mockReset().mockResolvedValue(null)
    }
  })

  test('PATCH of the tag actor host alone re-applies the stored tags; retention alone does not', async () => {
    publicTagActions.apply.mockClear()
    vi.mocked(centralDb.getServerSetting).mockImplementation(async (key) =>
      key === 'public_tag_pages' ? ['aurboda'] : null,
    )
    try {
      await supertest(buildApp()).patch('/admin/settings').send({ public_tag_retention_days: 10 })
      expect(publicTagActions.apply).not.toHaveBeenCalled()
      await supertest(buildApp()).patch('/admin/settings').send({ tag_actor_host: 'tags.other' })
      expect(publicTagActions.apply).toHaveBeenCalledWith(['aurboda'])
    } finally {
      vi.mocked(centralDb.getServerSetting).mockReset().mockResolvedValue(null)
    }
  })

  test('a failure to follow the tag actors does not fail the save', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    publicTagActions.apply.mockRejectedValueOnce(new Error('federation down'))
    const res = await supertest(buildApp())
      .patch('/admin/settings')
      .send({ public_tag_pages: ['aurboda'] })
    expect(res.status).toBe(200)
    error.mockRestore()
  })

  test('PATCH rejects an invalid tag, more than 20 tags and an out-of-range retention', async () => {
    const app = buildApp()
    expect(
      (
        await supertest(app)
          .patch('/admin/settings')
          .send({ public_tag_pages: ['not a tag'] })
      ).status,
    ).toBe(400)
    const many = Array.from({ length: 21 }, (_, i) => `t${i}`)
    expect((await supertest(app).patch('/admin/settings').send({ public_tag_pages: many })).status).toBe(400)
    expect(
      (await supertest(app).patch('/admin/settings').send({ public_tag_retention_days: 0 })).status,
    ).toBe(400)
    expect(
      (await supertest(app).patch('/admin/settings').send({ public_tag_retention_days: 366 })).status,
    ).toBe(400)
  })
})

describe('email (SMTP) settings and the test mail', () => {
  const SECRET = 'smtp-secret-value'
  const settings: Record<string, unknown> = {
    smtp_from: 'Aurboda <no-reply@example.org>',
    smtp_host: 'smtp.example.org',
    smtp_password: SECRET,
    smtp_port: 465,
    smtp_security: 'tls',
    smtp_user: 'mailer',
  }

  const buildEmailApp = ({
    adminEmail = 'root@example.com' as string | null,
    sendResult = { ok: true } as Awaited<ReturnType<Mailer['send']>>,
    capacity = 10,
  } = {}) => {
    const db = {
      ...centralDb,
      getServerSetting: vi.fn(async (key: string) => settings[key] ?? null),
      getUserAccount: vi.fn(async () => ({ email: adminEmail })),
      setServerSetting: vi.fn().mockResolvedValue(undefined),
    } as unknown as CentralDb
    const send = vi.fn<Mailer['send']>(async () => sendResult)
    const app = express()
    app.use(express.json())
    app.use(
      '/admin',
      createAdminRouter(
        pass,
        pass,
        db,
        adminUsers,
        {} as InvitationAuth,
        'https://web.example.test',
        redirectUris,
        async () => true,
        null,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        {
          mailer: { send },
          testLimiter: createTokenBucketLimiter({ capacity, refill_per_second: 0 }, () => 0),
        },
      ),
    )
    return { app, db, send }
  }

  test('GET returns the SMTP settings but never the password, only whether one is set', async () => {
    const res = await supertest(buildEmailApp().app).get('/admin/settings')
    expect(res.body).toMatchObject({
      email_enabled: true,
      smtp_from: 'Aurboda <no-reply@example.org>',
      smtp_host: 'smtp.example.org',
      smtp_password_set: true,
      smtp_port: 465,
      smtp_security: 'tls',
      smtp_user: 'mailer',
    })
    expect(JSON.stringify(res.body)).not.toContain(SECRET)
    expect(res.body).not.toHaveProperty('smtp_password')
  })

  test('PATCH stores the SMTP fields, a null clearing one, and answers without the password', async () => {
    const { app, db } = buildEmailApp()
    const res = await supertest(app).patch('/admin/settings').send({
      smtp_from: 'no-reply@example.org',
      smtp_host: ' smtp.example.org ',
      smtp_password: SECRET,
      smtp_port: 587,
      smtp_security: 'starttls',
      smtp_user: null,
    })
    expect(res.status).toBe(200)
    expect(db.setServerSetting).toHaveBeenCalledWith('smtp_host', 'smtp.example.org')
    expect(db.setServerSetting).toHaveBeenCalledWith('smtp_port', 587)
    expect(db.setServerSetting).toHaveBeenCalledWith('smtp_security', 'starttls')
    expect(db.setServerSetting).toHaveBeenCalledWith('smtp_user', '')
    expect(db.setServerSetting).toHaveBeenCalledWith('smtp_password', SECRET)
    expect(db.setServerSetting).toHaveBeenCalledWith('smtp_from', 'no-reply@example.org')
    expect(JSON.stringify(res.body)).not.toContain(SECRET)
  })

  test('PATCH refuses a From that is not an address', async () => {
    const res = await supertest(buildEmailApp().app).patch('/admin/settings').send({ smtp_from: 'nobody' })
    expect(res.status).toBe(400)
  })

  test.each([
    '<<junk <no-reply@example.org>',
    'a <b> <no-reply@example.org>',
    'x>Name <no-reply@example.org>',
  ])('PATCH refuses %s, whose name part holds angle brackets', async (smtp_from) => {
    const res = await supertest(buildEmailApp().app).patch('/admin/settings').send({ smtp_from })
    expect(res.status).toBe(400)
  })

  test.each([
    'Doe, Jane <no-reply@example.org>',
    'Aurboda; Mail <no-reply@example.org>',
    'a@example.org, b@example.org',
    'a@example.org;b@example.org',
  ])('PATCH refuses %s, which is not a single sender', async (smtp_from) => {
    const res = await supertest(buildEmailApp().app).patch('/admin/settings').send({ smtp_from })
    expect(res.status).toBe(400)
  })

  test('PATCH accepts a named sender', async () => {
    const { app, db } = buildEmailApp()
    const res = await supertest(app)
      .patch('/admin/settings')
      .send({ smtp_from: 'Aurboda Mail <no-reply@example.org>' })
    expect(res.status).toBe(200)
    expect(db.setServerSetting).toHaveBeenCalledWith('smtp_from', 'Aurboda Mail <no-reply@example.org>')
  })

  test("the test mail goes to the given address, else the admin's own", async () => {
    const given = buildEmailApp()
    const res = await supertest(given.app).post('/admin/email/test').send({ to: 'other@example.com' })
    expect(res.body).toEqual({ success: true, to: 'other@example.com' })
    expect(given.send).toHaveBeenCalledWith('other@example.com', expect.any(Object), 'test')

    const own = buildEmailApp()
    expect((await supertest(own.app).post('/admin/email/test').send({})).body).toEqual({
      success: true,
      to: 'root@example.com',
    })
  })

  test('the test mail is a 400 with neither an address nor an account email', async () => {
    const { app, send } = buildEmailApp({ adminEmail: null })
    const res = await supertest(app).post('/admin/email/test').send({})
    expect(res.status).toBe(400)
    expect(send).not.toHaveBeenCalled()
  })

  test('a failed test mail answers 502 with the SMTP error, and not configured is a 400', async () => {
    const failed = await supertest(
      buildEmailApp({
        sendResult: { error: 'Invalid login: 535 Authentication failed', ok: false, reason: 'failed' },
      }).app,
    )
      .post('/admin/email/test')
      .send({})
    expect(failed.status).toBe(502)
    expect(failed.body).toMatchObject({ error: 'Invalid login: 535 Authentication failed', success: false })

    const off = await supertest(buildEmailApp({ sendResult: { ok: false, reason: 'not_configured' } }).app)
      .post('/admin/email/test')
      .send({})
    expect(off.status).toBe(400)
  })

  test('test mails are rate-limited per admin', async () => {
    const { app } = buildEmailApp({ capacity: 1 })
    expect((await supertest(app).post('/admin/email/test').send({})).status).toBe(200)
    expect((await supertest(app).post('/admin/email/test').send({})).status).toBe(429)
  })
})
