import { describe, expect, test, vi } from 'vitest'

vi.mock('../../db/index.ts', () => ({
  getSyncState: vi.fn().mockResolvedValue(null),
  insertActivities: vi.fn().mockResolvedValue(undefined),
  insertRawRecord: vi.fn().mockResolvedValue(undefined),
  upsertSyncState: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('./client', () => ({
  lastfmClient: vi.fn().mockReturnValue({
    getRecentTracks: vi.fn().mockResolvedValue([]),
  }),
}))

import { getSyncState, insertActivities, insertRawRecord, upsertSyncState } from '../../db/index.ts'
import { lastfmClient } from './client.ts'
import { isLastFmAuthFailure, syncLastFmData } from './sync.ts'

describe('syncLastFmData', () => {
  test('syncs scrobbles and stores raw records', async () => {
    const scrobble = {
      artist: 'Artist',
      track: 'Track',
      album: 'Album',
      timestamp: new Date('2024-01-15T10:00:00Z'),
    }
    vi.mocked(lastfmClient).mockReturnValue({
      getRecentTracks: vi.fn().mockResolvedValue([scrobble]),
    } as never)

    const result = await syncLastFmData('user', 'key', 'username')

    expect(result.status).toBe('success')
    expect(result.scrobbles_processed).toBe(1)
    expect(insertRawRecord).toHaveBeenCalledWith(
      'user',
      expect.objectContaining({ source: 'lastfm', record_type: 'scrobble' }),
    )
    expect(upsertSyncState).toHaveBeenCalledWith('user', expect.objectContaining({ status: 'idle' }))
  })

  test('creates music_scrobble activities alongside raw records', async () => {
    const scrobble = {
      album: 'Album',
      artist: 'Artist',
      timestamp: new Date('2024-01-15T10:00:00Z'),
      track: 'Track',
    }
    vi.mocked(lastfmClient).mockReturnValue({
      getRecentTracks: vi.fn().mockResolvedValue([scrobble]),
    } as never)

    await syncLastFmData('user', 'key', 'username')

    expect(insertActivities).toHaveBeenCalledWith('user', [
      {
        activity_type: 'music_scrobble',
        data: { album: 'Album', artist: 'Artist', track: 'Track' },
        external_id: `${scrobble.timestamp.getTime()}-Track-Artist`,
        source: 'lastfm',
        start_time: scrobble.timestamp,
      },
    ])
  })

  test('omits album from activity data when not present', async () => {
    const scrobble = {
      artist: 'Artist',
      timestamp: new Date('2024-01-15T10:00:00Z'),
      track: 'Track',
    }
    vi.mocked(lastfmClient).mockReturnValue({
      getRecentTracks: vi.fn().mockResolvedValue([scrobble]),
    } as never)

    await syncLastFmData('user', 'key', 'username')

    expect(insertActivities).toHaveBeenCalledWith('user', [
      expect.objectContaining({
        activity_type: 'music_scrobble',
        data: { artist: 'Artist', track: 'Track' },
        source: 'lastfm',
      }),
    ])
  })

  test('uses last sync time when available', async () => {
    vi.mocked(getSyncState).mockResolvedValueOnce({
      last_sync_time: new Date('2024-01-10T00:00:00Z'),
      status: 'idle',
    } as never)
    vi.mocked(lastfmClient).mockReturnValue({
      getRecentTracks: vi.fn().mockResolvedValue([]),
    } as never)

    const result = await syncLastFmData('user', 'key', 'username')
    expect(result.status).toBe('success')
  })

  test('uses startDate option when provided with fullResync', async () => {
    vi.mocked(lastfmClient).mockReturnValue({
      getRecentTracks: vi.fn().mockResolvedValue([]),
    } as never)

    const result = await syncLastFmData('user', 'key', 'username', {
      fullResync: true,
      startDate: new Date('2024-01-01'),
    })
    expect(result.status).toBe('success')
  })

  test('handles API errors gracefully', async () => {
    vi.mocked(lastfmClient).mockReturnValue({
      getRecentTracks: vi.fn().mockRejectedValue(new Error('API error')),
    } as never)

    const result = await syncLastFmData('user', 'key', 'username')

    expect(result.status).toBe('error')
    expect(result.error).toBe('API error')
    expect(result.scrobbles_processed).toBe(0)
    expect(upsertSyncState).toHaveBeenCalledWith('user', expect.objectContaining({ status: 'error' }))
  })

  test('handles non-Error exceptions', async () => {
    vi.mocked(lastfmClient).mockReturnValue({
      getRecentTracks: vi.fn().mockRejectedValue('string error'),
    } as never)

    const result = await syncLastFmData('user', 'key', 'username')

    expect(result.status).toBe('error')
    expect(result.error).toBe('Unknown error')
  })

  test('includes HTTP status code in error message when available', async () => {
    const apiError = Object.assign(new Error('Bad request'), {
      response: { status: 400, data: {} },
    })
    vi.mocked(lastfmClient).mockReturnValue({
      getRecentTracks: vi.fn().mockRejectedValue(apiError),
    } as never)

    const result = await syncLastFmData('user', 'key', 'username')

    expect(result.status).toBe('error')
    expect(upsertSyncState).toHaveBeenCalledWith(
      'user',
      expect.objectContaining({ error_message: 'Bad request (HTTP 400)' }),
    )
  })
})

describe('isLastFmAuthFailure', () => {
  const failure = (status: number, error?: number) => ({ response: { data: { error }, status } })

  test.each([
    [failure(403, 17), true],
    [failure(401), true],
    [failure(403, 10), false],
    [failure(403, 26), false],
    [failure(500, 8), false],
    [new Error('network'), false],
  ])('%o is %s', (error, expected) => {
    expect(isLastFmAuthFailure(error)).toBe(expected)
  })

  test('a refused sync records when it happened', async () => {
    vi.mocked(lastfmClient).mockReturnValue({
      getRecentTracks: vi.fn().mockRejectedValue(Object.assign(new Error('Forbidden'), failure(403, 17))),
    } as never)

    await syncLastFmData('user', 'key', 'username')

    expect(upsertSyncState).toHaveBeenLastCalledWith(
      'user',
      expect.objectContaining({ auth_failed_at: expect.any(Date), status: 'error' }),
    )
  })
})
