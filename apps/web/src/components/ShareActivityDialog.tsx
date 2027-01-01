/**
 * Passing `post` switches the dialog to edit mode (PATCH); otherwise it shares
 * the activity (POST). Only the metric keys the backend can resolve are offered
 * — unavailable ones are silently dropped server-side, so the same set is safe
 * to show for every activity.
 */
import type { FeedPost, FeedVisibility, MetricType } from '@aurboda/api-spec'

import { feedPostMessageMaxLength } from '@aurboda/api-spec'
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'preact/hooks'

import { initialMentions, mentionCandidates } from '../pages/People/people-view'
import {
  fetchActivityById,
  fetchBucketedMetrics,
  fetchPeople,
  fetchRawLocations,
  PEOPLE_KEY,
  previewShare,
  shareActivity,
  updateFeedPost,
} from '../state/api'
import { useHeldPage } from '../state/page-hold'
import {
  buildShareBody,
  defaultsFromChart,
  initialIncludeExerciseTrends,
  initialIncludeExercises,
  initialSeriesSelection,
  offersExercises,
  previewSelection,
  SERIES_METRICS,
  shareableSummaryOptions,
} from './feed-metrics'
import { formatTagsInput, parseTagsInput } from './hashtags'
import { TagsInput } from './TagsInput'
import { FEED_VISIBILITY_OPTIONS, VisibilitySelector } from './VisibilitySelector'
import './ShareActivityDialog.css'

interface Props {
  activityId: string
  activityTitle?: string
  /** Activity window — when given, the dialog offers only metrics with data in it. */
  activityStart?: Date
  activityEnd?: Date
  /** Metrics currently shown on the activity's chart; mirrored into the defaults. */
  chartMetrics?: string[]
  /**
   * Prefill for the personal message (create mode) — typically the activity's
   * description/comments, shown editable so the user can redact before sharing.
   */
  defaultMessage?: string
  /** When present, edit this existing post instead of sharing anew. */
  post?: FeedPost
  onClose: () => void
  onShared?: (post: FeedPost) => void
}

const toggle = <T extends string>(set: Set<T>, key: T): Set<T> => {
  const next = new Set(set)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  return next
}

/**
 * Which summary/series options to offer for an activity: those whose source
 * metric has data in the given window (e.g. no Distance on a yoga session) or,
 * for distance/calories, whose summary field the shared activity carries (the
 * backend's fallback for Garmin/Strava, which store them only there), plus
 * `keepSummary`/`keepSeries` — metrics the post already shares, always kept
 * so an edit over a narrower window can never silently drop an existing choice.
 * One coarse bucketed fetch; while it loads (or without a window) every option
 * is offered.
 */
// eslint-disable-next-line complexity -- availability gating across summary/series/chart/map
const useShareableMetricOptions = (
  activityId: string,
  activityStart?: Date,
  activityEnd?: Date,
  keepSummary: string[] = [],
  keepSeries: string[] = [],
  keepChart = false,
  keepMap = false,
) => {
  const availabilityQuery = useQuery({
    // The `??` fallbacks never run — `enabled` gates the fetch on both being set.
    enabled: activityStart != null && activityEnd != null,
    queryFn: () =>
      fetchBucketedMetrics(activityStart ?? new Date(), activityEnd ?? new Date(), undefined, '1h'),
    queryKey: ['share-activity-metrics', activityStart?.toISOString(), activityEnd?.toISOString()],
    staleTime: 5 * 60 * 1000,
  })
  // The route map is rendered from actual GPS points, so gate its toggle on real
  // location data — not a distance/speed proxy (a treadmill run has those but no
  // GPS, and would otherwise attach a route.png that 404s).
  const locationsQuery = useQuery({
    enabled: activityStart != null && activityEnd != null,
    queryFn: () => fetchRawLocations(activityStart ?? new Date(), activityEnd ?? new Date()),
    queryKey: ['share-activity-locations', activityStart?.toISOString(), activityEnd?.toISOString()],
    staleTime: 5 * 60 * 1000,
  })
  const hasGps = (locationsQuery.data?.length ?? 0) > 0
  // The post's own activity (never a merged span), whose `data` the backend's
  // distance/calories fallback reads. Shares the activity detail page's cache.
  // Summaries stay all-offered until it settles, so Distance/Calories never
  // blink out between the two fetches.
  const activityQuery = useQuery({
    queryFn: () => fetchActivityById(activityId),
    queryKey: ['entity-detail', 'activity', activityId],
    staleTime: 60_000,
  })

  const present = availabilityQuery.data?.buckets
    ? new Set(availabilityQuery.data.buckets.flatMap((b) => Object.keys(b.metrics)))
    : undefined
  return {
    // The chart renders heart rate (a time-series metric, so presence is exact).
    // `keepChart`/`keepMap` keep an already-attached image toggleable when editing.
    canChart: present ? present.has('heart_rate') || keepChart : true,
    canMap: hasGps || keepMap,
    seriesOptions: present
      ? SERIES_METRICS.filter((m) => present.has(m.key) || keepSeries.includes(m.key))
      : SERIES_METRICS,
    summaryOptions: shareableSummaryOptions(
      activityQuery.isPending ? undefined : present,
      activityQuery.data?.activity.data,
      keepSummary,
    ),
  }
}

// eslint-disable-next-line complexity -- composite share/edit form (metrics, series, images, visibility)
export function ShareActivityDialog({
  activityId,
  activityTitle,
  activityStart,
  activityEnd,
  chartMetrics,
  defaultMessage,
  post,
  onClose,
  onShared,
}: Props) {
  const queryClient = useQueryClient()
  const defaults = defaultsFromChart(chartMetrics)
  const mirroredFromChart = !post && (chartMetrics?.length ?? 0) > 0
  useHeldPage()
  const [summary, setSummary] = useState<Set<string>>(
    () => new Set(post ? post.included_metrics : defaults.summary),
  )
  // Preselect from the post's shared series (edit) or the charted metrics (create),
  // intersected with keys this dialog can represent — keeps the state typed as
  // `Set<MetricType>` without a cast. `initialSeriesSelection` folds a legacy
  // chart-image post into the heart-rate series (one control governs both).
  const [series, setSeries] = useState<Set<MetricType>>(
    () => new Set(post ? initialSeriesSelection(post) : defaults.series),
  )
  const [visibility, setVisibility] = useState<FeedVisibility>(
    post == null || post.visibility === 'participants' ? 'public' : post.visibility,
  )
  const [includeMap, setIncludeMap] = useState(post?.include_map ?? false)
  const [includeExercises, setIncludeExercises] = useState(() => initialIncludeExercises(post))
  const [includeExerciseTrends, setIncludeExerciseTrends] = useState(() => initialIncludeExerciseTrends(post))
  const [message, setMessage] = useState(post ? (post.message ?? '') : (defaultMessage ?? ''))
  // Prefilled with the post's tags (edit) or the automatic ones the preview reports
  // (create); sent only once the user changes them, so untouched they stay automatic.
  const [tagsText, setTagsText] = useState(post ? formatTagsInput(post.tags) : '')
  const [tagsEdited, setTagsEdited] = useState(false)
  const explicitTags = tagsEdited ? parseTagsInput(tagsText) : undefined
  const { summaryOptions, seriesOptions, canChart, canMap } = useShareableMetricOptions(
    activityId,
    activityStart,
    activityEnd,
    post?.included_metrics,
    // Offer the heart-rate series on an edit whenever the post shares it in either
    // format, so the unified control is always toggleable (never stuck checked).
    post ? initialSeriesSelection(post) : undefined,
    post?.include_chart,
    post?.include_map,
  )
  // The series fieldset also renders for activities with only non-HR series (e.g.
  // speed/power, no heart rate); only mention the chart image when heart rate is
  // actually offered as a control here.
  const offersHeartRate = seriesOptions.some((m) => m.key === 'heart_rate')

  // Only people linked to the activity who have a fediverse handle can be mentioned. A new share
  // starts with every switch off; an edit shows whom the post mentions.
  const activityPeople = useQuery({
    queryFn: () => fetchActivityById(activityId),
    queryKey: ['entity-detail', 'activity', activityId],
    select: (result) => result.activity.people,
    staleTime: 60_000,
  }).data
  const peopleQuery = useQuery({
    enabled: (activityPeople?.length ?? 0) > 0,
    queryFn: () => fetchPeople({ archived: true }),
    queryKey: [...PEOPLE_KEY, { archived: true }],
    staleTime: 60_000,
  })
  const candidates = mentionCandidates(activityPeople, peopleQuery.data?.people ?? [])
  const [mentionChoice, setMentionChoice] = useState<string[] | undefined>(undefined)
  const mentioned = mentionChoice ?? initialMentions(candidates, post?.mentions, post != null)
  const toggleMention = (personId: string, on: boolean) =>
    setMentionChoice(on ? [...mentioned, personId] : mentioned.filter((id) => id !== personId))

  // Whether the session has exercises comes from the preview (resolved over the
  // merged session, where a Garmin row's sets live on its Gravl twin); the last
  // answer is kept so the toggle doesn't blink while the next preview loads.
  const [previewHasExercises, setPreviewHasExercises] = useState<boolean | undefined>(undefined)
  const canExercises = offersExercises(previewHasExercises, post)

  const currentBody = () => ({
    ...buildShareBody({
      canChart,
      canExercises,
      canMap,
      includeExerciseTrends,
      includeExercises,
      includeMap,
      message,
      series,
      seriesOptions,
      summary,
      summaryOptions,
      visibility,
    }),
    ...(explicitTags === undefined ? {} : { tags: explicitTags }),
    // An edit keeps the post's mentions unless a switch was touched; a share sends whom it mentions.
    ...(post
      ? mentionChoice === undefined
        ? {}
        : { mention_people: mentionChoice }
      : { mention_people: mentioned }),
  })

  // Live preview: the server resolves the EXACT federated content for
  // the current selection (same code path as delivery), debounced so typing in
  // the message doesn't fire a request per keystroke. Keyed on only what the
  // preview renders, and the last answer stays up while the next one loads.
  const [debouncedKey, setDebouncedKey] = useState('')
  // An edit previews with the post's own tags until they are changed.
  const previewKey = JSON.stringify(
    previewSelection(
      {
        ...currentBody(),
        ...(post && explicitTags === undefined ? { tags: post.tags } : {}),
        mention_people: mentioned,
      },
      includeExercises,
      includeExerciseTrends,
    ),
  )
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedKey(previewKey), 400)
    return () => clearTimeout(timer)
  }, [previewKey])
  const previewQuery = useQuery({
    enabled: debouncedKey !== '',
    placeholderData: keepPreviousData,
    queryFn: () => previewShare(activityId, JSON.parse(debouncedKey)),
    queryKey: ['share-preview', activityId, debouncedKey],
    staleTime: 60_000,
  })
  const previewContent = previewQuery.data?.content
  const hasExercises = previewQuery.data?.has_exercises
  const previewTags = previewQuery.data?.tags
  useEffect(() => {
    if (!post && !tagsEdited && previewTags) setTagsText(formatTagsInput(previewTags))
  }, [previewTags?.join(' ')])
  useEffect(() => {
    if (hasExercises !== undefined) setPreviewHasExercises(hasExercises)
  }, [hasExercises])

  const mutation = useMutation({
    mutationFn: () => {
      const body = currentBody()
      return post ? updateFeedPost(post.id, body) : shareActivity(activityId, body)
    },
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['feed'] })
      onShared?.(result)
      onClose()
    },
  })

  const previewImages = [
    ...(canMap && includeMap ? ['the route-map image'] : []),
    ...(canChart && series.has('heart_rate') ? ['the heart-rate chart image'] : []),
  ]

  return (
    <div class="share-dialog-backdrop" onClick={onClose}>
      <div class="share-dialog" onClick={(e) => e.stopPropagation()}>
        <div class="share-dialog-header">
          <h2>{post ? 'Edit shared post' : 'Share to feed'}</h2>
          <button type="button" class="share-dialog-close" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>

        <p class="share-dialog-subtitle">
          {post ? 'Editing' : 'Publish'} <strong>{activityTitle || 'this activity'}</strong>
          {post ? ' — followers get an update.' : ' to your federated feed.'}
        </p>

        <fieldset class="share-dialog-group">
          <legend>Message</legend>
          <p class="share-dialog-note">
            {!post && defaultMessage
              ? 'Prefilled from the activity’s description — edit freely; empty shares no text.'
              : 'Optional text shown at the top of the post.'}
          </p>
          <textarea
            class="share-dialog-message"
            rows={3}
            maxLength={feedPostMessageMaxLength}
            value={message}
            onInput={(e) => setMessage((e.target as HTMLTextAreaElement).value)}
            placeholder="Say something about this activity…"
          />
        </fieldset>

        <fieldset class="share-dialog-group">
          <legend>Summary metrics</legend>
          <div class="share-dialog-options">
            {summaryOptions.map(({ key, label }) => (
              <label key={key} class="share-dialog-checkbox">
                <input
                  type="checkbox"
                  checked={summary.has(key)}
                  onChange={() => setSummary((s) => toggle(s, key))}
                />
                {label}
              </label>
            ))}
          </div>
        </fieldset>

        {seriesOptions.length > 0 && (
          <fieldset class="share-dialog-group">
            <legend>Share full time-series</legend>
            <p class="share-dialog-note">
              {mirroredFromChart
                ? 'Higher resolution — more revealing than a summary. Pre-checked to match the activity chart; uncheck any you would rather not share.'
                : 'Higher resolution — more revealing than a summary. Off by default.'}
              {offersHeartRate && ' Heart rate is also shared as a chart image.'}
            </p>
            <div class="share-dialog-options">
              {seriesOptions.map(({ key, label }) => (
                <label key={key} class="share-dialog-checkbox">
                  <input
                    type="checkbox"
                    checked={series.has(key)}
                    onChange={() => setSeries((s) => toggle(s, key))}
                  />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
        )}

        {canExercises && (
          <fieldset class="share-dialog-group">
            <legend>Exercises</legend>
            <div class="share-dialog-options">
              <label class="share-dialog-checkbox">
                <input
                  type="checkbox"
                  checked={includeExercises}
                  onChange={(e) => setIncludeExercises((e.target as HTMLInputElement).checked)}
                />
                Exercises (sets, e1RM, volume)
              </label>
              <label class="share-dialog-checkbox">
                <input
                  type="checkbox"
                  checked={includeExerciseTrends}
                  disabled={!includeExercises}
                  onChange={(e) => setIncludeExerciseTrends((e.target as HTMLInputElement).checked)}
                />
                Trend per exercise (e1RM, volume)
              </label>
            </div>
          </fieldset>
        )}

        {canMap && (
          <fieldset class="share-dialog-group">
            <legend>Images</legend>
            <div class="share-dialog-options">
              <label class="share-dialog-checkbox">
                <input
                  type="checkbox"
                  checked={includeMap}
                  onChange={(e) => setIncludeMap((e.target as HTMLInputElement).checked)}
                />
                Route map
              </label>
            </div>
          </fieldset>
        )}

        {candidates.length > 0 && (
          <fieldset class="share-dialog-group">
            <legend>Mention</legend>
            <div class="share-dialog-options">
              {candidates.map((candidate) => (
                <label key={candidate.id} class="share-dialog-checkbox">
                  <input
                    type="checkbox"
                    role="switch"
                    checked={mentioned.includes(candidate.id)}
                    onChange={(e) => toggleMention(candidate.id, (e.target as HTMLInputElement).checked)}
                  />
                  Mention {candidate.handle}
                </label>
              ))}
            </div>
            <p class="share-dialog-note">A mention is public: it names them in the post and notifies them.</p>
          </fieldset>
        )}

        <TagsInput
          value={tagsText}
          onInput={(value) => {
            setTagsText(value)
            setTagsEdited(true)
          }}
        />

        <VisibilitySelector
          name="feed-visibility"
          options={FEED_VISIBILITY_OPTIONS}
          value={visibility}
          onChange={setVisibility}
        />

        <fieldset class="share-dialog-group">
          <legend>Preview</legend>
          <p class="share-dialog-note">
            Exactly what a follower on Mastodon sees
            {previewImages.length > 0 ? ` — plus ${previewImages.join(' and ')}` : ''}.
          </p>
          {previewContent ? (
            // Server-built, HTML-escaped content of the user's OWN data — the
            // same trusted string the owner feed card renders.
            <div class="share-dialog-preview" dangerouslySetInnerHTML={{ __html: previewContent }} />
          ) : (
            <p class="share-dialog-note">{previewQuery.isError ? 'Preview unavailable.' : 'Loading…'}</p>
          )}
        </fieldset>

        {mutation.error && (
          <p class="share-dialog-error">
            {mutation.error instanceof Error ? mutation.error.message : 'Failed to share'}
          </p>
        )}

        <div class="share-dialog-actions">
          <button type="button" class="btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            class="btn-primary"
            disabled={mutation.isPending || !summaryOptions.some((m) => summary.has(m.key))}
            onClick={() => mutation.mutate()}
          >
            {mutation.isPending ? (post ? 'Saving…' : 'Sharing…') : post ? 'Save changes' : 'Share'}
          </button>
        </div>
      </div>
    </div>
  )
}
