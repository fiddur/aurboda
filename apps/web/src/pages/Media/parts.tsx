import type { MediaSummary } from '@aurboda/api-spec'
import type { ComponentChildren } from 'preact'

import { format } from 'date-fns'
import { useState } from 'preact/hooks'

import {
  axisLabelIndexes,
  barPercent,
  BUCKET_HEADINGS,
  bucketAxisLabel,
  bucketLabel,
  playsText,
} from './mediaView'
import '../../components/sessions/sessions.css'

const SHOWN_ROWS = 10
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

interface TopListProps<T> {
  title: string
  nameHeader: string
  rows: T[]
  withTracks: boolean
  rowKey: (row: T) => string
  name: (row: T) => ComponentChildren
}

export const TopList = <T extends { plays: number; last_played: string; tracks?: number }>({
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
