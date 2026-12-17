import type { MediaSummary } from '@aurboda/api-spec'
import type { ComponentChildren } from 'preact'

import { useQuery } from '@tanstack/react-query'
import { format } from 'date-fns'
import { useRef, useState } from 'preact/hooks'

import { fetchUserSettings } from '../../state/api'
import { auth } from '../../state/auth'
import { browserTimezone } from '../../utils/browserTimezone'
import {
  axisLabelIndexes,
  barPercent,
  BUCKET_HEADINGS,
  bucketAxisLabel,
  bucketLabel,
  type FetchLimitState,
  fetchLimitFor,
  listFooter,
  MEDIA_FIRST_ROWS,
  nextFetchLimit,
  nextShown,
  playsText,
  previousFetchLimit,
} from './mediaView'
import { summaryZone } from './mediaZone'
import '../../components/sessions/sessions.css'

const ALL_AXIS_LABELS_UP_TO = 12

export const Stat = ({ value, label, note }: { value: number | string; label: string; note?: string }) => (
  <div class="stat-card">
    <div class="stat-value">{typeof value === 'number' ? value.toLocaleString() : value}</div>
    <div class="stat-label">{label}</div>
    {note && <div class="stat-trend">{note}</div>}
  </div>
)

export const PlaysOverTime = ({
  summary,
  heading,
  note,
}: {
  summary: MediaSummary
  heading?: string
  note?: string
}) => {
  const { buckets, bucket } = summary
  if (buckets.length === 0) return null
  const max = Math.max(...buckets.map((b) => b.plays))
  const labelled = new Set(
    axisLabelIndexes(
      buckets.length,
      buckets.length <= ALL_AXIS_LABELS_UP_TO ? ALL_AXIS_LABELS_UP_TO : undefined,
    ),
  )
  return (
    <section class="media-section">
      <h2>{heading ?? BUCKET_HEADINGS[bucket]}</h2>
      {note && <p class="media-section-note">{note}</p>}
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

export const PlaysCell = ({ plays, max }: { plays: number; max: number }) => (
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

/**
 * The zone the page counts its days in, the one the summary buckets in; the browser's until the
 * settings answer (`ready`), and when they fail.
 */
export const useSummaryZone = (): { zone: string; ready: boolean } => {
  const settings = useQuery({
    enabled: Boolean(auth.value.token),
    queryFn: fetchUserSettings,
    queryKey: ['userSettings'],
    staleTime: 5 * 60 * 1000,
  })
  if (settings.isSuccess) return { ready: true, zone: summaryZone(settings.data.tz) }
  return { ready: settings.isError, zone: browserTimezone() ?? 'UTC' }
}

/** The length the top lists are fetched with, back to the shortest whenever `viewKey` changes. */
export const useFetchLimit = (viewKey: string) => {
  const state = useRef<FetchLimitState | null>(null)
  const [, rerender] = useState(0)
  state.current = fetchLimitFor(state.current, viewKey)
  const { limit } = state.current
  const raise = () => {
    const next = nextFetchLimit(limit)
    if (next === null) return
    state.current = { key: viewKey, limit: next }
    rerender((n) => n + 1)
  }
  return { limit, raise }
}

/**
 * Whether the data on screen is a placeholder from another view (period, kinds), not just a shorter
 * list of this one: only then is the content dimmed.
 */
export const usePlaceholderView = (
  viewKey: string,
  result: { data: unknown; isPlaceholderData: boolean },
): { otherView: boolean; longerListLoading: boolean } => {
  const settledKey = useRef<string | null>(null)
  if (result.data !== undefined && !result.isPlaceholderData) settledKey.current = viewKey
  const sameView = settledKey.current === viewKey
  return {
    longerListLoading: result.isPlaceholderData && sameView,
    otherView: result.isPlaceholderData && !sameView,
  }
}

/** `loading`: this list asked for a longer one and waits for it; `busy`: some longer list is loading. */
export const ListFooter = ({
  text,
  more,
  loading,
  busy,
  onMore,
}: {
  text: string | null
  more: boolean
  loading: boolean
  busy: boolean
  onMore: () => void
}) =>
  text === null && !more && !loading ? null : (
    <div class="media-list-footer">
      {text !== null && <span class="media-list-count">{text}</span>}
      {(more || loading) && (
        <button type="button" class="session-more" disabled={busy || loading} onClick={onMore}>
          {loading ? 'Loading…' : 'Show more'}
        </button>
      )}
    </div>
  )

export interface MoreLists {
  fetchLimit: number
  onNeedMore: () => void
  loadingMore: boolean
}

interface TopListProps<T> extends MoreLists {
  title: string
  nameHeader: string
  rows: T[]
  withTracks: boolean
  rowKey: (row: T) => string
  name: (row: T) => ComponentChildren
  total: number
}

export const TopList = <T extends { plays: number; last_played: string; tracks?: number }>({
  title,
  nameHeader,
  rows,
  withTracks,
  rowKey,
  name,
  total,
  fetchLimit,
  onNeedMore,
  loadingMore,
}: TopListProps<T>) => {
  const [shown, setShown] = useState(MEDIA_FIRST_ROWS)
  const [askedFor, setAskedFor] = useState<number | null>(null)
  if (rows.length === 0) return null
  const rowsLimit = loadingMore ? previousFetchLimit(fetchLimit) : fetchLimit
  const footer = listFooter({ fetchLimit: rowsLimit, loaded: rows.length, shown, total })
  const showMore = () => {
    const next = nextShown(shown)
    setShown(next)
    if (next > rows.length && rows.length >= rowsLimit && !loadingMore) {
      setAskedFor(nextFetchLimit(fetchLimit))
      onNeedMore()
    }
  }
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
            {rows.slice(0, shown).map((row, i) => (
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
      <ListFooter
        text={footer.text}
        more={footer.more}
        loading={loadingMore && askedFor === fetchLimit}
        busy={loadingMore}
        onMore={showMore}
      />
    </section>
  )
}

export const NameWithArtist = ({
  name,
  artist,
  artistHref,
}: {
  name: string
  artist: string
  artistHref?: string
}) => (
  <>
    <span class="media-name-main">{name}</span>
    {artist &&
      (artistHref ? (
        <a class="media-name-artist" href={artistHref}>
          {artist}
        </a>
      ) : (
        <span class="media-name-artist">{artist}</span>
      ))}
  </>
)
