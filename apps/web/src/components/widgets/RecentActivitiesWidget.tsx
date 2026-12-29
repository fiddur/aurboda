import type { RecentActivitiesData, RecentActivity } from '@aurboda/api-spec'

import { useQuery } from '@tanstack/react-query'

import { fetchRecentActivities } from '../../state/api'
import { browserTz } from '../../state/api/client'
import { DURATION_ACTIVITY_COLORS, DURATION_ACTIVITY_DEFAULT_COLOR } from '../../theme'
import { isEmoji, isIconPath, isUrl } from '../../utils/emojiLookup'
import { LogActivityLink } from '../LogActivityLink'
import {
  emptyMessage,
  fallbackGlyph,
  listsToday,
  recentActivitiesQuery,
  type RecentActivitiesCardConfig,
  recentActivitiesTitle,
  rowFigures,
  rowLabel,
  rowWhen,
} from './recentActivities'
import './RecentActivitiesWidget.css'

function RecentActivitiesFallback({ activity }: { activity: RecentActivity }) {
  const glyph = fallbackGlyph(activity)
  return <span class={isEmoji(glyph) ? 'recent-activities-emoji' : 'recent-activities-initial'}>{glyph}</span>
}

function Badge({ activity }: { activity: RecentActivity }) {
  const color =
    activity.color ?? DURATION_ACTIVITY_COLORS[activity.activity_type] ?? DURATION_ACTIVITY_DEFAULT_COLOR
  const { icon } = activity
  const glyph =
    icon && isEmoji(icon) ? (
      <span class="recent-activities-emoji">{icon}</span>
    ) : icon && (isUrl(icon) || isIconPath(icon)) ? (
      <img src={icon} alt="" width={18} height={18} />
    ) : (
      <RecentActivitiesFallback activity={activity} />
    )
  return (
    <span class="recent-activities-badge" style={{ background: color }} aria-hidden="true">
      {glyph}
    </span>
  )
}

function Row({ activity, now, tz }: { activity: RecentActivity; now: Date; tz: string }) {
  const figures = rowFigures(activity)
  const content = (
    <>
      <Badge activity={activity} />
      <span class="recent-activities-text">
        <span class="recent-activities-label">{rowLabel(activity)}</span>
        {figures && <span class="recent-activities-figures">{figures}</span>}
      </span>
      <time class="recent-activities-when" dateTime={activity.start_time}>
        {rowWhen(activity, now, tz)}
      </time>
    </>
  )
  return (
    <li>
      {activity.id ? (
        <a class="recent-activities-row" href={`/detail/activity/${encodeURIComponent(activity.id)}`}>
          {content}
        </a>
      ) : (
        <div class="recent-activities-row">{content}</div>
      )}
    </li>
  )
}

interface RecentActivitiesViewProps {
  config: RecentActivitiesCardConfig
  data: RecentActivitiesData | null
  loading?: boolean
  /** A period dashboard: the card lists the latest activities inside the period. */
  period?: boolean
  note?: string
  /** The owner's rolling card for today offers to log an activity. */
  canLog?: boolean
}

const Body = ({
  config,
  data,
  loading,
  period,
}: Required<Pick<RecentActivitiesViewProps, 'loading' | 'period'>> &
  Pick<RecentActivitiesViewProps, 'config' | 'data'>) => {
  if (loading) return <div class="chart-loading">Loading...</div>
  if (!data) return <div class="no-data">No data</div>
  if (data.activities.length === 0) {
    return <div class="no-data">{emptyMessage(config, period)}</div>
  }
  const now = new Date()
  return (
    <ul class="recent-activities-list">
      {data.activities.map((a, i) => (
        <Row key={a.id ?? `${a.start_time}-${i}`} activity={a} now={now} tz={data.tz} />
      ))}
    </ul>
  )
}

export function RecentActivitiesView({
  config,
  data,
  loading = false,
  period = false,
  note,
  canLog = false,
}: RecentActivitiesViewProps) {
  return (
    <div class="chart-widget recent-activities">
      <div class="chart-widget-header">
        <h4>{recentActivitiesTitle(config, period)}</h4>
        {canLog && <LogActivityLink />}
      </div>
      {note && <p class="recent-activities-note">{note}</p>}
      <Body config={config} data={data} loading={loading} period={period} />
    </div>
  )
}

export function RecentActivitiesWidget({
  config,
  isEditing = false,
  note,
}: {
  config: RecentActivitiesCardConfig
  /** The board is being arranged: the card offers no logging then. */
  isEditing?: boolean
  note?: string
}) {
  const params = recentActivitiesQuery(config, browserTz)
  const query = useQuery({
    queryFn: () => fetchRecentActivities(params),
    queryKey: [
      'recent-activities',
      params.limit,
      params.window,
      params.types,
      params.exclude_types,
      params.lookback_days,
      params.manual_only,
      params.tz,
    ],
    staleTime: 60 * 1000,
  })

  return (
    <RecentActivitiesView
      config={config}
      data={query.data ?? null}
      loading={query.isLoading}
      note={note}
      canLog={!isEditing && listsToday(config)}
    />
  )
}
