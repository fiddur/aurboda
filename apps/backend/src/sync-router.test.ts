import express from 'express'
import request from 'supertest'
import { beforeEach, describe, expect, test, vi } from 'vitest'

import { createSyncRouter, type SyncRouterDeps } from './sync-router.ts'

describe('sync router', () => {
  const mockDeps: SyncRouterDeps = {
    ackOutboundSync: vi.fn().mockResolvedValue(true),
    deleteHealthConnectRecords: vi.fn().mockResolvedValue(0),
    getActivityWatchSyncStates: vi.fn().mockResolvedValue([]),
    getCalendarSyncStates: vi.fn().mockResolvedValue([]),
    getGarminSyncStates: vi.fn().mockResolvedValue([]),
    getOutboundSyncHistory: vi.fn().mockResolvedValue([]),
    getLastFmApiKey: vi.fn().mockResolvedValue('test-lastfm-key'),
    getLastFmSyncStates: vi.fn().mockResolvedValue([]),
    getOuraSyncStates: vi.fn().mockResolvedValue([]),
    getPendingOutboundSync: vi.fn().mockResolvedValue({ entries: [], total_pending: 0 }),
    getRescueTimeSyncStates: vi.fn().mockResolvedValue([]),
    getSettings: vi.fn().mockResolvedValue({ rescue_time_key: 'test-key' }),
    processActivityWatchEvents: vi
      .fn()
      .mockResolvedValue({ device_name: '', records_stored: 0, status: 'success' }),
    processDailyAggregate: vi.fn().mockResolvedValue(undefined),
    processHealthConnectBatch: vi.fn().mockResolvedValue(undefined),
    processHealthConnectData: vi.fn().mockResolvedValue(undefined),
    reportSyncFailure: vi.fn().mockResolvedValue({ fail_count: 1, retrying: true }),
    requeueOutboundSync: vi.fn().mockResolvedValue(true),
    resetCalendarSyncState: vi.fn().mockResolvedValue(undefined),
    resetGarminSyncState: vi.fn().mockResolvedValue(undefined),
    resetLastFmSyncState: vi.fn().mockResolvedValue(undefined),
    resetOuraSyncState: vi.fn().mockResolvedValue(undefined),
    resetRescueTimeSyncState: vi.fn().mockResolvedValue(undefined),
    resetStravaSyncState: vi.fn().mockResolvedValue(undefined),
    storeMediaPlays: vi.fn().mockResolvedValue({ plays_received: 0, plays_stored: 0 }),
    getStravaSyncStates: vi.fn().mockResolvedValue([]),
    getWithingsSyncStatus: vi.fn().mockResolvedValue({ push: { status: 'unknown' }, states: [] }),
    resetWithingsSyncState: vi.fn().mockResolvedValue(undefined),
    syncWithings: vi.fn().mockResolvedValue(null),
    getSyncStatus: vi.fn().mockResolvedValue({ states: {} }),
    syncStrava: vi.fn().mockResolvedValue({ status: 'syncing' }),
    syncCalendars: vi.fn().mockResolvedValue([]),
    syncGarmin: vi.fn().mockResolvedValue([]),
    syncLastFm: vi.fn().mockResolvedValue({ scrobbles_processed: 0, status: 'success' }),
    syncOura: vi.fn().mockResolvedValue({ success: true }),
    syncRescueTime: vi.fn().mockResolvedValue({ success: true }),
    triggerCalorieComputation: vi.fn().mockResolvedValue(undefined),
    upsertUserSettings: vi.fn().mockResolvedValue(undefined),
    onActivitySynced: vi.fn(),
  }

  const testAuthMiddleware: express.RequestHandler = (req, _res, next) => {
    req.user = 'testuser'
    next()
  }

  const createTestApp = () => {
    const app = express()
    app.use(express.json())
    app.use('/sync', createSyncRouter(mockDeps, testAuthMiddleware))
    return app
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  describe('route ordering - specific routes before generic', () => {
    test('POST /sync/daily-aggregates calls processDailyAggregate, not processHealthConnectBatch', async () => {
      const app = createTestApp()
      const response = await request(app)
        .post('/sync/daily-aggregates')
        .send({
          data: [{ data_origins: ['app1'], date: '2024-01-15', metric: 'steps', value: 1000 }],
        })

      expect(response.status).toBe(200)
      expect(mockDeps.processDailyAggregate).toHaveBeenCalledTimes(1)
      expect(mockDeps.processHealthConnectBatch).not.toHaveBeenCalled()
    })

    test('POST /sync/oura calls syncOura, not processHealthConnectBatch', async () => {
      const app = createTestApp()
      const response = await request(app).post('/sync/oura').send({ full_resync: true })

      expect(response.status).toBe(200)
      expect(mockDeps.syncOura).toHaveBeenCalledWith('testuser', {
        fullResync: true,
        startDate: undefined,
      })
      expect(mockDeps.processHealthConnectBatch).not.toHaveBeenCalled()
    })

    test('POST /sync/rescuetime calls syncRescueTime, not processHealthConnectBatch', async () => {
      const app = createTestApp()
      const response = await request(app).post('/sync/rescuetime').send({})

      expect(response.status).toBe(200)
      expect(mockDeps.syncRescueTime).toHaveBeenCalled()
      expect(mockDeps.processHealthConnectBatch).not.toHaveBeenCalled()
    })

    test('POST /sync/HeartRateRecord calls processHealthConnectBatch (generic route)', async () => {
      const app = createTestApp()
      const response = await request(app)
        .post('/sync/HeartRateRecord')
        .send({ data: [{ metadata: { id: '123' }, startTime: '2024-01-15T10:00:00Z' }] })

      expect(response.status).toBe(200)
      expect(mockDeps.processHealthConnectBatch).toHaveBeenCalledWith('testuser', 'HeartRateRecord', [
        expect.any(Object),
      ])
      // Specific handlers should NOT be called
      expect(mockDeps.processDailyAggregate).not.toHaveBeenCalled()
      expect(mockDeps.syncOura).not.toHaveBeenCalled()
      expect(mockDeps.syncRescueTime).not.toHaveBeenCalled()
    })

    test('POST /sync/WeightRecord calls processHealthConnectBatch (generic route)', async () => {
      const app = createTestApp()
      const response = await request(app)
        .post('/sync/WeightRecord')
        .send({ data: [{ metadata: { id: '456' }, time: '2024-01-15T08:00:00Z' }] })

      expect(response.status).toBe(200)
      expect(mockDeps.processHealthConnectBatch).toHaveBeenCalledWith('testuser', 'WeightRecord', [
        expect.any(Object),
      ])
    })
  })

  describe('implausible values (#1723)', () => {
    const rejection = {
      kind: 'hrv_rmssd' as const,
      limit: 300,
      origin: 'com.example.writer',
      time: new Date('2026-12-05T01:00:00Z'),
      value: 500,
    }

    const appWith = (deps: Partial<SyncRouterDeps>) => {
      const app = express()
      app.use(express.json())
      app.use('/sync', createSyncRouter({ ...mockDeps, ...deps }, testAuthMiddleware))
      return app
    }

    const send = (app: express.Express) =>
      request(app)
        .post('/sync/HeartRateVariabilityRmssdRecord')
        .send({
          data: [{ heartRateVariabilityMillis: 500, metadata: { id: 'h1' }, time: '2026-12-05T01:00:00Z' }],
        })

    test('reports the rejections with the record type and still answers success', async () => {
      const onImplausibleValues = vi.fn().mockResolvedValue(undefined)
      vi.mocked(mockDeps.processHealthConnectBatch).mockResolvedValueOnce({
        arrivals: [],
        rejected: [rejection],
      })

      const response = await send(appWith({ onImplausibleValues }))

      expect(response.status).toBe(200)
      expect(response.body).toEqual({ success: true })
      expect(onImplausibleValues).toHaveBeenCalledWith('testuser', 'HeartRateVariabilityRmssdRecord', [
        rejection,
      ])
    })

    test('reports nothing when nothing was rejected', async () => {
      const onImplausibleValues = vi.fn().mockResolvedValue(undefined)
      vi.mocked(mockDeps.processHealthConnectBatch).mockResolvedValueOnce({ arrivals: [], rejected: [] })

      const response = await send(appWith({ onImplausibleValues }))

      expect(response.status).toBe(200)
      expect(onImplausibleValues).not.toHaveBeenCalled()
    })

    test('answers success without the dependency', async () => {
      vi.mocked(mockDeps.processHealthConnectBatch).mockResolvedValueOnce({
        arrivals: [],
        rejected: [rejection],
      })

      const response = await send(appWith({ onImplausibleValues: undefined }))

      expect(response.status).toBe(200)
      expect(response.body).toEqual({ success: true })
    })
  })

  describe('daily-aggregates endpoint', () => {
    test('processes multiple aggregates', async () => {
      const app = createTestApp()
      const aggregates = [
        { data_origins: ['app1'], date: '2024-01-15', metric: 'steps', value: 1000 },
        { data_origins: ['app1', 'app2'], date: '2024-01-15', metric: 'distance', value: 500 },
      ]
      const response = await request(app).post('/sync/daily-aggregates').send({ data: aggregates })

      expect(response.status).toBe(200)
      expect(mockDeps.processDailyAggregate).toHaveBeenCalledTimes(2)
    })

    test('returns 400 for invalid data (missing required fields)', async () => {
      const app = createTestApp()
      // Missing data_origins field
      const response = await request(app)
        .post('/sync/daily-aggregates')
        .send({ data: [{ date: '2024-01-15', metric: 'steps', value: 1000 }] })

      expect(response.status).toBe(400)
      expect(mockDeps.processDailyAggregate).not.toHaveBeenCalled()
    })

    const aggregate = { data_origins: ['app1'], date: '2024-01-15', metric: 'steps', value: 1000 }

    test.each([{}, { tz_follows_device: true }])(
      "stores the phone's zone while the zone follows the phone (%o)",
      async (settings) => {
        vi.mocked(mockDeps.processDailyAggregate).mockResolvedValueOnce('Europe/Stockholm')
        vi.mocked(mockDeps.getSettings).mockResolvedValueOnce(settings)

        const response = await request(createTestApp())
          .post('/sync/daily-aggregates')
          .send({ data: [aggregate] })

        expect(response.status).toBe(200)
        expect(mockDeps.upsertUserSettings).toHaveBeenCalledWith('testuser', {
          device_timezone: 'Europe/Stockholm',
        })
      },
    )

    test('leaves a zone chosen by hand alone (tz_follows_device false)', async () => {
      vi.mocked(mockDeps.processDailyAggregate).mockResolvedValueOnce('Europe/Stockholm')
      vi.mocked(mockDeps.getSettings).mockResolvedValueOnce({ tz_follows_device: false })

      const response = await request(createTestApp())
        .post('/sync/daily-aggregates')
        .send({ data: [aggregate] })

      expect(response.status).toBe(200)
      expect(mockDeps.processDailyAggregate).toHaveBeenCalledTimes(1)
      expect(mockDeps.upsertUserSettings).not.toHaveBeenCalled()
    })
  })

  describe('oura endpoints', () => {
    test('GET /sync/oura/status returns sync states', async () => {
      const mockStates = [
        {
          error_message: null,
          last_sync_time: '2024-01-15T10:00:00Z',
          provider: 'oura',
          retry_after: null,
          status: 'idle' as const,
        },
      ]
      vi.mocked(mockDeps.getOuraSyncStates).mockResolvedValueOnce(mockStates)

      const app = createTestApp()
      const response = await request(app).get('/sync/oura/status')

      expect(response.status).toBe(200)
      expect(response.body).toEqual({ states: mockStates, success: true })
    })

    test('DELETE /sync/oura/state resets the data_type given', async () => {
      const app = createTestApp()
      const response = await request(app).delete('/sync/oura/state').query({ data_type: 'sleep' })

      expect(response.status).toBe(200)
      expect(mockDeps.resetOuraSyncState).toHaveBeenCalledWith('testuser', 'sleep')
    })

    test('DELETE /sync/oura/state still reads the deprecated dataType', async () => {
      const app = createTestApp()
      const response = await request(app).delete('/sync/oura/state').query({ dataType: 'sleep' })

      expect(response.status).toBe(200)
      expect(mockDeps.resetOuraSyncState).toHaveBeenCalledWith('testuser', 'sleep')
    })

    test('DELETE /sync/oura/state prefers data_type over dataType, and resets all without either', async () => {
      const app = createTestApp()
      await request(app).delete('/sync/oura/state').query({ dataType: 'tags', data_type: 'sleep' })
      await request(app).delete('/sync/oura/state')

      expect(mockDeps.resetOuraSyncState).toHaveBeenNthCalledWith(1, 'testuser', 'sleep')
      expect(mockDeps.resetOuraSyncState).toHaveBeenNthCalledWith(2, 'testuser', undefined)
    })

    test('DELETE /sync/oura/state refuses an empty data_type', async () => {
      const app = createTestApp()
      const response = await request(app).delete('/sync/oura/state').query({ data_type: '' })

      expect(response.status).toBe(400)
      expect(response.body.success).toBe(false)
      expect(mockDeps.resetOuraSyncState).not.toHaveBeenCalled()
    })
  })

  describe('rescuetime endpoints', () => {
    test('returns 400 when rescueTimeKey is not configured', async () => {
      vi.mocked(mockDeps.getSettings).mockResolvedValueOnce({})

      const app = createTestApp()
      const response = await request(app).post('/sync/rescuetime').send({})

      expect(response.status).toBe(400)
      expect(response.body.error).toContain('RescueTime API key not configured')
    })

    test('GET /sync/rescuetime/status returns sync states', async () => {
      const mockStates = [
        {
          error_message: null,
          last_sync_time: '2024-01-15T10:00:00Z',
          provider: 'rescuetime',
          retry_after: null,
          status: 'idle' as const,
        },
      ]
      vi.mocked(mockDeps.getRescueTimeSyncStates).mockResolvedValueOnce(mockStates)

      const app = createTestApp()
      const response = await request(app).get('/sync/rescuetime/status')

      expect(response.status).toBe(200)
      expect(response.body).toEqual({ states: mockStates, success: true })
    })
  })

  describe('home assistant endpoints', () => {
    const result = {
      locations_fetched: 3,
      locations_inserted: 2,
      locations_superseded: 0,
      status: 'success' as const,
    }

    test('returns 400 when the integration is not wired', async () => {
      const response = await request(createTestApp()).post('/sync/home-assistant').send({})
      expect(response.status).toBe(400)
      expect(response.body.error).toContain('Home Assistant integration is not available')
    })

    test('POST /sync/home-assistant passes the options through and returns the result', async () => {
      const syncHomeAssistant = vi.fn().mockResolvedValue(result)
      const app = express()
      app.use(express.json())
      app.use('/sync', createSyncRouter({ ...mockDeps, syncHomeAssistant }, testAuthMiddleware))

      const response = await request(app)
        .post('/sync/home-assistant')
        .send({ full_resync: true, start_date: '2026-11-01' })

      expect(response.status).toBe(200)
      expect(response.body).toEqual({ result, success: true })
      expect(syncHomeAssistant).toHaveBeenCalledWith('testuser', {
        fullResync: true,
        startDate: new Date('2026-11-01'),
      })
    })

    test('GET /sync/home-assistant/status and DELETE /sync/home-assistant/state', async () => {
      const states = [
        {
          error_message: null,
          last_sync_time: '2026-11-13T10:00:00Z',
          provider: 'home_assistant',
          retry_after: null,
          status: 'idle' as const,
        },
      ]
      const resetHomeAssistantSyncState = vi.fn().mockResolvedValue(undefined)
      const app = express()
      app.use(express.json())
      app.use(
        '/sync',
        createSyncRouter(
          {
            ...mockDeps,
            getHomeAssistantSyncStates: vi.fn().mockResolvedValue(states),
            resetHomeAssistantSyncState,
          },
          testAuthMiddleware,
        ),
      )

      const status = await request(app).get('/sync/home-assistant/status')
      expect(status.body).toEqual({ states, success: true })

      const reset = await request(app).delete('/sync/home-assistant/state')
      expect(reset.status).toBe(200)
      expect(resetHomeAssistantSyncState).toHaveBeenCalledWith('testuser')
      expect(mockDeps.processHealthConnectData).not.toHaveBeenCalled()
    })
  })

  describe('withings endpoints', () => {
    const appWith = (deps: Partial<SyncRouterDeps>) => {
      const app = express()
      app.use(express.json())
      app.use('/sync', createSyncRouter({ ...mockDeps, ...deps }, testAuthMiddleware))
      return app
    }

    test('POST /sync/withings passes the options through and returns the result', async () => {
      const result = { groups_processed: 2, points_written: 3, status: 'success' }
      const syncWithings = vi.fn().mockResolvedValue(result)
      const response = await request(appWith({ syncWithings }))
        .post('/sync/withings')
        .send({ full_resync: true, start_date: '2024-01-01' })
      expect(response.status).toBe(200)
      expect(response.body).toEqual({ result, success: true })
      expect(syncWithings).toHaveBeenCalledWith('testuser', {
        fullResync: true,
        startDate: new Date('2024-01-01'),
      })
    })

    test('POST /sync/withings answers 200 and success false when the sync failed', async () => {
      const result = { error: 'Withings said no', groups_processed: 0, points_written: 0, status: 'error' }
      const response = await request(appWith({ syncWithings: vi.fn().mockResolvedValue(result) }))
        .post('/sync/withings')
        .send({})
      expect(response.status).toBe(200)
      expect(response.body).toEqual({ result, success: false })
    })

    test('POST /sync/withings answers 400 when Withings is not connected', async () => {
      const response = await request(appWith({ syncWithings: vi.fn().mockResolvedValue(null) }))
        .post('/sync/withings')
        .send({})
      expect(response.status).toBe(400)
      expect(response.body).toEqual({ error: 'Withings is not connected', success: false })
    })

    test('GET /sync/withings/status carries the push state, DELETE resets the state', async () => {
      const push = { checked_at: null, error: null, status: 'unknown' }
      const states = [
        {
          error_message: null,
          last_sync_time: null,
          provider: 'withings',
          retry_after: null,
          status: 'idle',
        },
      ]
      const resetWithingsSyncState = vi.fn().mockResolvedValue(undefined)
      const app = appWith({
        getWithingsSyncStatus: vi.fn().mockResolvedValue({ push, states }),
        resetWithingsSyncState,
      })
      const status = await request(app).get('/sync/withings/status')
      expect(status.body).toEqual({ push, states, success: true })
      const reset = await request(app).delete('/sync/withings/state')
      expect(reset.body).toEqual({ success: true })
      expect(resetWithingsSyncState).toHaveBeenCalledWith('testuser')
    })
  })

  describe('weather endpoints', () => {
    const result = { cells: 2, cells_deferred: 0, hours_stored: 48, status: 'success' as const }

    test('returns 400 when the integration is not wired', async () => {
      const response = await request(createTestApp()).post('/sync/weather').send({})
      expect(response.status).toBe(400)
      expect(response.body.error).toContain('Weather integration is not available')
    })

    test('POST /sync/weather passes the options through and returns the result', async () => {
      const syncWeather = vi.fn().mockResolvedValue(result)
      const app = express()
      app.use(express.json())
      app.use('/sync', createSyncRouter({ ...mockDeps, syncWeather }, testAuthMiddleware))

      const response = await request(app).post('/sync/weather').send({ start_date: '2024-01-01' })

      expect(response.status).toBe(200)
      expect(response.body).toEqual({ result, success: true })
      expect(syncWeather).toHaveBeenCalledWith('testuser', {
        fullResync: undefined,
        startDate: new Date('2024-01-01'),
      })
    })

    test('POST /sync/weather answers success false when the run did not succeed', async () => {
      const failed = { ...result, error: 'Weather is not enabled', status: 'skipped' as const }
      const app = express()
      app.use(express.json())
      app.use(
        '/sync',
        createSyncRouter({ ...mockDeps, syncWeather: vi.fn().mockResolvedValue(failed) }, testAuthMiddleware),
      )

      const response = await request(app).post('/sync/weather').send({})

      expect(response.status).toBe(200)
      expect(response.body).toEqual({ result: failed, success: false })
    })

    test('GET /sync/weather/status and DELETE /sync/weather/state', async () => {
      const states = [
        {
          error_message: null,
          last_sync_time: '2026-11-13T10:00:00Z',
          provider: 'weather',
          retry_after: null,
          status: 'idle' as const,
        },
      ]
      const resetWeatherSyncState = vi.fn().mockResolvedValue(undefined)
      const app = express()
      app.use(express.json())
      app.use(
        '/sync',
        createSyncRouter(
          { ...mockDeps, getWeatherSyncStates: vi.fn().mockResolvedValue(states), resetWeatherSyncState },
          testAuthMiddleware,
        ),
      )

      const status = await request(app).get('/sync/weather/status')
      expect(status.body).toEqual({ states, success: true })

      const reset = await request(app).delete('/sync/weather/state')
      expect(reset.status).toBe(200)
      expect(resetWeatherSyncState).toHaveBeenCalledWith('testuser')
      expect(mockDeps.processHealthConnectData).not.toHaveBeenCalled()
    })
  })

  describe('dropbox endpoints', () => {
    const appWith = (deps: Partial<SyncRouterDeps>) => {
      const app = express()
      app.use(express.json())
      app.use('/sync', createSyncRouter({ ...mockDeps, ...deps }, testAuthMiddleware))
      return app
    }

    test('returns 400 when the integration is not wired', async () => {
      const response = await request(createTestApp()).post('/sync/dropbox').send({})
      expect(response.status).toBe(400)
    })

    test.each(['syncing', 'already_syncing', 'not_connected'] as const)(
      'POST /sync/dropbox answers 202 with %s',
      async (status) => {
        const startDropboxSync = vi.fn().mockResolvedValue(status)
        const response = await request(appWith({ startDropboxSync })).post('/sync/dropbox').send({})
        expect(response.status).toBe(202)
        expect(response.body).toEqual({ status, success: true })
        expect(startDropboxSync).toHaveBeenCalledWith('testuser')
      },
    )

    test('GET /sync/dropbox/status and DELETE /sync/dropbox/state', async () => {
      const states = [
        {
          error_message: 'Folder /Apps/WahooFitness not found in Dropbox',
          last_sync_time: null,
          provider: 'dropbox',
          retry_after: null,
          status: 'error' as const,
        },
      ]
      const resetDropboxSyncState = vi.fn().mockResolvedValue(undefined)
      const app = appWith({ getDropboxSyncStates: vi.fn().mockResolvedValue(states), resetDropboxSyncState })

      const status = await request(app).get('/sync/dropbox/status')
      expect(status.body).toEqual({ states, success: true })

      const reset = await request(app).delete('/sync/dropbox/state')
      expect(reset.status).toBe(200)
      expect(resetDropboxSyncState).toHaveBeenCalledWith('testuser')
      expect(mockDeps.processHealthConnectData).not.toHaveBeenCalled()
    })
  })

  describe('nextcloud endpoints', () => {
    const appWith = (deps: Partial<SyncRouterDeps>) => {
      const app = express()
      app.use(express.json())
      app.use('/sync', createSyncRouter({ ...mockDeps, ...deps }, testAuthMiddleware))
      return app
    }

    test('returns 400 when the integration is not wired', async () => {
      const response = await request(createTestApp()).post('/sync/nextcloud').send({})
      expect(response.status).toBe(400)
    })

    test('starts a sync, and answers and resets the sync state', async () => {
      const states = [
        {
          error_message: null,
          last_sync_time: '2026-06-01T06:00:00.000Z',
          provider: 'nextcloud',
          retry_after: null,
          status: 'idle' as const,
        },
      ]
      const resetNextcloudSyncState = vi.fn().mockResolvedValue(undefined)
      const app = appWith({
        getNextcloudSyncStates: vi.fn().mockResolvedValue(states),
        resetNextcloudSyncState,
        startNextcloudSync: vi.fn().mockResolvedValue('syncing'),
      })

      const start = await request(app).post('/sync/nextcloud').send({})
      expect(start.status).toBe(202)
      expect(start.body).toEqual({ status: 'syncing', success: true })
      expect((await request(app).get('/sync/nextcloud/status')).body).toEqual({ states, success: true })
      expect((await request(app).delete('/sync/nextcloud/state')).status).toBe(200)
      expect(resetNextcloudSyncState).toHaveBeenCalledWith('testuser')
    })
  })

  describe('wahoo endpoints', () => {
    const appWith = (deps: Partial<SyncRouterDeps>) => {
      const app = express()
      app.use(express.json())
      app.use('/sync', createSyncRouter({ ...mockDeps, ...deps }, testAuthMiddleware))
      return app
    }

    test('returns 400 when the integration is not wired', async () => {
      const response = await request(createTestApp()).post('/sync/wahoo').send({})
      expect(response.status).toBe(400)
    })

    test.each(['syncing', 'already_syncing', 'not_connected'] as const)(
      'POST /sync/wahoo answers 202 with %s',
      async (status) => {
        const startWahooSync = vi.fn().mockResolvedValue(status)
        const response = await request(appWith({ startWahooSync })).post('/sync/wahoo').send({})
        expect(response.status).toBe(202)
        expect(response.body).toEqual({ status, success: true })
        expect(startWahooSync).toHaveBeenCalledWith('testuser')
      },
    )

    test('GET /sync/wahoo/status and DELETE /sync/wahoo/state', async () => {
      const states = [
        {
          error_message: null,
          last_sync_time: '2026-06-01T12:00:00.000Z',
          provider: 'wahoo',
          retry_after: '2026-06-01T12:05:00.000Z',
          status: 'idle' as const,
        },
      ]
      const resetWahooSyncState = vi.fn().mockResolvedValue(undefined)
      const app = appWith({ getWahooSyncStates: vi.fn().mockResolvedValue(states), resetWahooSyncState })

      const status = await request(app).get('/sync/wahoo/status')
      expect(status.body).toEqual({ states, success: true })

      const withHistory = appWith({
        getWahooHistory: vi.fn().mockResolvedValue({ complete: false, next_page: 4 }),
        getWahooSyncStates: vi.fn().mockResolvedValue(states),
      })
      expect((await request(withHistory).get('/sync/wahoo/status')).body).toEqual({
        history_complete: false,
        history_next_page: 4,
        states,
        success: true,
      })

      const reset = await request(app).delete('/sync/wahoo/state')
      expect(reset.status).toBe(200)
      expect(resetWahooSyncState).toHaveBeenCalledWith('testuser')
    })
  })

  describe('deletions endpoint', () => {
    test('POST /sync/deletions calls deleteHealthConnectRecords', async () => {
      vi.mocked(mockDeps.deleteHealthConnectRecords).mockResolvedValueOnce(3)

      const app = createTestApp()
      const response = await request(app)
        .post('/sync/deletions')
        .send({ data: ['id1', 'id2', 'id3'] })

      expect(response.status).toBe(200)
      expect(response.body).toEqual({ message: 'Deleted 3 records', success: true })
      expect(mockDeps.deleteHealthConnectRecords).toHaveBeenCalledWith('testuser', ['id1', 'id2', 'id3'])
    })

    test('POST /sync/deletions does not call processHealthConnectData', async () => {
      const app = createTestApp()
      const response = await request(app)
        .post('/sync/deletions')
        .send({ data: ['id1'] })

      expect(response.status).toBe(200)
      expect(mockDeps.processHealthConnectBatch).not.toHaveBeenCalled()
    })

    test('POST /sync/deletions returns 400 for empty array', async () => {
      const app = createTestApp()
      const response = await request(app).post('/sync/deletions').send({ data: [] })

      expect(response.status).toBe(400)
      expect(mockDeps.deleteHealthConnectRecords).not.toHaveBeenCalled()
    })

    test('POST /sync/deletions returns 400 for missing data', async () => {
      const app = createTestApp()
      const response = await request(app).post('/sync/deletions').send({})

      expect(response.status).toBe(400)
      expect(mockDeps.deleteHealthConnectRecords).not.toHaveBeenCalled()
    })
  })

  describe('generic health connect endpoint', () => {
    test('wraps single object in array', async () => {
      const app = createTestApp()
      const singleRecord = { metadata: { id: '789' }, time: '2024-01-15T12:00:00Z' }
      const response = await request(app).post('/sync/SomeRecord').send({ data: singleRecord })

      expect(response.status).toBe(200)
      expect(mockDeps.processHealthConnectBatch).toHaveBeenCalledWith('testuser', 'SomeRecord', [
        singleRecord,
      ])
    })

    test('returns 400 for missing data field', async () => {
      const app = createTestApp()
      const response = await request(app).post('/sync/SomeRecord').send({})

      expect(response.status).toBe(400)
      expect(mockDeps.processHealthConnectBatch).not.toHaveBeenCalled()
    })
  })

  describe('HR ingestion calorie computation', () => {
    test('uses enqueueCalorieComputation when provided (off request path)', async () => {
      const enqueue = vi.fn().mockResolvedValue(undefined)
      const trigger = vi.fn().mockResolvedValue(undefined)
      const app = express()
      app.use(express.json())
      app.use(
        '/sync',
        createSyncRouter(
          { ...mockDeps, enqueueCalorieComputation: enqueue, triggerCalorieComputation: trigger },
          testAuthMiddleware,
        ),
      )

      const response = await request(app)
        .post('/sync/HeartRateRecord')
        .send({
          data: [
            {
              metadata: { id: 'hr-1' },
              samples: [
                { beatsPerMinute: 70, time: '2024-01-15T10:00:00Z' },
                { beatsPerMinute: 72, time: '2024-01-15T10:05:00Z' },
              ],
            },
          ],
        })

      expect(response.status).toBe(200)
      expect(enqueue).toHaveBeenCalledWith(
        'testuser',
        new Date('2024-01-15T10:00:00Z'),
        new Date('2024-01-15T10:05:00Z'),
      )
      expect(trigger).not.toHaveBeenCalled()
    })

    test('falls back to triggerCalorieComputation (fire-and-forget) when no queue configured', async () => {
      // Slow trigger to assert the request doesn't await it.
      let triggerResolve: () => void = () => {}
      const trigger = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            triggerResolve = resolve
          }),
      )
      const app = express()
      app.use(express.json())
      app.use(
        '/sync',
        createSyncRouter({ ...mockDeps, triggerCalorieComputation: trigger }, testAuthMiddleware),
      )

      const response = await request(app)
        .post('/sync/HeartRateRecord')
        .send({
          data: [{ metadata: { id: 'hr-2' }, startTime: '2024-01-15T10:00:00Z' }],
        })

      // Response returns even though trigger hasn't resolved
      expect(response.status).toBe(200)
      expect(trigger).toHaveBeenCalledTimes(1)
      triggerResolve()
    })

    test('does not enqueue or trigger for non-HR record types', async () => {
      const enqueue = vi.fn().mockResolvedValue(undefined)
      const trigger = vi.fn().mockResolvedValue(undefined)
      const app = express()
      app.use(express.json())
      app.use(
        '/sync',
        createSyncRouter(
          { ...mockDeps, enqueueCalorieComputation: enqueue, triggerCalorieComputation: trigger },
          testAuthMiddleware,
        ),
      )

      await request(app)
        .post('/sync/WeightRecord')
        .send({ data: [{ metadata: { id: 'w' }, time: '2024-01-15T08:00:00Z' }] })

      expect(enqueue).not.toHaveBeenCalled()
      expect(trigger).not.toHaveBeenCalled()
    })
  })

  describe('activitywatch endpoint', () => {
    test('returns a failed acknowledgement when the importer reports an error', async () => {
      const app = createTestApp()
      vi.mocked(mockDeps.processActivityWatchEvents).mockResolvedValueOnce({
        device_name: '',
        records_stored: 0,
        status: 'error',
      })
      const response = await request(app)
        .post('/sync/activitywatch')
        .send({
          events: [{ app: 'editor', duration: 120, timestamp: '2024-01-15T10:00:00Z' }],
        })
      expect(response.status).toBe(500)
      expect(response.body).toEqual({ error: 'ActivityWatch import failed', success: false })
      expect(mockDeps.onActivitySynced).not.toHaveBeenCalled()
    })

    test('notifies deductions over the submitted range only when the batch stores records', async () => {
      const app = createTestApp()
      const events = [
        { app: 'editor', duration: 120, timestamp: '2024-01-15T10:05:00Z' },
        { app: 'terminal', duration: 30, timestamp: '2024-01-15T10:00:00Z' },
      ]
      const result = { device_name: 'desktop', records_stored: 2, status: 'success' } as const
      vi.mocked(mockDeps.processActivityWatchEvents)
        .mockResolvedValueOnce(result)
        .mockResolvedValueOnce({ ...result, records_stored: 0 })

      const first = await request(app).post('/sync/activitywatch').send({ device_name: 'desktop', events })
      expect(first.body).toEqual({ result, success: true })
      const replay = await request(app).post('/sync/activitywatch').send({ device_name: 'desktop', events })
      expect(replay.status).toBe(200)
      expect(replay.body).toEqual({ result: { ...result, records_stored: 0 }, success: true })
      expect(mockDeps.onActivitySynced).toHaveBeenCalledTimes(1)
      expect(mockDeps.onActivitySynced).toHaveBeenCalledWith(
        'testuser',
        '*',
        new Date('2024-01-15T10:00:00Z'),
        new Date('2024-01-15T10:07:00Z'),
      )
    })

    test('notifies over the union of the submitted range and the spans the import changed', async () => {
      const app = createTestApp()
      const events = [{ app: 'editor', duration: 60, timestamp: '2024-01-15T10:05:00Z' }]
      const result = { device_name: 'desktop', records_stored: 1, status: 'success' } as const
      vi.mocked(mockDeps.processActivityWatchEvents).mockResolvedValueOnce({
        ...result,
        changed: { end: new Date('2024-01-15T10:20:00Z'), start: new Date('2024-01-15T10:00:00Z') },
      })

      const response = await request(app).post('/sync/activitywatch').send({ device_name: 'desktop', events })

      expect(response.body).toEqual({ result, success: true })
      expect(response.body.result).not.toHaveProperty('changed')
      expect(mockDeps.onActivitySynced).toHaveBeenCalledExactlyOnceWith(
        'testuser',
        '*',
        new Date('2024-01-15T10:00:00Z'),
        new Date('2024-01-15T10:20:00Z'),
      )
    })

    test('notifies over the changed spans when the batch stored no records', async () => {
      const app = createTestApp()
      const events = [{ app: 'editor', duration: 60, timestamp: '2024-01-15T10:05:00Z' }]
      const result = { device_name: 'desktop', records_stored: 0, status: 'success' } as const
      vi.mocked(mockDeps.processActivityWatchEvents).mockResolvedValueOnce({
        ...result,
        changed: { end: new Date('2024-01-15T10:03:00Z'), start: new Date('2024-01-15T10:01:00Z') },
      })

      const response = await request(app).post('/sync/activitywatch').send({ device_name: 'desktop', events })

      expect(response.body).toEqual({ result, success: true })
      expect(response.body.result).not.toHaveProperty('changed')
      expect(mockDeps.onActivitySynced).toHaveBeenCalledExactlyOnceWith(
        'testuser',
        '*',
        new Date('2024-01-15T10:01:00Z'),
        new Date('2024-01-15T10:03:00Z'),
      )
    })

    test('POST /sync/activitywatch passes events and device_name', async () => {
      const app = createTestApp()
      const events = [{ app: 'firefox', duration: 120, timestamp: '2024-01-15T10:00:00Z' }]
      const response = await request(app)
        .post('/sync/activitywatch')
        .send({ device_name: 'my-laptop', events })

      expect(response.status).toBe(200)
      expect(mockDeps.processActivityWatchEvents).toHaveBeenCalledWith(
        'testuser',
        events,
        'my-laptop',
        undefined,
      )
    })

    test('POST /sync/activitywatch passes is_mobile when provided', async () => {
      const app = createTestApp()
      const events = [{ app: 'com.example.app', duration: 60, timestamp: '2024-01-15T10:00:00Z' }]
      const response = await request(app)
        .post('/sync/activitywatch')
        .send({ device_name: 'pixel-8', events, is_mobile: true })

      expect(response.status).toBe(200)
      expect(mockDeps.processActivityWatchEvents).toHaveBeenCalledWith('testuser', events, 'pixel-8', true)
    })

    test('POST /sync/activitywatch defaults device_name to empty string', async () => {
      const app = createTestApp()
      const events = [{ app: 'vim', duration: 300, timestamp: '2024-01-15T10:00:00Z' }]
      const response = await request(app).post('/sync/activitywatch').send({ events })

      expect(response.status).toBe(200)
      expect(mockDeps.processActivityWatchEvents).toHaveBeenCalledWith('testuser', events, '', undefined)
    })
  })

  describe('media endpoint', () => {
    const play = (overrides: Record<string, unknown> = {}) => ({
      album: '',
      artist: '',
      device: 'laptop',
      ended_at: '2026-01-10T10:32:00Z',
      id: 'play-1',
      max_position_secs: 1790,
      played_secs: 1710,
      player: 'firefox',
      seek_count: 0,
      started_at: '2026-01-10T10:02:00Z',
      title: 'Yin Yoga for Healthy Hips with Meagan — True Naked Yoga',
      track_secs: 1800,
      url: 'https://www.truenakedyoga.com/videos/yin-hips',
      ...overrides,
    })

    test('stores plays with the device name and evaluates rules over their span', async () => {
      vi.mocked(mockDeps.storeMediaPlays).mockResolvedValueOnce({ plays_received: 2, plays_stored: 2 })
      const plays = [
        play(),
        play({
          ended_at: '2026-01-10T09:05:00Z',
          id: 'play-2',
          started_at: '2026-01-10T09:00:00Z',
          track_secs: null,
        }),
      ]
      const response = await request(createTestApp())
        .post('/sync/media')
        .send({ device_name: 'laptop', plays })

      expect(response.status).toBe(200)
      expect(response.body).toEqual({ result: { plays_received: 2, plays_stored: 2 }, success: true })
      expect(mockDeps.storeMediaPlays).toHaveBeenCalledWith('testuser', plays, 'laptop')
      expect(mockDeps.onActivitySynced).toHaveBeenCalledWith(
        'testuser',
        '*',
        new Date('2026-01-10T09:00:00Z'),
        new Date('2026-01-10T10:32:00Z'),
      )
      expect(mockDeps.processHealthConnectBatch).not.toHaveBeenCalled()
    })

    test('rejects a body without plays', async () => {
      const response = await request(createTestApp()).post('/sync/media').send({ device_name: 'laptop' })

      expect(response.status).toBe(400)
      expect(mockDeps.storeMediaPlays).not.toHaveBeenCalled()
    })

    test('rejects a play with a non-positive track length', async () => {
      const response = await request(createTestApp())
        .post('/sync/media')
        .send({ plays: [play({ track_secs: 0 })] })

      expect(response.status).toBe(400)
    })

    test('an empty batch stores nothing and triggers no evaluation', async () => {
      const response = await request(createTestApp()).post('/sync/media').send({ plays: [] })

      expect(response.status).toBe(200)
      expect(mockDeps.storeMediaPlays).toHaveBeenCalledWith('testuser', [], undefined)
      expect(mockDeps.onActivitySynced).not.toHaveBeenCalled()
    })

    test('returns 500 when storing fails', async () => {
      vi.mocked(mockDeps.storeMediaPlays).mockRejectedValueOnce(new Error('db down'))
      const response = await request(createTestApp())
        .post('/sync/media')
        .send({ plays: [play()] })

      expect(response.status).toBe(500)
      expect(response.body).toEqual({ error: 'db down', success: false })
    })
  })

  describe('garmin endpoints', () => {
    test('POST /sync/garmin starts async sync and returns 202', async () => {
      const app = createTestApp()
      const response = await request(app).post('/sync/garmin').send({})

      expect(response.status).toBe(202)
      expect(response.body).toMatchObject({ status: 'syncing', success: true })
      expect(mockDeps.syncGarmin).toHaveBeenCalledWith('testuser', {
        disabledTypes: undefined,
        fullResync: undefined,
        startDate: undefined,
      })
    })

    test('POST /sync/garmin passes full_resync and start_date', async () => {
      const app = createTestApp()
      const response = await request(app)
        .post('/sync/garmin')
        .send({ full_resync: true, start_date: '2024-01-01' })

      expect(response.status).toBe(202)
      expect(response.body).toMatchObject({ status: 'syncing', success: true })
      expect(mockDeps.syncGarmin).toHaveBeenCalledWith('testuser', {
        disabledTypes: undefined,
        fullResync: true,
        startDate: new Date('2024-01-01'),
      })
    })

    test('POST /sync/garmin returns already_syncing when sync is in progress', async () => {
      vi.mocked(mockDeps.getGarminSyncStates).mockResolvedValueOnce([
        {
          error_message: null,
          last_sync_time: null,
          provider: 'garmin',
          retry_after: null,
          status: 'syncing',
        },
      ])

      const app = createTestApp()
      const response = await request(app).post('/sync/garmin').send({})

      expect(response.status).toBe(202)
      expect(response.body).toMatchObject({ status: 'already_syncing', success: true })
      expect(mockDeps.syncGarmin).not.toHaveBeenCalled()
    })

    test('GET /sync/garmin/status returns sync states', async () => {
      const mockStates = [
        {
          error_message: null,
          last_sync_time: '2024-01-15T10:00:00Z',
          provider: 'garmin',
          retry_after: null,
          status: 'idle' as const,
        },
      ]
      vi.mocked(mockDeps.getGarminSyncStates).mockResolvedValueOnce(mockStates)

      const app = createTestApp()
      const response = await request(app).get('/sync/garmin/status')

      expect(response.status).toBe(200)
      expect(response.body).toEqual({ states: mockStates, success: true })
    })

    test('DELETE /sync/garmin/state resets sync state', async () => {
      const app = createTestApp()
      const response = await request(app).delete('/sync/garmin/state').query({ data_type: 'dailySummary' })

      expect(response.status).toBe(200)
      expect(mockDeps.resetGarminSyncState).toHaveBeenCalledWith('testuser', 'dailySummary')
    })

    describe('POST /sync/garmin/reprocess-pushes', () => {
      const appWith = (reprocessGarminPushes?: SyncRouterDeps['reprocessGarminPushes']) => {
        const app = express()
        app.use(express.json())
        app.use('/sync', createSyncRouter({ ...mockDeps, reprocessGarminPushes }, testAuthMiddleware))
        return app
      }

      test('queues the pushes since the given time and answers the count', async () => {
        const reprocess = vi.fn().mockResolvedValue(42)
        const response = await request(appWith(reprocess))
          .post('/sync/garmin/reprocess-pushes')
          .send({ since: '2026-11-10T00:00:00Z' })

        expect(response.status).toBe(200)
        expect(response.body).toEqual({ queued: 42, success: true })
        expect(reprocess).toHaveBeenCalledWith('testuser', new Date('2026-11-10T00:00:00Z'))
      })

      test('leaves the default start to the service', async () => {
        const reprocess = vi.fn().mockResolvedValue(0)
        await request(appWith(reprocess)).post('/sync/garmin/reprocess-pushes').send({})
        expect(reprocess).toHaveBeenCalledWith('testuser', undefined)
      })

      test('refuses a since that is not a time', async () => {
        const reprocess = vi.fn()
        const response = await request(appWith(reprocess))
          .post('/sync/garmin/reprocess-pushes')
          .send({ since: 'last week' })
        expect(response.status).toBe(400)
        expect(reprocess).not.toHaveBeenCalled()
      })

      test('is 503 when push processing is not wired', async () => {
        const response = await request(appWith()).post('/sync/garmin/reprocess-pushes').send({})
        expect(response.status).toBe(503)
      })
    })
  })

  describe('calendar endpoints', () => {
    test('POST /sync/calendars returns 400 when no calendars configured', async () => {
      vi.mocked(mockDeps.getSettings).mockResolvedValueOnce({})

      const app = createTestApp()
      const response = await request(app).post('/sync/calendars').send({})

      expect(response.status).toBe(400)
      expect(response.body.error).toContain('No calendars configured')
    })

    test('POST /sync/calendars calls syncCalendars', async () => {
      vi.mocked(mockDeps.getSettings).mockResolvedValueOnce({
        calendars: [{ name: 'Work', url: 'https://example.com/cal.ics' }],
      })
      const results = [
        { calendar: 'Work', events_processed: 12, events_removed: 3, status: 'success' as const },
      ]
      vi.mocked(mockDeps.syncCalendars).mockResolvedValueOnce(results)

      const app = createTestApp()
      const response = await request(app).post('/sync/calendars').send({ full_resync: true })

      expect(response.status).toBe(200)
      expect(response.body.results).toEqual(results)
      expect(mockDeps.syncCalendars).toHaveBeenCalledWith(
        'testuser',
        [{ name: 'Work', url: 'https://example.com/cal.ics' }],
        { fullResync: true },
      )
    })

    test('GET /sync/calendars/status returns sync states', async () => {
      vi.mocked(mockDeps.getCalendarSyncStates).mockResolvedValueOnce([])

      const app = createTestApp()
      const response = await request(app).get('/sync/calendars/status')

      expect(response.status).toBe(200)
      expect(response.body).toEqual({ states: [], success: true })
    })

    test('DELETE /sync/calendars/state resets sync state', async () => {
      const app = createTestApp()
      const response = await request(app).delete('/sync/calendars/state')

      expect(response.status).toBe(200)
      expect(mockDeps.resetCalendarSyncState).toHaveBeenCalledWith('testuser')
    })
  })

  describe('lastfm endpoints', () => {
    test('POST /sync/lastfm returns 400 when API key not configured', async () => {
      vi.mocked(mockDeps.getLastFmApiKey).mockResolvedValueOnce(null)

      const app = createTestApp()
      const response = await request(app).post('/sync/lastfm').send({})

      expect(response.status).toBe(400)
      expect(response.body.error).toContain('Last.fm API key not configured')
    })

    test('POST /sync/lastfm returns 400 when username not configured', async () => {
      vi.mocked(mockDeps.getSettings).mockResolvedValueOnce({})

      const app = createTestApp()
      const response = await request(app).post('/sync/lastfm').send({})

      expect(response.status).toBe(400)
      expect(response.body.error).toContain('Last.fm username not configured')
    })

    test('POST /sync/lastfm calls syncLastFm', async () => {
      vi.mocked(mockDeps.getSettings).mockResolvedValueOnce({ lastfm_username: 'testfm' })

      const app = createTestApp()
      const response = await request(app).post('/sync/lastfm').send({ full_resync: true })

      expect(response.status).toBe(200)
      expect(mockDeps.syncLastFm).toHaveBeenCalledWith('testuser', 'test-lastfm-key', 'testfm', {
        fullResync: true,
        startDate: undefined,
      })
    })

    test('GET /sync/lastfm/status returns sync states', async () => {
      vi.mocked(mockDeps.getLastFmSyncStates).mockResolvedValueOnce([])

      const app = createTestApp()
      const response = await request(app).get('/sync/lastfm/status')

      expect(response.status).toBe(200)
      expect(response.body).toEqual({ states: [], success: true })
    })

    test('DELETE /sync/lastfm/state resets sync state', async () => {
      const app = createTestApp()
      const response = await request(app).delete('/sync/lastfm/state')

      expect(response.status).toBe(200)
      expect(mockDeps.resetLastFmSyncState).toHaveBeenCalledWith('testuser')
    })
  })

  describe('sync status endpoint', () => {
    test('GET /sync/status answers every provider by default, times as ISO strings', async () => {
      vi.mocked(mockDeps.getSyncStatus).mockResolvedValueOnce({
        states: {
          lastfm: [],
          oura: [
            {
              data_type: 'sleep',
              last_sync_time: new Date('2026-11-30T10:00:00Z'),
              provider: 'oura',
              status: 'idle',
            },
          ],
        },
        strava_queue: { active_count: 1, queued_count: 4 },
      })

      const response = await request(createTestApp()).get('/sync/status')

      expect(response.status).toBe(200)
      expect(mockDeps.getSyncStatus).toHaveBeenCalledWith('testuser', undefined)
      expect(response.body).toEqual({
        states: {
          lastfm: [],
          oura: [
            {
              data_type: 'sleep',
              last_sync_time: '2026-11-30T10:00:00.000Z',
              provider: 'oura',
              status: 'idle',
            },
          ],
        },
        strava_queue: { active_count: 1, queued_count: 4 },
        success: true,
      })
    })

    test('GET /sync/status passes the provider on', async () => {
      const response = await request(createTestApp()).get('/sync/status?provider=home_assistant')

      expect(response.status).toBe(200)
      expect(mockDeps.getSyncStatus).toHaveBeenCalledWith('testuser', 'home_assistant')
      expect(response.body).toEqual({ states: {}, success: true })
    })

    test('GET /sync/status rejects an unknown provider', async () => {
      const response = await request(createTestApp()).get('/sync/status?provider=fitbit')

      expect(response.status).toBe(400)
      expect(mockDeps.getSyncStatus).not.toHaveBeenCalled()
    })

    /** An earlier test's audit write can still fail, and log, while this one runs. */
    const spyOnRouteFailures = () => {
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
      return {
        logged: () => spy.mock.calls.filter(([label]) => String(label).includes(' /sync/')),
        restore: () => spy.mockRestore(),
      }
    }

    test.each([
      ['GET', '/sync/oura/status', 'getOuraSyncStates'],
      ['GET', '/sync/withings/status', 'getWithingsSyncStatus'],
    ] as const)('%s %s keeps a database message in the log', async (method, path, dep) => {
      const log = spyOnRouteFailures()
      const dbError = Object.assign(new Error('relation "sync_state" does not exist'), {
        code: '42P01',
        severity: 'ERROR',
      })
      vi.mocked(mockDeps[dep]).mockRejectedValueOnce(dbError)

      const response = await request(createTestApp()).get(path)

      expect(response.status).toBe(500)
      expect(response.body).toEqual({ error: 'Internal server error', success: false })
      expect(log.logged()).toEqual([[`${method} ${path} failed:`, dbError]])
      log.restore()
    })

    test('a hidden Axios error is logged without the request it carries', async () => {
      const log = spyOnRouteFailures()
      vi.mocked(mockDeps.syncOura).mockRejectedValueOnce(
        Object.assign(new Error('getaddrinfo ENOTFOUND api.example'), {
          config: { headers: { Authorization: 'Bearer fake-token' } },
          isAxiosError: true,
        }),
      )

      const response = await request(createTestApp()).post('/sync/oura').send({})

      expect(response.body).toEqual({ error: 'Internal server error', success: false })
      const [label, logged] = log.logged()[0]
      expect(label).toBe('POST /sync/oura failed:')
      expect(logged).toMatch(/^Error: getaddrinfo ENOTFOUND api\.example\n/)
      log.restore()
    })

    test('a message written for the user is sent and not logged', async () => {
      const log = spyOnRouteFailures()
      vi.mocked(mockDeps.syncOura).mockRejectedValueOnce(new Error('Oura is not connected'))

      const response = await request(createTestApp()).post('/sync/oura').send({})

      expect(response.status).toBe(500)
      expect(response.body).toEqual({ error: 'Oura is not connected', success: false })
      expect(log.logged()).toEqual([])
      log.restore()
    })

    test('GET /sync/status answers 500 when reading the states fails', async () => {
      vi.mocked(mockDeps.getSyncStatus).mockRejectedValueOnce(new Error('db down'))

      const response = await request(createTestApp()).get('/sync/status')

      expect(response.status).toBe(500)
      expect(response.body).toEqual({ error: 'db down', success: false })
    })
  })

  describe('strava endpoints', () => {
    test('POST /sync/strava calls syncStrava and returns 202', async () => {
      const app = createTestApp()
      const response = await request(app).post('/sync/strava').send({ full_resync: true })

      expect(response.status).toBe(202)
      expect(mockDeps.syncStrava).toHaveBeenCalledWith('testuser', { fullResync: true })
    })

    test('GET /sync/strava/status returns states without queue when getStravaQueueStatus unset', async () => {
      vi.mocked(mockDeps.getStravaSyncStates).mockResolvedValueOnce([])

      const app = createTestApp()
      const response = await request(app).get('/sync/strava/status')

      expect(response.status).toBe(200)
      expect(response.body).toEqual({ states: [], success: true })
    })

    test('GET /sync/strava/status includes queue counts when getStravaQueueStatus provided', async () => {
      const depsWithQueue: SyncRouterDeps = {
        ...mockDeps,
        getStravaQueueStatus: vi.fn().mockResolvedValue({ active_count: 1, queued_count: 42 }),
      }
      const app = express()
      app.use(express.json())
      app.use('/sync', createSyncRouter(depsWithQueue, testAuthMiddleware))

      const response = await request(app).get('/sync/strava/status')

      expect(response.status).toBe(200)
      expect(response.body).toEqual({
        queue: { active_count: 1, queued_count: 42 },
        states: [],
        success: true,
      })
    })

    test('DELETE /sync/strava/state resets sync state with optional data_type', async () => {
      const app = createTestApp()
      const response = await request(app).delete('/sync/strava/state?data_type=activities')

      expect(response.status).toBe(200)
      expect(mockDeps.resetStravaSyncState).toHaveBeenCalledWith('testuser', 'activities')
    })

    test('DELETE /sync/strava/state still reads the deprecated dataType', async () => {
      const app = createTestApp()
      const response = await request(app).delete('/sync/strava/state?dataType=activities')

      expect(response.status).toBe(200)
      expect(mockDeps.resetStravaSyncState).toHaveBeenCalledWith('testuser', 'activities')
    })
  })

  describe('outbound sync endpoints', () => {
    test('GET /sync/outbound returns pending entries', async () => {
      const now = new Date('2024-01-15T10:00:00Z')
      vi.mocked(mockDeps.getPendingOutboundSync).mockResolvedValueOnce({
        entries: [
          {
            created_at: now,
            entity_id: 'ent-1',
            entity_type: 'time_series',
            fail_count: 0,
            hc_record_type: 'StepsRecord',
            id: '550e8400-e29b-41d4-a716-446655440000',
            operation: 'insert' as const,
            payload: { metric: 'steps', value: 1000 },
            status: 'pending',
          },
        ],
        total_pending: 1,
      })

      const app = createTestApp()
      const response = await request(app).get('/sync/outbound')

      expect(response.status).toBe(200)
      expect(response.body.success).toBe(true)
      expect(response.body.total_pending).toBe(1)
      expect(response.body.data).toHaveLength(1)
      expect(response.body.data[0].created_at).toBe('2024-01-15T10:00:00.000Z')
    })

    test('POST /sync/outbound/ack acknowledges entries', async () => {
      const app = createTestApp()
      const response = await request(app)
        .post('/sync/outbound/ack')
        .send({
          entries: [{ id: '550e8400-e29b-41d4-a716-446655440000', hc_record_id: 'hc-123' }],
        })

      expect(response.status).toBe(200)
      expect(response.body).toEqual({ acknowledged: 1, success: true })
      expect(mockDeps.ackOutboundSync).toHaveBeenCalledWith(
        'testuser',
        '550e8400-e29b-41d4-a716-446655440000',
        'hc-123',
      )
    })

    test('POST /sync/outbound/ack returns 400 for empty entries', async () => {
      const app = createTestApp()
      const response = await request(app).post('/sync/outbound/ack').send({ entries: [] })

      expect(response.status).toBe(400)
      expect(mockDeps.ackOutboundSync).not.toHaveBeenCalled()
    })

    test('POST /sync/outbound/ack returns 400 for invalid id', async () => {
      const app = createTestApp()
      const response = await request(app)
        .post('/sync/outbound/ack')
        .send({ entries: [{ id: 'not-a-uuid' }] })

      expect(response.status).toBe(400)
      expect(mockDeps.ackOutboundSync).not.toHaveBeenCalled()
    })

    test('POST /sync/outbound/fail reports failures', async () => {
      const app = createTestApp()
      const response = await request(app)
        .post('/sync/outbound/fail')
        .send({
          entries: [{ id: '550e8400-e29b-41d4-a716-446655440000', reason: 'HC write failed' }],
        })

      expect(response.status).toBe(200)
      expect(response.body).toEqual({ reported: 1, success: true })
      expect(mockDeps.reportSyncFailure).toHaveBeenCalledWith(
        'testuser',
        '550e8400-e29b-41d4-a716-446655440000',
        'HC write failed',
      )
    })

    test('POST /sync/outbound/fail returns 400 for missing reason', async () => {
      const app = createTestApp()
      const response = await request(app)
        .post('/sync/outbound/fail')
        .send({
          entries: [{ id: '550e8400-e29b-41d4-a716-446655440000' }],
        })

      expect(response.status).toBe(400)
      expect(mockDeps.reportSyncFailure).not.toHaveBeenCalled()
    })

    test('POST /sync/outbound/requeue re-queues entry', async () => {
      const app = createTestApp()
      const response = await request(app)
        .post('/sync/outbound/requeue')
        .send({ id: '550e8400-e29b-41d4-a716-446655440000' })

      expect(response.status).toBe(200)
      expect(response.body).toEqual({ requeued: true, success: true })
      expect(mockDeps.requeueOutboundSync).toHaveBeenCalledWith(
        'testuser',
        '550e8400-e29b-41d4-a716-446655440000',
      )
    })

    test('POST /sync/outbound/requeue returns 400 for invalid id', async () => {
      const app = createTestApp()
      const response = await request(app).post('/sync/outbound/requeue').send({ id: 'not-a-uuid' })

      expect(response.status).toBe(400)
      expect(mockDeps.requeueOutboundSync).not.toHaveBeenCalled()
    })

    test('GET /sync/outbound/history returns history', async () => {
      const now = new Date('2024-01-15T10:00:00Z')
      vi.mocked(mockDeps.getOutboundSyncHistory).mockResolvedValueOnce([
        {
          created_at: now,
          entity_id: 'ent-1',
          entity_type: 'time_series',
          fail_count: 0,
          hc_record_type: 'StepsRecord',
          id: '550e8400-e29b-41d4-a716-446655440000',
          operation: 'insert' as const,
          payload: {},
          status: 'synced',
          synced_at: now,
        },
      ])

      const app = createTestApp()
      const response = await request(app).get('/sync/outbound/history').query({ limit: '10' })

      expect(response.status).toBe(200)
      expect(response.body.success).toBe(true)
      expect(response.body.data).toHaveLength(1)
      expect(mockDeps.getOutboundSyncHistory).toHaveBeenCalledWith('testuser', 10)
    })

    test('GET /sync/outbound/history defaults limit to undefined', async () => {
      vi.mocked(mockDeps.getOutboundSyncHistory).mockResolvedValueOnce([])

      const app = createTestApp()
      const response = await request(app).get('/sync/outbound/history')

      expect(response.status).toBe(200)
      expect(mockDeps.getOutboundSyncHistory).toHaveBeenCalledWith('testuser', undefined)
    })

    test.each(['0', '501', '2.5', 'ten'])('GET /sync/outbound/history refuses limit %s', async (limit) => {
      const app = createTestApp()
      const response = await request(app).get('/sync/outbound/history').query({ limit })

      expect(response.status).toBe(400)
      expect(response.body.success).toBe(false)
      expect(mockDeps.getOutboundSyncHistory).not.toHaveBeenCalled()
    })

    test('GET /sync/outbound/history takes the MCP cap of 500', async () => {
      vi.mocked(mockDeps.getOutboundSyncHistory).mockResolvedValueOnce([])

      const app = createTestApp()
      const response = await request(app).get('/sync/outbound/history').query({ limit: '500' })

      expect(response.status).toBe(200)
      expect(mockDeps.getOutboundSyncHistory).toHaveBeenCalledWith('testuser', 500)
    })
  })
})
