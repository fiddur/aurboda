import type { DataSourceOverviewItem } from '@aurboda/api-spec'

import { absoluteApiUrl } from '../../components/activitywatch-install'

export interface ScrobbleReceiverUrls {
  /** For apps that add `1/` themselves: Pano Scrobbler, multi-scrobbler, the Jellyfin plugin. */
  listenbrainzRoot: string
  /** With the API version, for Navidrome. */
  listenbrainz: string
  /** The full submit URL, for Web Scrobbler. */
  listenbrainzSubmit: string
  audioscrobbler: string
}

/** Where a scrobbler app sends its plays, on this installation. */
export const scrobbleReceiverUrls = (apiUrl: string, origin: string): ScrobbleReceiverUrls => {
  const base = absoluteApiUrl(apiUrl, origin)
  return {
    audioscrobbler: `${base}/audioscrobbler/2.0/`,
    listenbrainz: `${base}/listenbrainz/1/`,
    listenbrainzRoot: `${base}/listenbrainz/`,
    listenbrainzSubmit: `${base}/listenbrainz/1/submit-listens`,
  }
}

/** The pull's username when set, else whether plays were pushed recently, as the overview reports it. */
export const lastFmBanner = (
  username: string | null | undefined,
  source: Pick<DataSourceOverviewItem, 'detail' | 'status'> | undefined,
): { connected: boolean; label: string } => {
  if (username) return { connected: true, label: `Connected as ${username}` }
  if (source?.status === 'active') return { connected: true, label: source.detail }
  return { connected: false, label: 'Not configured' }
}
