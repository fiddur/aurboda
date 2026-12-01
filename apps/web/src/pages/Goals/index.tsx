import { useQuery } from '@tanstack/react-query'
import { useLocation } from 'preact-iso'
import { useEffect, useState } from 'preact/hooks'

import { type GoalHistoryRange, goalsUrl, parseRange } from '../../components/goal-history-range'
import { goalLabel } from '../../components/goalFormat'
import { GoalHistoryPanel } from '../../components/GoalHistoryPanel'
import { goalFromQuery } from '../../components/goalPrefill'
import { GoalsSettings } from '../../components/GoalsSettings'
import { GoalStreakBar } from '../../components/GoalStreakBar'
import { fetchGoalsProgress, fetchGoalStreaks, fetchUserSettings, type Goal } from '../../state/api'
import { auth } from '../../state/auth'
import { newId } from '../../utils/uuid'
import './style.css'

type WindowedGoal = Exclude<Goal, { goal_type: 'trend' }>

const isWindowed = (goal: Goal): goal is WindowedGoal => goal.goal_type !== 'trend'

// eslint-disable-next-line complexity -- loading, empty and listing states
export function Goals() {
  const isLoggedIn = auth.value.token
  const { query, route } = useLocation()
  const openGoalId = query.history
  const range = parseRange(query.range)
  const embed = query.embed === '1'
  const [initialGoal] = useState(() => goalFromQuery(query, query.new ? newId() : ''))

  useEffect(() => {
    if (query.new) route(goalsUrl({ embed, range }), true)
  }, [])

  const toggleGoal = (id: string) =>
    route(goalsUrl({ embed, history: id === openGoalId ? undefined : id, range }))
  const changeRange = (r: GoalHistoryRange) => route(goalsUrl({ embed, history: openGoalId, range: r }), true)

  const { data: userSettings, isLoading: settingsLoading } = useQuery({
    enabled: !!isLoggedIn,
    queryFn: fetchUserSettings,
    queryKey: ['userSettings'],
  })

  const { data: goalsProgress, isLoading: progressLoading } = useQuery({
    enabled: !!isLoggedIn && !!userSettings?.goals?.length,
    queryFn: fetchGoalsProgress,
    queryKey: ['goalsProgress'],
    refetchInterval: 60000, // Refresh every minute
  })

  const { data: goalStreaks } = useQuery({
    enabled: !!isLoggedIn && !!userSettings?.goals?.length,
    queryFn: fetchGoalStreaks,
    queryKey: ['goalStreaks'],
    refetchInterval: 5 * 60_000,
    staleTime: 5 * 60_000,
  })

  if (!isLoggedIn) {
    return (
      <div class="page page--full goals-page">
        <h1>Goals</h1>
        <p>Please log in to view your goals.</p>
      </div>
    )
  }

  if (settingsLoading || progressLoading) {
    return (
      <div class="page page--full goals-page">
        <h1>Goals</h1>
        <p class="loading">Loading...</p>
      </div>
    )
  }

  const goals = userSettings?.goals ?? []

  if (goals.length === 0) {
    return (
      <div class="page page--full goals-page">
        <h1>Goals</h1>
        <GoalsSettings goals={goals} initialGoal={initialGoal} />
      </div>
    )
  }

  const progressMap = new Map(goalsProgress?.map((p) => [p.id, p]) ?? [])
  const completedDays = new Map(goalStreaks?.map((s) => [s.id, s.completed_days]) ?? [])

  const windowedGoals = goals.filter(isWindowed)
  const firstWindow = windowedGoals[0]?.window
  const allSameWindow = firstWindow !== undefined && windowedGoals.every((g) => g.window === firstWindow)

  return (
    <div class="page page--full goals-page">
      <h1>Goals</h1>

      <div class="goals-list">
        {goals.map((goal) => {
          const progress = progressMap.get(goal.id)
          if (!progress) {
            // Fallback if progress not yet loaded
            return (
              <div key={goal.id} class="goal-progress loading">
                <div class="goal-header">
                  <span class="goal-label">{goalLabel(goal)}</span>
                </div>
                <div class="progress-container">
                  <div class="progress-bar loading" style={{ width: '0%' }} />
                </div>
              </div>
            )
          }
          const isOpen = goal.id === openGoalId
          return (
            <div key={goal.id}>
              <div
                class="goal-card"
                role="button"
                tabIndex={0}
                aria-expanded={isOpen}
                onClick={() => toggleGoal(goal.id)}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter' && e.key !== ' ') return
                  e.preventDefault()
                  toggleGoal(goal.id)
                }}
              >
                <GoalStreakBar
                  goal={progress}
                  completedDays={completedDays.get(goal.id)}
                  showWindow={!allSameWindow}
                />
              </div>
              {isOpen && <GoalHistoryPanel goal={goal} range={range} onRangeChange={changeRange} />}
            </div>
          )
        })}
      </div>

      <p class="goals-footer">
        {allSameWindow ? (
          <>Rolling {firstWindow} window from today.</>
        ) : windowedGoals.length > 0 ? (
          <>Rolling windows from today.</>
        ) : null}
      </p>

      <GoalsSettings goals={goals} initialGoal={initialGoal} />
    </div>
  )
}
