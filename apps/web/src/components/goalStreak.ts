import type { GoalLongestStreak, GoalProgress, GoalStreak } from '@aurboda/api-spec'

import { formatMeasure } from '../utils/measures'
import { goalFormat } from './goalFormat'

export interface StreakLine {
  tone: 'open' | 'locked'
  lead: string
  rest?: string
  best?: string
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

const article = (n: number): string => (n === 8 || n === 11 || n === 18 || (n >= 80 && n <= 89) ? 'an' : 'a')

/** What `amount` more of the goal reads as, rounded up so that doing it is enough. */
export const moreText = (progress: GoalProgress, amount: number): string => {
  if (progress.goal_type === 'measure') return `${formatMeasure(progress.measure, Math.ceil(amount))} more`
  if (progress.goal_type === 'trend') return `${Math.ceil(amount).toLocaleString()} more`
  switch (progress.unit) {
    case 'sec': {
      const minutes = Math.ceil(amount / 60)
      if (minutes < 60) return `${minutes} more ${minutes === 1 ? 'minute' : 'minutes'}`
      return `${Math.floor(minutes / 60)}h ${minutes % 60}m more`
    }
    case 'count':
      return `${Math.ceil(amount).toLocaleString()} more${progress.metric === 'steps' ? ' steps' : ''}`
    case 'm':
      return `${(Math.ceil(amount / 100) / 10).toFixed(1)} km more`
    default:
      return `${Math.ceil(amount).toLocaleString()} ${progress.unit} more`
  }
}

const isMaxMeasure = (progress: GoalProgress): boolean =>
  progress.goal_type === 'measure' && progress.aggregation === 'max'

const openLead = (progress: GoalProgress, streak: GoalStreak, longest: boolean): string => {
  const target = `for ${article(streak.days)} ${streak.days}-day streak${longest ? ', your longest yet' : ''}`
  if (streak.needed_today !== undefined) return `${moreText(progress, streak.needed_today)} today ${target}`
  if (isMaxMeasure(progress) && progress.min !== undefined) {
    return `Reach ${goalFormat(progress).format(progress.min)} today ${target}`
  }
  return `Back on target today ${target}`
}

const tomorrowText = (progress: GoalProgress, neededTomorrow: number): string => {
  if (neededTomorrow === 0) return 'Tomorrow is covered too.'
  if (isMaxMeasure(progress) && progress.min !== undefined) {
    return `Tomorrow needs ${goalFormat(progress).format(progress.min)} again.`
  }
  return `Tomorrow needs ${moreText(progress, neededTomorrow)}.`
}

const lockedLead = (streak: GoalStreak, longest: boolean): string => {
  if (longest) return `${streak.days}-day streak, your longest.`
  return streak.days === 1 ? 'On target today.' : `${streak.days}-day streak.`
}

/** The line a goal's bar shows for its streak; `best` is the longest finished run, when loaded. */
export const streakLine = (progress: GoalProgress, streak: GoalStreak, best?: number): StreakLine => {
  const bestText = (show: boolean) =>
    show && best !== undefined ? { best: `Best: ${plural(best, 'day')}` } : {}
  if (streak.state === 'on_target') {
    return {
      lead: `On target ${plural(streak.days, 'day')} in a row`,
      tone: 'locked',
      ...bestText(best !== undefined && best > streak.days),
    }
  }
  const longest = best !== undefined && streak.days > best
  if (streak.state === 'open') {
    return { lead: openLead(progress, streak, longest), tone: 'open', ...bestText(!longest) }
  }
  return {
    lead: lockedLead(streak, longest),
    rest: tomorrowText(progress, streak.needed_tomorrow ?? 0),
    tone: 'locked',
    ...bestText(!longest),
  }
}

const shiftKey = (key: string, days: number): string => {
  const date = new Date(`${key}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

const longDate = (key: string): string =>
  new Date(`${key}T00:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
    year: 'numeric',
  })

/** `Current streak 10 days · best 15 days, ended 5 April 2025`, or null when there is nothing to say. */
export const streakSummaryText = (
  current: number,
  best: GoalLongestStreak | undefined,
  todayKey: string,
): string | null => {
  const parts: string[] = []
  if (current > 0) parts.push(`current streak ${plural(current, 'day')}`)
  if (best) {
    const isCurrent = best.end_date === todayKey || best.end_date === shiftKey(todayKey, -1)
    parts.push(
      isCurrent
        ? `best ${plural(Math.max(best.days, current), 'day')}, this one`
        : `best ${plural(best.days, 'day')}, ended ${longDate(best.end_date)}`,
    )
  }
  if (parts.length === 0) return null
  const text = parts.join(' · ')
  return text[0].toUpperCase() + text.slice(1)
}
