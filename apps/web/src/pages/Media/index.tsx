import type {
  MediaKindCounts,
  MediaKindFilter,
  MediaSummary,
  MediaTopAlbum,
  MediaTopArtist,
  MediaTopTrack,
} from '@aurboda/api-spec'

import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { useLocation } from 'preact-iso'

import { apiErrorMessage, fetchMediaSummary } from '../../state/api'
import { auth } from '../../state/auth'
import { CHART_PRIMARY } from '../../theme'
import {
  isAllTime,
  keptMediaPeriod,
  type MediaWindow,
  periodFromQuery,
  periodQuery,
  windowOf,
} from './mediaPeriod'
import {
  formatChange,
  hrefWithQuery,
  KINDS_INTRO,
  kindsFromQuery,
  kindsQuery,
  MEDIA_KIND_LABELS,
  MEDIA_KIND_ORDER,
  mediaArtistHref,
  mediaLink,
  mediaViewKey,
  percentChange,
  toggleKind,
} from './mediaView'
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

type Query = Record<string, string | undefined>

const KindFilter = ({
  kinds,
  counts,
  onChange,
}: {
  kinds: MediaKindFilter[]
  counts: MediaKindCounts | undefined
  onChange: (kinds: MediaKindFilter[]) => void
}) => (
  <fieldset class="media-kinds">
    <legend>Show</legend>
    {MEDIA_KIND_ORDER.map((kind) => {
      const count = counts?.[kind]
      return (
        <label key={kind} class={count === 0 ? 'media-kind media-kind--empty' : 'media-kind'}>
          <input
            type="checkbox"
            checked={kinds.includes(kind)}
            onChange={() => onChange(toggleKind(kinds, kind))}
          />
          {MEDIA_KIND_LABELS[kind]}
          {count !== undefined && <span class="media-kind-count">{count.toLocaleString()}</span>}
        </label>
      )
    })}
  </fieldset>
)

const Stats = ({ summary, allTime }: { summary: MediaSummary; allTime: boolean }) => {
  const change = allTime ? null : percentChange(summary.total_plays, summary.previous_total_plays)
  return (
    <div class="stats-grid">
      <Stat
        value={summary.total_plays}
        label="plays"
        note={change === null ? undefined : `${formatChange(change)} on the period before`}
      />
      <Stat value={summary.artists} label="artists" />
      <Stat value={summary.tracks} label="tracks" />
      <Stat
        value={summary.days_with_plays}
        label={summary.days_with_plays === 1 ? 'day with a play' : 'days with a play'}
      />
    </div>
  )
}

/** A link to the artist's page carrying the period, or undefined for plays without an artist. */
const artistHrefFor = (artist: string, query: Query): string | undefined =>
  artist.trim() === '' ? undefined : mediaLink(mediaArtistHref(artist), query)

const TopLists = ({ summary, query, more }: { summary: MediaSummary; query: Query; more: MoreLists }) => (
  <div class="media-lists">
    <div class="media-column">
      <TopList<MediaTopArtist>
        title="Top artists"
        nameHeader="Artist"
        rows={summary.top_artists}
        total={summary.artists}
        {...more}
        withTracks
        rowKey={(row) => row.artist}
        name={(row) => {
          const href = artistHrefFor(row.artist, query)
          return href ? <a href={href}>{row.artist}</a> : row.artist
        }}
      />
      <TopList<MediaTopAlbum>
        title="Top albums"
        nameHeader="Album"
        rows={summary.top_albums}
        total={summary.albums}
        {...more}
        withTracks
        rowKey={(row) => `${row.artist}\u0000${row.album}`}
        name={(row) => (
          <NameWithArtist
            name={row.album}
            artist={row.artist}
            artistHref={artistHrefFor(row.artist, query)}
          />
        )}
      />
    </div>
    <div class="media-column">
      <TopList<MediaTopTrack>
        title="Top tracks"
        nameHeader="Track"
        rows={summary.top_tracks}
        total={summary.tracks}
        {...more}
        withTracks={false}
        rowKey={(row) => `${row.artist}\u0000${row.title}`}
        name={(row) => (
          <NameWithArtist
            name={row.title}
            artist={row.artist}
            artistHref={artistHrefFor(row.artist, query)}
          />
        )}
      />
    </div>
  </div>
)

const KindsSection = ({ summary, query }: { summary: MediaSummary; query: Query }) => (
  <section class="media-section media-kinds-section">
    <h2>Kinds</h2>
    <p>{KINDS_INTRO}</p>
    <p class="media-kinds-actions">
      <a class="btn-secondary" href={mediaLink('/media/kinds', query)}>
        Sort artists by kind
      </a>
      {summary.kind_counts.unsorted > 0 && (
        <span class="session-muted">
          {summary.kind_counts.unsorted.toLocaleString()}{' '}
          {summary.kind_counts.unsorted === 1 ? 'play is' : 'plays are'} not sorted
        </span>
      )}
    </p>
  </section>
)

const hasNoPlaysAtAll = (summary: MediaSummary, allTime: boolean): boolean =>
  allTime && MEDIA_KIND_ORDER.every((kind) => summary.kind_counts[kind] === 0)

const hasAnyPlays = (summary: MediaSummary): boolean =>
  MEDIA_KIND_ORDER.some((kind) => summary.kind_counts[kind] > 0)

const EmptyState = ({ summary, allTime }: { summary: MediaSummary; allTime: boolean }) => (
  <div class="media-empty">
    <p>{hasAnyPlays(summary) ? 'No plays of these kinds in this period.' : 'No plays in this period.'}</p>
    {hasNoPlaysAtAll(summary, allTime) && (
      <p class="session-muted">
        Plays come from your scrobbles and from the desktop media logger. Connect{' '}
        <a href="/data-sources/lastfm">Last.fm</a> to bring in what you have listened to.
      </p>
    )}
  </div>
)

const SummaryContent = ({
  summary,
  allTime,
  stale,
  query,
  more,
}: {
  summary: MediaSummary
  allTime: boolean
  stale: boolean
  query: Query
  more: MoreLists
}) => (
  <div class={stale ? 'media-content media-content--stale' : 'media-content'}>
    {summary.total_plays === 0 ? (
      <>
        <EmptyState summary={summary} allTime={allTime} />
        {hasAnyPlays(summary) && <KindsSection summary={summary} query={query} />}
      </>
    ) : (
      <>
        <Stats summary={summary} allTime={allTime} />
        <PlaysOverTime summary={summary} />
        <TopLists key={mediaViewKey(query)} summary={summary} query={query} more={more} />
        <KindsSection summary={summary} query={query} />
      </>
    )}
  </div>
)

const nothingToAsk = (range: MediaWindow | null, kinds: MediaKindFilter[]): string | null => {
  if (range === null) return 'The start date is after the end date.'
  if (kinds.length === 0) return 'Pick at least one kind.'
  return null
}

export function Media() {
  const { path, query, route } = useLocation()
  const summaryZone = useSummaryZone()
  const now = todayIn(new Date(), summaryZone.zone)
  const period = periodFromQuery(query)
  const kinds = kindsFromQuery(query.kinds)
  const range = windowOf(period, now)
  const isLoggedIn = Boolean(auth.value.token)
  const note = nothingToAsk(range, kinds)

  const navigate = (changes: Record<string, string | undefined>) => route(hrefWithQuery(path, query, changes))

  const { end, start } = range ? zonedWindow(range, summaryZone.zone) : { end: '', start: '' }
  const kindsParam = kinds.join(',')
  const viewKey = mediaViewKey(query)
  const fetchLimit = useFetchLimit(viewKey)
  const summary = useQuery({
    enabled: isLoggedIn && note === null && summaryZone.ready,
    placeholderData: keepPreviousData,
    meta: keptMediaPeriod(period, kindsParam, fetchLimit.limit),
    queryFn: () => fetchMediaSummary({ end, kinds: kindsParam, limit: fetchLimit.limit, start }),
    queryKey: ['media-summary', start, end, kindsParam, fetchLimit.limit],
  })
  const placeholder = usePlaceholderView(viewKey, summary)

  if (!isLoggedIn) {
    return (
      <div class="page page--wide media-page">
        <h1>Media</h1>
        <p>Please log in to see what you listened to.</p>
      </div>
    )
  }

  return (
    <div class="page page--wide media-page" style={{ '--media-bar-color': CHART_PRIMARY }}>
      <div class="media-heading">
        <h1>Media</h1>
        {summary.isFetching && <span class="loading media-loading">Loading…</span>}
      </div>

      <PeriodControls period={period} now={now} onChange={(next) => navigate(periodQuery(next))} />
      <KindFilter
        kinds={kinds}
        counts={summary.data?.kind_counts}
        onChange={(next) => navigate({ kinds: kindsQuery(next) })}
      />

      {note !== null && <p class="media-note">{note}</p>}
      {summary.isError && <p class="error">{apiErrorMessage(summary.error, 'Could not load your plays.')}</p>}
      {note === null && summary.data && (
        <SummaryContent
          summary={summary.data}
          allTime={isAllTime(period)}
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
