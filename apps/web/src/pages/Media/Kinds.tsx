import type { MediaArtistKindSetting, MediaSummary } from '@aurboda/api-spec'

import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useLocation } from 'preact-iso'

import { apiErrorMessage, fetchMediaSummary } from '../../state/api'
import { auth } from '../../state/auth'
import { CHART_PRIMARY } from '../../theme'
import { KindSelect, useMediaArtistKinds } from './KindSelect'
import { keptMediaPeriod, periodFromQuery, periodQuery, windowOf } from './mediaPeriod'
import {
  hrefWithQuery,
  KINDS_INTRO,
  kindSetFor,
  listFooter,
  mediaArtistHref,
  mediaLink,
  mediaViewKey,
  previousFetchLimit,
  settingsNotIn,
  unsortedPlaysText,
} from './mediaView'
import { todayIn, zonedWindow } from './mediaZone'
import {
  ListFooter,
  type MoreLists,
  PlaysCell,
  useFetchLimit,
  usePlaceholderView,
  useSummaryZone,
} from './parts'
import { PeriodControls } from './PeriodControls'
import './style.scss'

type Query = Record<string, string | undefined>

const ArtistLink = ({ artist, query }: { artist: string; query: Query }) =>
  artist.trim() === '' ? <>{artist}</> : <a href={mediaLink(mediaArtistHref(artist), query)}>{artist}</a>

const TopArtists = ({
  summary,
  settings,
  query,
  more,
}: {
  summary: MediaSummary
  settings: MediaArtistKindSetting[] | undefined
  query: Query
  more: MoreLists
}) => {
  const max = summary.top_artists[0]?.plays ?? 0
  const loaded = summary.top_artists.length
  const footer = listFooter({
    fetchLimit: more.loadingMore ? previousFetchLimit(more.fetchLimit) : more.fetchLimit,
    loaded,
    shown: loaded,
    total: summary.artists,
  })
  return (
    <>
      <div class="sessions-table-wrap">
        <table class="sessions-table media-table media-kinds-table">
          <thead>
            <tr>
              <th scope="col" class="session-num">
                #
              </th>
              <th scope="col">Artist</th>
              <th scope="col" class="session-num">
                Plays
              </th>
              <th scope="col">Kind</th>
            </tr>
          </thead>
          <tbody>
            {summary.top_artists.map((row, i) => (
              <tr key={row.artist}>
                <td class="session-num session-muted">{i + 1}</td>
                <td class="session-label media-name">
                  <ArtistLink artist={row.artist} query={query} />
                </td>
                <PlaysCell plays={row.plays} max={max} />
                <td>
                  <KindSelect
                    artist={row.artist}
                    value={kindSetFor(settings, row.artist)}
                    effective={row.kind}
                    label={`Kind of ${row.artist}`}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ListFooter
        text={footer.text}
        more={footer.more}
        loading={more.loadingMore}
        busy={more.loadingMore}
        onMore={more.onNeedMore}
      />
    </>
  )
}

const SetByYou = ({ settings, query }: { settings: MediaArtistKindSetting[]; query: Query }) =>
  settings.length === 0 ? null : (
    <section class="media-section">
      <h2>Set by you</h2>
      <div class="sessions-table-wrap">
        <table class="sessions-table media-table media-kinds-table">
          <thead>
            <tr>
              <th scope="col">Artist</th>
              <th scope="col">Kind</th>
            </tr>
          </thead>
          <tbody>
            {settings.map((setting) => (
              <tr key={setting.artist}>
                <td class="session-label media-name">
                  <ArtistLink artist={setting.artist} query={query} />
                </td>
                <td>
                  <KindSelect
                    artist={setting.artist}
                    value={setting.kind}
                    effective={undefined}
                    label={`Kind of ${setting.artist}`}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )

const KindsContent = ({
  summary,
  settings,
  stale,
  query,
  more,
}: {
  summary: MediaSummary
  settings: MediaArtistKindSetting[] | undefined
  stale: boolean
  query: Query
  more: MoreLists
}) => (
  <div class={stale ? 'media-content media-content--stale' : 'media-content'}>
    {summary.total_plays === 0 && <p class="media-note">No plays in this period.</p>}
    {summary.top_artists.length > 0 && (
      <TopArtists summary={summary} settings={settings} query={query} more={more} />
    )}
    {summary.kind_counts.unsorted > 0 && (
      <p class="media-note">{unsortedPlaysText(summary.kind_counts.unsorted)}</p>
    )}
    <SetByYou
      settings={settingsNotIn(
        settings ?? [],
        summary.top_artists.map((row) => row.artist),
      )}
      query={query}
    />
  </div>
)

export function MediaKinds() {
  const { path, query, route } = useLocation()
  const summaryZone = useSummaryZone()
  const now = todayIn(new Date(), summaryZone.zone)
  const period = periodFromQuery(query)
  const range = windowOf(period, now)
  const isLoggedIn = Boolean(auth.value.token)

  const { end, start } = range ? zonedWindow(range, summaryZone.zone) : { end: '', start: '' }
  const viewKey = mediaViewKey(query)
  const fetchLimit = useFetchLimit(viewKey)
  const summary = useQuery({
    enabled: isLoggedIn && range !== null && summaryZone.ready,
    placeholderData: keepPreviousData,
    meta: keptMediaPeriod(period, 'kinds-page', fetchLimit.limit),
    queryFn: () => fetchMediaSummary({ end, limit: fetchLimit.limit, start }),
    queryKey: ['media-summary', start, end, 'kinds-page', fetchLimit.limit],
  })
  const placeholder = usePlaceholderView(viewKey, summary)
  const settings = useMediaArtistKinds()

  const back = (
    <a class="media-back" href={mediaLink('/media', query)}>
      ‹ Media
    </a>
  )

  if (!isLoggedIn) {
    return (
      <div class="page media-page">
        {back}
        <h1>Sort artists by kind</h1>
        <p>Please log in to sort your artists.</p>
      </div>
    )
  }

  return (
    <div class="page media-page" style={{ '--media-bar-color': CHART_PRIMARY }}>
      {back}
      <div class="media-heading">
        <h1>Sort artists by kind</h1>
        {(summary.isFetching || settings.isFetching) && <span class="loading media-loading">Loading…</span>}
      </div>
      <p>{KINDS_INTRO}</p>

      <PeriodControls
        period={period}
        now={now}
        onChange={(next) => route(hrefWithQuery(path, query, periodQuery(next)))}
      />

      {range === null && <p class="media-note">The start date is after the end date.</p>}
      {summary.isError && <p class="error">{apiErrorMessage(summary.error, 'Could not load your plays.')}</p>}
      {settings.isError && (
        <p class="error">{apiErrorMessage(settings.error, 'Could not load the kinds you set.')}</p>
      )}
      {range !== null && summary.data && (
        <KindsContent
          summary={summary.data}
          settings={settings.data}
          stale={placeholder.otherView}
          query={query}
          more={{
            fetchLimit: fetchLimit.limit,
            loadingMore: placeholder.longerListLoading,
            onNeedMore: fetchLimit.raise,
          }}
        />
      )}
    </div>
  )
}
