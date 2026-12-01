/**
 * Split into a presentational `GoalProgressView` and a fetching container.
 */

import type { GoalProgressConfig, GoalProgressData, GoalStreakEntry } from '@aurboda/api-spec'

import { useQuery } from '@tanstack/react-query'

import { fetchGoalsProgress, fetchGoalStreaks } from '../../state/api'
import { GoalProgressBar } from '../GoalProgressBar'
import { GoalStreakBar } from '../GoalStreakBar'

interface GoalProgressViewProps {
  config: GoalProgressConfig
  data: GoalProgressData | null
  /** Only the signed-in card passes these; a shared dashboard shows no streaks. */
  streaks?: GoalStreakEntry[]
}

export function GoalProgressView({ config, data, streaks }: GoalProgressViewProps) {
  const goals = data?.goals ?? []

  if (goals.length === 0) {
    return (
      <div class="goal-progress-widget">
        <h4>Goals</h4>
        <div class="goal-progress-widget-empty">
          No goals configured.{' '}
          <a href="/goals" class="goal-progress-widget-link">
            Set up goals
          </a>
        </div>
      </div>
    )
  }

  return (
    <div class="goal-progress-widget">
      <h4>Goals</h4>
      <div class="goal-progress-widget-list">
        {goals.map((goal) =>
          streaks ? (
            <GoalStreakBar
              key={goal.id}
              goal={goal}
              compact={config.compact}
              completedDays={streaks.find((s) => s.id === goal.id)?.completed_days}
            />
          ) : (
            <GoalProgressBar key={goal.id} goal={goal} compact={config.compact} />
          ),
        )}
      </div>
    </div>
  )
}

interface GoalProgressWidgetProps {
  config: GoalProgressConfig
}

export function GoalProgressWidget({ config }: GoalProgressWidgetProps) {
  const goalsQuery = useQuery({
    queryFn: fetchGoalsProgress,
    queryKey: ['goalsProgress'],
    staleTime: 5 * 60 * 1000,
  })

  const streaksQuery = useQuery({
    queryFn: fetchGoalStreaks,
    queryKey: ['goalStreaks'],
    refetchInterval: 5 * 60_000,
    staleTime: 5 * 60_000,
  })

  if (goalsQuery.isLoading) {
    return (
      <div class="goal-progress-widget">
        <h4>Goals</h4>
        <div class="goal-progress-widget-loading">Loading goals...</div>
      </div>
    )
  }

  if (goalsQuery.isError || !goalsQuery.data) {
    return (
      <div class="goal-progress-widget">
        <h4>Goals</h4>
        <div class="goal-progress-widget-empty">Unable to load goals</div>
      </div>
    )
  }

  return (
    <GoalProgressView config={config} data={{ goals: goalsQuery.data }} streaks={streaksQuery.data ?? []} />
  )
}
