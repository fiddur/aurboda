import { timerSummary } from '@aurboda/api-spec'
import { useQuery } from '@tanstack/react-query'
import { useLocation } from 'preact-iso'

import { activityTypeHref } from '../../components/activity-type-tab'
import { RUNNING_QUERY_KEY } from '../../components/RunningActivities/runningModel'
import { timerRunner } from '../../components/TimerPlayer/runner'
import { resumableTimer } from '../../components/TimerPlayer/timerLabels'
import { ActiveTimerPlayer } from '../../components/TimerPlayer/TimerPlayer'
import { type ActivityTypeDefinition, fetchRunningActivities } from '../../state/api'

/** Starts the type's timers with sounds, and holds the live player while one runs. */
export function StartTimersSection({ name, typeDef }: { name: string; typeDef: ActivityTypeDefinition }) {
  const { query } = useLocation()
  const timers = typeDef.timers ?? []
  const run = timerRunner.run.value
  const { data: running = [] } = useQuery({
    queryFn: fetchRunningActivities,
    queryKey: [...RUNNING_QUERY_KEY],
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  })
  const paused = running
    .filter((a) => a.activity_type === name)
    .flatMap((a) => {
      const timer = resumableTimer(a, [typeDef], run?.activity_id)
      return timer && a.id ? [{ id: a.id, start: a.start_time, timer }] : []
    })[0]
  const playing = run?.activity_type === name

  if (timers.length === 0 && !playing) return null

  return (
    <section class="activity-type-meta-section timers-section">
      <div class="activity-type-meta-section-header">
        <h2>Timers</h2>
        <a href={activityTypeHref(name, { embed: query.embed, tab: 'settings' })}>Edit timers</a>
      </div>
      {playing && <ActiveTimerPlayer label={run.timer.name ?? timerSummary(run.timer)} />}
      {!run && paused && (
        <p class="timers-paused">
          A timer of this type is running with its sounds paused.{' '}
          <button
            type="button"
            class="btn-secondary"
            onClick={() =>
              timerRunner.resume({
                activity_id: paused.id,
                activity_type: name,
                start_time: paused.start,
                timer: paused.timer,
              })
            }
          >
            Resume sounds
          </button>
        </p>
      )}
      {timers.length > 0 && (
        <ul class="timers-list">
          {timers.map((timer) => (
            <li key={timer.id}>
              <span class="timers-list-label">{timerSummary(timer)}</span>
              <span class="timers-list-actions">
                <button
                  type="button"
                  class="btn-primary"
                  disabled={run !== null}
                  onClick={() => timerRunner.start({ activity_type: name, timer })}
                >
                  Start
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
