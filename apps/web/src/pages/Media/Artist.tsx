import type { MediaKind, MediaSummary, MediaTopAlbum, MediaTopTrack } from '@aurboda/api-spec'

import { keepPreviousData, useQuery, type UseQueryResult } from '@tanstack/react-query'
import { format } from 'date-fns'
import { useLocation, useRoute } from 'preact-iso'

import type { MediaPlay } from '../../state/api/types'

import { apiErrorMessage, fetchLatestMediaPlays, fetchMediaSummary } from '../../state/api'
import { auth } from '../../state/auth'
import { CHART_PRIMARY } from '../../theme'
import { usePageTitle } from '../../utils/pageTitle'
import { timelineHref } from '../Timeline/viewHash'
import { KindSelect, useMediaArtistKinds } from './KindSelect'
import {
  isAllTime,
  keptMediaPeriod,
  type MediaPeriod,
  type MediaWindow,
  periodFromQuery,
  periodQuery,
  windowOf,
} from './mediaPeriod'
import { formatChange, hrefWithQuery, kindSetFor, mediaLink, mediaViewKey, percentChange } from './mediaView'
import { todayIn, zonedWindow } from './mediaZone'
import {
  type MoreLists,
  NameWithArtist,
  PlaysOverTime,
  Stat,
  TopList,
  useFetchLimit,
  usePlaceholderView,
  useSummaryZone,
} from './parts'
import { PeriodControls } from './PeriodControls'
import './style.scss'

const LATEST_PLAYS = 10

const longDate = (iso: string) => format(new Date(iso), 'd MMM yyyy')

const ArtistStats = ({
  period,
  allTime,
  isAllTimePeriod,
}: {
  period: MediaSummary
  allTime: MediaSummary
  isAllTimePeriod: boolean
}) => {
  const change = isAllTimePeriod ? null : percentChange(period.total_plays, period.previous_total_plays)
  return (
    <div class="stats-grid">
      <Stat
        value={period.total_plays}
        label={isAllTimePeriod ? 'plays' : 'plays this period'}
        note={change === null ? undefined : `${formatChange(change)} on the period before`}
      />
      <Stat value={period.tracks} label="different tracks" />
      {!isAllTimePeriod && <Stat value={allTime.total_plays} label="plays all time" />}
      {allTime.last_played && <Stat value={longDate(allTime.last_played)} label="last played" />}
    </div>
  )
}

const PeriodLists = ({ period, more }: { period: MediaSummary; more: MoreLists }) =>
  period.total_plays === 0 ? (
    <p class="media-note">No plays in this period.</p>
  ) : (
    <div class="media-lists">
      <div class="media-column">
        <TopList<MediaTopTrack>
          title="Top tracks"
          nameHeader="Track"
          rows={period.top_tracks}
          total={period.tracks}
          {...more}
          withTracks={false}
          rowKey={(row) => row.title}
          name={(row) => <NameWithArtist name={row.title} artist="" />}
        />
      </div>
      <div class="media-column">
        <TopList<MediaTopAlbum>
          title="Top albums"
          nameHeader="Album"
          rows={period.top_albums}
          total={period.albums}
          {...more}
          withTracks
          rowKey={(row) => row.album}
          name={(row) => <NameWithArtist name={row.album} artist="" />}
        />
      </div>
    </div>
  )

const LatestPlays = ({ plays }: { plays: MediaPlay[] }) =>
  plays.length === 0 ? null : (
    <section class="media-section">
      <h2>Latest plays</h2>
      <div class="sessions-table-wrap">
        <table class="sessions-table media-table">
          <thead>
            <tr>
              <th scope="col">When</th>
              <th scope="col">Track</th>
              <th scope="col" class="session-opt">
                Album
              </th>
            </tr>
          </thead>
          <tbody>
            {plays.map((play) => (
              <tr key={play.id}>
                <td class="session-date">
                  <a href={timelineHref(play.started_at)}>{format(play.started_at, 'yyyy-MM-dd HH:mm')}</a>
                </td>
                <td class="session-label media-name">{play.title}</td>
                <td class="session-opt media-name">{play.album}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )

const useArtistQueries = (
  name: string,
  chosen: MediaPeriod,
  range: MediaWindow | null,
  now: Date,
  summaryZone: { zone: string; ready: boolean },
  enabled: boolean,
  limit: number,
) => {
  const { end, start } = range ? zonedWindow(range, summaryZone.zone) : { end: '', start: '' }
  const { end: allTimeEnd, start: allTimeStart } = zonedWindow(
    windowOf({ preset: 'all' }, now) as MediaWindow,
    summaryZone.zone,
  )
  const period = useQuery({
    enabled: enabled && summaryZone.ready && range !== null,
    placeholderData: keepPreviousData,
    meta: keptMediaPeriod(chosen, 'artist', name, limit),
    queryFn: () => fetchMediaSummary({ artist: name, end, limit, start }),
    queryKey: ['media-summary', start, end, 'artist', name, limit],
  })
  const allTime = useQuery({
    enabled: enabled && summaryZone.ready,
    meta: keptMediaPeriod({ preset: 'all' }, 'artist by year', name),
    queryFn: () =>
      fetchMediaSummary({ artist: name, bucket: 'year', end: allTimeEnd, limit: 1, start: allTimeStart }),
    queryKey: ['media-summary', 'all', allTimeEnd, 'artist', name],
  })
  const latest = useQuery({
    enabled,
    queryFn: () => fetchLatestMediaPlays(name, LATEST_PLAYS),
    queryKey: ['media-plays-latest', name],
  })
  return {
    allTime,
    error: period.error ?? allTime.error ?? latest.error,
    latest,
    loading: period.isFetching || allTime.isFetching || latest.isFetching,
    period,
  }
}

const subtitle = (allTime: MediaSummary): string =>
  allTime.first_played ? `Artist · first played ${longDate(allTime.first_played)}` : 'Artist'

const PeriodContent = ({
  period,
  allTime,
  isAllTimePeriod,
  stale,
  listsKey,
  more,
}: {
  period: MediaSummary
  allTime: MediaSummary
  isAllTimePeriod: boolean
  stale: boolean
  listsKey: string
  more: MoreLists
}) => (
  <div class={stale ? 'media-content media-content--stale' : 'media-content'}>
    <ArtistStats period={period} allTime={allTime} isAllTimePeriod={isAllTimePeriod} />
    <PlaysOverTime summary={allTime} heading="Plays per year" note="All time, whatever period is chosen" />
    <PeriodLists key={listsKey} period={period} more={more} />
  </div>
)

const ArtistBody = ({
  shownName,
  allTime,
  period,
  latest,
  kindSet,
  viewKey,
  fetchLimit,
  now,
}: {
  shownName: string
  allTime: MediaSummary
  period: UseQueryResult<MediaSummary | null>
  latest: MediaPlay[] | undefined
  kindSet: MediaKind | null
  viewKey: string
  fetchLimit: ReturnType<typeof useFetchLimit>
  now: Date
}) => {
  const { path, query, route } = useLocation()
  const mediaPeriod = periodFromQuery(query)
  const range = windowOf(mediaPeriod, now)
  const placeholder = usePlaceholderView(viewKey, period)
  return (
    <>
      <div class="media-artist-kind">
        <KindSelect
          artist={shownName}
          value={kindSet}
          effective={allTime.top_artists[0]?.kind}
          label="Kind"
          showLabel
        />
      </div>
      <PeriodControls
        period={mediaPeriod}
        now={now}
        onChange={(next) => route(hrefWithQuery(path, query, periodQuery(next)))}
      />
      {range === null && <p class="media-note">The start date is after the end date.</p>}
      {range !== null && period.data && (
        <PeriodContent
          period={period.data}
          allTime={allTime}
          isAllTimePeriod={isAllTime(mediaPeriod)}
          stale={placeholder.otherView}
          listsKey={mediaViewKey(query)}
          more={{
            fetchLimit: fetchLimit.limit,
            loadingMore: placeholder.longerListLoading,
            onNeedMore: fetchLimit.raise,
          }}
        />
      )}
      {latest && <LatestPlays plays={latest} />}
    </>
  )
}

export function MediaArtist() {
  const { params } = useRoute()
  const { query } = useLocation()
  const name = (params.name as string | undefined) ?? ''
  const summaryZone = useSummaryZone()
  const now = todayIn(new Date(), summaryZone.zone)
  const chosen = periodFromQuery(query)
  const range = windowOf(chosen, now)
  const isLoggedIn = Boolean(auth.value.token)
  const viewKey = `${name}\u0000${mediaViewKey(query)}`
  const fetchLimit = useFetchLimit(viewKey)
  const { allTime, error, latest, loading, period } = useArtistQueries(
    name,
    chosen,
    range,
    now,
    summaryZone,
    isLoggedIn,
    fetchLimit.limit,
  )
  const settings = useMediaArtistKinds()

  const back = (
    <a class="media-back" href={mediaLink('/media', query)}>
      ‹ Media
    </a>
  )

  const all = allTime.data
  const shownName = all?.top_artists[0]?.artist ?? name
  usePageTitle(shownName)

  if (!isLoggedIn) {
    return (
      <div class="page page--wide media-page">
        {back}
        <h1>{name}</h1>
        <p>Please log in to see what you listened to.</p>
      </div>
    )
  }

  const hasPlays = all !== undefined && all !== null && all.total_plays > 0

  return (
    <div class="page page--wide media-page" style={{ '--media-bar-color': CHART_PRIMARY }}>
      {back}
      <div class="media-heading">
        <h1>{shownName}</h1>
        {loading && <span class="loading media-loading">Loading…</span>}
      </div>
      {hasPlays && <p class="media-subtitle">{subtitle(all)}</p>}
      {error && <p class="error">{apiErrorMessage(error, 'Could not load the plays.')}</p>}
      {all?.total_plays === 0 && <p class="media-note">No plays by this artist.</p>}
      {hasPlays && (
        <ArtistBody
          shownName={shownName}
          allTime={all}
          period={period}
          latest={latest.data}
          kindSet={kindSetFor(settings.data, name)}
          viewKey={viewKey}
          fetchLimit={fetchLimit}
          now={now}
        />
      )}
    </div>
  )
}
