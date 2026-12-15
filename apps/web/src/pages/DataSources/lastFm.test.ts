import { describe, expect, test } from 'vitest'

import { lastFmBanner, scrobbleReceiverUrls } from './lastFm'

describe('scrobbleReceiverUrls', () => {
  test('a relative API URL is resolved against the page', () => {
    expect(scrobbleReceiverUrls('/api', 'https://aurboda.example')).toEqual({
      audioscrobbler: 'https://aurboda.example/api/audioscrobbler/2.0/',
      listenbrainz: 'https://aurboda.example/api/listenbrainz/1/',
      listenbrainzRoot: 'https://aurboda.example/api/listenbrainz/',
      listenbrainzSubmit: 'https://aurboda.example/api/listenbrainz/1/submit-listens',
    })
  })

  test('an absolute API URL is kept, without a trailing slash doubling', () => {
    expect(scrobbleReceiverUrls('http://192.168.1.10:3000/', 'http://localhost:5173')).toEqual({
      audioscrobbler: 'http://192.168.1.10:3000/audioscrobbler/2.0/',
      listenbrainz: 'http://192.168.1.10:3000/listenbrainz/1/',
      listenbrainzRoot: 'http://192.168.1.10:3000/listenbrainz/',
      listenbrainzSubmit: 'http://192.168.1.10:3000/listenbrainz/1/submit-listens',
    })
  })
})

describe('lastFmBanner', () => {
  test('names the Last.fm user when the pull is set up', () => {
    expect(lastFmBanner('me', { detail: 'Connected', status: 'active' })).toEqual({
      connected: true,
      label: 'Connected as me',
    })
  })

  test('says plays were received when they were pushed', () => {
    expect(lastFmBanner(null, { detail: 'Scrobbles received in the last 7 days', status: 'active' })).toEqual(
      {
        connected: true,
        label: 'Scrobbles received in the last 7 days',
      },
    )
  })

  test('is not configured otherwise', () => {
    expect(lastFmBanner(null, { detail: 'Not configured', status: 'not_set_up' })).toEqual({
      connected: false,
      label: 'Not configured',
    })
    expect(lastFmBanner(undefined, undefined)).toEqual({ connected: false, label: 'Not configured' })
  })
})
