import type { GoalStreak } from '@aurboda/api-spec'

import type { GoalProgress } from '../state/api'

import { goalCloseness, goalFormat, isGoalKeptAtZero } from './goalFormat'
import { type StreakLine, streakLine } from './goalStreak'
import './GoalProgressBar.css'

interface GoalProgressBarProps {
  goal: GoalProgress
  showWindow?: boolean
  compact?: boolean
  streak?: GoalStreak
  best?: number
}

const GoalValue = ({ kept, text }: { kept: boolean; text: string }) =>
  kept ? (
    <span class="goal-value kept" title="Goal kept" aria-label={`Goal kept: ${text}`}>
      ★ {text}
    </span>
  ) : (
    <span class="goal-value">{text}</span>
  )

const GoalStreakText = ({ line }: { line: StreakLine }) => (
  <span class={`goal-streak ${line.tone}`}>
    <span class="goal-streak-dot" aria-hidden="true" />
    <span class="goal-streak-lead">{line.lead}</span>
    {line.rest && <span class="goal-streak-rest">{line.rest}</span>}
  </span>
)

interface GoalTargetsProps {
  min?: number
  max?: number
  format: (value: number) => string
  line?: StreakLine
}

const GoalTargets = ({ min, max, format, line }: GoalTargetsProps) => (
  <>
    <div class="goal-targets">
      {min != null && <span class="target-label">Min: {format(min)}</span>}
      {max != null && <span class="target-label">Max: {format(max)}</span>}
      {line && <GoalStreakText line={line} />}
    </div>
    {line?.best && <div class="goal-streak-best">{line.best}</div>}
  </>
)

const visibleLine = (
  goal: GoalProgress,
  streak: GoalStreak | undefined,
  best: number | undefined,
  compact: boolean | undefined,
): StreakLine | undefined => {
  if (!streak || (compact && streak.state !== 'open')) return undefined
  return streakLine(goal, streak, compact ? undefined : best)
}

export function GoalProgressBar({ goal, showWindow, compact, streak, best }: GoalProgressBarProps) {
  const { current, max, min } = goal

  const { format, label, losingTomorrow, windowLabel } = goalFormat(goal)
  const losingText = compact ? '' : losingTomorrow

  const target = max ?? min ?? 1
  const progressPercent = (current / target) * 100
  const minPercent = min && max ? (min / max) * 100 : 100
  const overflow = progressPercent > 100 ? progressPercent - 100 : 0
  const cappedProgress = Math.min(progressPercent, 100)

  const closeness = goalCloseness(goal)

  const getBarColor = () => {
    if (closeness !== undefined) return 'below-min'
    if (max != null) return current > max ? 'over-max' : 'in-range'
    return min != null ? 'met' : 'neutral'
  }

  const barColor = getBarColor()
  const line = visibleLine(goal, streak, best, compact)

  return (
    <div class="goal-progress">
      <div class="goal-header">
        <span class="goal-label">
          {label}
          {showWindow && <span class="goal-window"> ({windowLabel})</span>}
        </span>
        {losingText && <span class="losing-tomorrow">({losingText} tomorrow)</span>}
        <GoalValue kept={isGoalKeptAtZero(goal)} text={format(current)} />
      </div>

      <div class="progress-container">
        <div
          class={`progress-bar ${barColor}`}
          style={{ '--goal-closeness': closeness, width: `${cappedProgress}%` }}
        />
        {min && max && <div class="min-marker" style={{ left: `${minPercent}%` }} />}
      </div>

      {overflow > 0 && (
        <div class="progress-container overflow">
          <div
            class={`progress-bar ${barColor}`}
            style={{ '--goal-closeness': closeness, width: `${Math.min(overflow, 100)}%` }}
          />
        </div>
      )}

      <GoalTargets min={min} max={max} format={format} line={line} />
    </div>
  )
}
