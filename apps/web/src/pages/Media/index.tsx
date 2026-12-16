import type {
  MediaKindCounts,
  MediaKindFilter,
  MediaSummary,
  MediaTopAlbum,
  MediaTopArtist,
  MediaTopTrack,
} from '@aurboda/api-spec'
import type { ComponentChildren } from 'preact'

import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { format } from 'date-fns'
import { useLocation } from 'preact-iso'
import { useState } from 'preact/hooks'

import { apiErrorMessage, fetchMediaSummary } from '../../state/api'
import { auth } from '../../state/auth'
import { CHART_PRIMARY } from '../../theme'
import {
  isAllTime,
  MEDIA_PRESETS,
  type MediaPeriod,
  type MediaPreset,
  type MediaWindow,
  periodFromQuery,
  periodLabel,
  periodQuery,
  reachesToday,
  shiftPeriod,
  toLocalDate,
  windowOf,
} from './mediaPeriod'
import {
  axisLabelIndexes,
  barPercent,
  BUCKET_HEADINGS,
  bucketAxisLabel,
  bucketLabel,
  formatChange,
  hrefWithQuery,
  kindsFromQuery,
  kindsQuery,
  MEDIA_KIND_LABELS,
  MEDIA_KIND_ORDER,
  percentChange,
  playsText,
  toggleKind,
} from './mediaView'
import '../../components/PeriodSwitcher.css'
import '../../components/sessions/sessions.css'
import './style.scss'

const TOP_LIMIT = 25
const SHOWN_ROWS = 10

const PeriodControls = ({
  period,
  now,
  onChange,
}: {
  period: MediaPeriod
  now: Date
  onChange: (period: MediaPeriod) => void
}) => {
  const isCustom = !('preset' in period)
  const customFrom = (): MediaPeriod => {
    if (isCustom) return period
    const range = windowOf(isAllTime(period) ? { preset: '12m' } : period, now)
    return range
      ? { from: toLocalDate(range.start), to: toLocalDate(new Date(range.end.getTime() - 1)) }
      : period
  }
  const pick = (preset: MediaPreset) => onChange({ preset })
  const later = reachesToday(period, now)

  return (
    <div class="media-period">
      <div class="media-presets" role="group" aria-label="Period">
        {MEDIA_PRESETS.map((preset) => (
          <button
            key={preset.value}
            type="button"
            class="media-chip"
            aria-pressed={'preset' in period && period.preset === preset.value}
            onClick={() => pick(preset.value)}
          >
            {preset.label}
          </button>
        ))}
        <button
          type="button"
          class="media-chip"
          aria-pressed={isCustom}
          onClick={() => onChange(customFrom())}
        >
          Custom
        </button>
      </div>
      {isCustom && (
        <div class="media-custom">
          <label>
            From
            <input
              type="date"
              value={period.from}
              onChange={(e) => {
                const from = (e.target as HTMLInputElement).value
                if (from) onChange({ ...period, from })
              }}
            />
          </label>
          <label>
            To
            <input
              type="date"
              value={period.to}
              onChange={(e) => {
                const to = (e.target as HTMLInputElement).value
                if (to) onChange({ ...period, to })
              }}
            />
          </label>
        </div>
      )}
      <div class="period-switcher media-switcher">
        {!isAllTime(period) && (
          <button
            type="button"
            class="period-switcher-btn"
            aria-label="Earlier"
            title="Earlier"
            onClick={() => onChange(shiftPeriod(period, -1, now))}
          >
            ‹
          </button>
        )}
        <span class="period-switcher-label">{periodLabel(period, now)}</span>
        {!isAllTime(period) && (
          <button
            type="button"
            class="period-switcher-btn"
            aria-label="Later"
            title="Later"
            disabled={later}
            onClick={() => onChange(shiftPeriod(period, 1, now))}
          >
            ›
          </button>
        )}
      </div>
    </div>
  )
}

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

const Stat = ({ value, label, note }: { value: number; label: string; note?: string }) => (
  <div class="stat-card">
    <div class="stat-value">{value.toLocaleString()}</div>
    <div class="stat-label">{label}</div>
    {note && <div class="stat-trend">{note}</div>}
  </div>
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

const PlaysOverTime = ({ summary }: { summary: MediaSummary }) => {
  const { buckets, bucket } = summary
  if (buckets.length === 0) return null
  const max = Math.max(...buckets.map((b) => b.plays))
  const labelled = new Set(axisLabelIndexes(buckets.length))
  return (
    <section class="media-section">
      <h2>{BUCKET_HEADINGS[bucket]}</h2>
      <div class="media-bars">
        {buckets.map((b) => {
          const text = `${bucketLabel(b.start, bucket)}: ${playsText(b.plays)}`
          return (
            <div key={b.start} class="media-bar-slot" title={text} aria-label={text} role="img">
              <div class="media-bar" style={{ height: `${barPercent(b.plays, max)}%` }} />
            </div>
          )
        })}
      </div>
      <div class="media-axis" aria-hidden="true">
        {buckets.map((b, i) => (
          <span key={b.start} class="media-axis-slot">
            {labelled.has(i) && <span class="media-axis-label">{bucketAxisLabel(b.start, bucket)}</span>}
          </span>
        ))}
      </div>
    </section>
  )
}

const PlaysCell = ({ plays, max }: { plays: number; max: number }) => (
  <td class="session-num">
    <span class="media-plays">
      <span class="media-plays-track" aria-hidden="true">
        <span class="media-plays-bar" style={{ width: `${barPercent(plays, max)}%` }} />
      </span>
      <span class="media-plays-value">{plays.toLocaleString()}</span>
    </span>
  </td>
)

const lastPlayed = (iso: string) => format(new Date(iso), 'yyyy-MM-dd')

interface TopListProps<T> {
  title: string
  nameHeader: string
  rows: T[]
  withTracks: boolean
  rowKey: (row: T) => string
  name: (row: T) => ComponentChildren
}

const TopList = <T extends { plays: number; last_played: string; tracks?: number }>({
  title,
  nameHeader,
  rows,
  withTracks,
  rowKey,
  name,
}: TopListProps<T>) => {
  const [expanded, setExpanded] = useState(false)
  if (rows.length === 0) return null
  const shown = expanded ? rows : rows.slice(0, SHOWN_ROWS)
  const max = rows[0]?.plays ?? 0
  return (
    <section class="media-section">
      <h2>{title}</h2>
      <div class="sessions-table-wrap">
        <table class="sessions-table media-table">
          <thead>
            <tr>
              <th scope="col" class="session-num">
                #
              </th>
              <th scope="col">{nameHeader}</th>
              <th scope="col" class="session-num">
                Plays
              </th>
              {withTracks && (
                <th scope="col" class="session-num session-opt">
                  Tracks
                </th>
              )}
              <th scope="col" class="session-opt">
                Last played
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((row, i) => (
              <tr key={rowKey(row)}>
                <td class="session-num session-muted">{i + 1}</td>
                <td class="session-label media-name">{name(row)}</td>
                <PlaysCell plays={row.plays} max={max} />
                {withTracks && <td class="session-num session-opt">{(row.tracks ?? 0).toLocaleString()}</td>}
                <td class="session-date session-opt">{lastPlayed(row.last_played)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!expanded && rows.length > SHOWN_ROWS && (
        <button type="button" class="session-more" onClick={() => setExpanded(true)}>
          Show all {rows.length}
        </button>
      )}
    </section>
  )
}

const NameWithArtist = ({ name, artist }: { name: string; artist: string }) => (
  <>
    <span class="media-name-main">{name}</span>
    {artist && <span class="media-name-artist">{artist}</span>}
  </>
)

const TopLists = ({ summary }: { summary: MediaSummary }) => (
  <div class="media-lists">
    <div class="media-column">
      <TopList<MediaTopArtist>
        title="Top artists"
        nameHeader="Artist"
        rows={summary.top_artists}
        withTracks
        rowKey={(row) => row.artist}
        name={(row) => row.artist}
      />
      <TopList<MediaTopAlbum>
        title="Top albums"
        nameHeader="Album"
        rows={summary.top_albums}
        withTracks
        rowKey={(row) => `${row.artist}\u0000${row.album}`}
        name={(row) => <NameWithArtist name={row.album} artist={row.artist} />}
      />
    </div>
    <div class="media-column">
      <TopList<MediaTopTrack>
        title="Top tracks"
        nameHeader="Track"
        rows={summary.top_tracks}
        withTracks={false}
        rowKey={(row) => `${row.artist}\u0000${row.title}`}
        name={(row) => <NameWithArtist name={row.title} artist={row.artist} />}
      />
    </div>
  </div>
)

const hasNoPlaysAtAll = (summary: MediaSummary, allTime: boolean): boolean =>
  allTime && MEDIA_KIND_ORDER.every((kind) => summary.kind_counts[kind] === 0)

const EmptyState = ({ summary, allTime }: { summary: MediaSummary; allTime: boolean }) => (
  <div class="media-empty">
    <p>
      {MEDIA_KIND_ORDER.some((kind) => summary.kind_counts[kind] > 0)
        ? 'No plays of these kinds in this period.'
        : 'No plays in this period.'}
    </p>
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
}: {
  summary: MediaSummary
  allTime: boolean
  stale: boolean
}) => (
  <div class={stale ? 'media-content media-content--stale' : 'media-content'}>
    {summary.total_plays === 0 ? (
      <EmptyState summary={summary} allTime={allTime} />
    ) : (
      <>
        <Stats summary={summary} allTime={allTime} />
        <PlaysOverTime summary={summary} />
        <TopLists summary={summary} />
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
  const now = new Date()
  const period = periodFromQuery(query)
  const kinds = kindsFromQuery(query.kinds)
  const range = windowOf(period, now)
  const isLoggedIn = Boolean(auth.value.token)
  const note = nothingToAsk(range, kinds)

  const navigate = (changes: Record<string, string | undefined>) => route(hrefWithQuery(path, query, changes))

  const start = range?.start.toISOString() ?? ''
  const end = range?.end.toISOString() ?? ''
  const kindsParam = kinds.join(',')
  const summary = useQuery({
    enabled: isLoggedIn && note === null,
    placeholderData: keepPreviousData,
    queryFn: () => fetchMediaSummary({ end, kinds: kindsParam, limit: TOP_LIMIT, start }),
    queryKey: ['media-summary', start, end, kindsParam],
  })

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
          stale={summary.isPlaceholderData}
        />
      )}
    </div>
  )
}
