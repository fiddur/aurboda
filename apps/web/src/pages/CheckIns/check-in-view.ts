import type {
  CheckIn,
  CheckInAnswerValue,
  CheckInForm,
  CheckInQuestion,
  DueSlot,
  Schedule,
} from '@aurboda/api-spec'

import { formatLongDate, parseRecurrence, recurrencePhrases } from '@aurboda/api-spec'
import { format, isSameDay, subDays } from 'date-fns'

import { scheduleLine, timesLine } from '../Reminders/reminder-form'

/** Today's date (YYYY-MM-DD) in the browser's time zone. */
export const localToday = (): string => format(new Date(), 'yyyy-MM-dd')

const repeatLine = (schedule: Schedule): string => {
  const parsed = schedule.recurrence === undefined ? undefined : parseRecurrence(schedule.recurrence)
  if (!parsed?.ok) return scheduleLine(schedule.times, schedule.weekdays)
  const { days, end } = recurrencePhrases(parsed.parts, schedule.start_date)
  return `${days} at ${timesLine(schedule.times)}${end}`
}

/**
 * "Every day at 08:00 and 21:00", "Weekdays at 07:30, from 1 December 2026 to 31 January 2027",
 * "Every 2 weeks on Monday at 08:00, 6 times, from 7 December 2026".
 */
export const checkInScheduleLine = (schedule: Schedule): string => {
  const base = repeatLine(schedule)
  if (schedule.start_date && schedule.end_date) {
    return `${base}, from ${formatLongDate(schedule.start_date)} to ${formatLongDate(schedule.end_date)}`
  }
  if (schedule.start_date) return `${base}, from ${formatLongDate(schedule.start_date)}`
  if (schedule.end_date) return `${base}, until ${formatLongDate(schedule.end_date)}`
  return base
}

/** "Next: 7 December 2026, 21 December 2026" for the preview's next dates (YYYY-MM-DD). */
export const nextDatesLine = (dates: string[]): string => `Next: ${dates.map(formatLongDate).join(', ')}`

/**
 * "Due now", "Later today at 21:00", "Done", "Skipped", "Missed"; a slot still due from a day before
 * `today` (YYYY-MM-DD) is "Due since 3 Dec".
 */
export const slotLabel = (
  slot: Pick<DueSlot, 'state' | 'time'> & { date?: string },
  today?: string,
): string => {
  switch (slot.state) {
    case 'due':
      return slot.date !== undefined && today !== undefined && slot.date < today
        ? `Due since ${format(new Date(`${slot.date}T12:00:00`), 'd MMM')}`
        : 'Due now'
    case 'upcoming':
      return `Later today at ${slot.time}`
    case 'done':
      return 'Done'
    case 'skipped':
      return 'Skipped'
    case 'missed':
      return 'Missed'
  }
}

/** The link that fills in a form, for a slot when one is given. */
export const fillHref = (formId: string, scheduledFor?: string): string =>
  `/check-ins/${encodeURIComponent(formId)}${scheduledFor ? `?slot=${encodeURIComponent(scheduledFor)}` : ''}`

/** The link that fills in a form tied to an activity. */
export const activityFillHref = (formId: string, activityId: string): string =>
  `/check-ins/${encodeURIComponent(formId)}?activity=${encodeURIComponent(activityId)}`

/** "today 08:12", "yesterday 21:03", "3 Nov 08:12", "3 Nov 2025 08:12". */
export const whenLine = (at: Date, now: Date): string => {
  const time = format(at, 'HH:mm')
  if (isSameDay(at, now)) return `today ${time}`
  if (isSameDay(at, subDays(now, 1))) return `yesterday ${time}`
  return at.getFullYear() === now.getFullYear()
    ? format(at, `d MMM '${time}'`)
    : format(at, `d MMM yyyy '${time}'`)
}

export const formatNumber = (value: number): string =>
  Number.isInteger(value) ? String(value) : String(Math.round(value * 100) / 100)

/** "Answered today 08:12", with ", score 14" when the check-in has one. */
export const answeredLine = (checkIn: Pick<CheckIn, 'answered_at' | 'score'>, now: Date): string => {
  const when = `Answered ${whenLine(new Date(checkIn.answered_at), now)}`
  return checkIn.score === null ? when : `${when}, score ${formatNumber(checkIn.score)}`
}

/** The newest check-in of each form, from a newest-first list. */
export const latestByForm = (checkIns: readonly CheckIn[]): Map<string, CheckIn> => {
  const latest = new Map<string, CheckIn>()
  for (const checkIn of checkIns) if (!latest.has(checkIn.form_id)) latest.set(checkIn.form_id, checkIn)
  return latest
}

const NONE = '—'

const optionLabel = (question: Extract<CheckInQuestion, { options: unknown }>, key: string): string =>
  question.options.find((option) => option.key === key)?.label ?? key

const numberText = (question: Extract<CheckInQuestion, { type: 'number' }>, value: number): string =>
  `${formatNumber(value)}${question.unit ? ` ${question.unit}` : ''}`

const multiText = (
  question: Extract<CheckInQuestion, { type: 'multi_choice' }>,
  value: CheckInAnswerValue,
): string | null =>
  Array.isArray(value) && value.length > 0 ? value.map((key) => optionLabel(question, key)).join(', ') : null

const typedAnswer = (question: CheckInQuestion, value: CheckInAnswerValue): string | null => {
  switch (question.type) {
    case 'number':
      return typeof value === 'number' ? numberText(question, value) : null
    case 'scale':
      return typeof value === 'number' ? `${value} of ${question.min}–${question.max}` : null
    case 'yes_no':
      return typeof value === 'boolean' ? (value ? 'Yes' : 'No') : null
    case 'choice':
      return typeof value === 'string' ? optionLabel(question, value) : null
    case 'multi_choice':
      return multiText(question, value)
    case 'text':
      return typeof value === 'string' && value.trim() !== '' ? value : null
  }
}

/** An answer in words, read against the question it answered. */
export const formatAnswer = (question: CheckInQuestion, value: CheckInAnswerValue | undefined): string =>
  value === undefined ? NONE : (typedAnswer(question, value) ?? NONE)

/** Mirrors the server: the value itself, yes as 1 and no as 0, or the chosen option's value. */
export const numericAnswer = (
  question: CheckInQuestion,
  value: CheckInAnswerValue | undefined,
): number | undefined => {
  if (value === undefined) return undefined
  switch (question.type) {
    case 'number':
    case 'scale':
      return typeof value === 'number' ? value : undefined
    case 'yes_no':
      return typeof value === 'boolean' ? (value ? 1 : 0) : undefined
    case 'choice':
      return question.options.find((option) => option.key === value)?.value
    default:
      return undefined
  }
}

export interface CheckInSeries {
  /** What is charted, in words. */
  label: string
  metric: string
  /** Oldest first. */
  points: { date: string; value: number }[]
}

/**
 * What the form's history charts: its score when it has one, else its first question logged to a
 * metric. Each check-in is read against the questions it answered. Null when there is neither.
 */
export const checkInSeries = (form: CheckInForm, checkIns: readonly CheckIn[]): CheckInSeries | null => {
  const oldestFirst = [...checkIns].sort((a, b) => a.answered_at.localeCompare(b.answered_at))
  if (form.score) {
    return {
      label: 'Score',
      metric: form.score.metric,
      points: oldestFirst.flatMap((checkIn) =>
        checkIn.score === null ? [] : [{ date: checkIn.answered_at, value: checkIn.score }],
      ),
    }
  }
  const question = form.questions.find((q) => q.logs_to?.metric !== undefined)
  const metric = question?.logs_to?.metric
  if (!question || metric === undefined) return null
  return {
    label: question.prompt,
    metric,
    points: oldestFirst.flatMap((checkIn) => {
      const answered = checkIn.questions.find((q) => q.key === question.key)
      const value = answered ? numericAnswer(answered, checkIn.answers[question.key]) : undefined
      return value === undefined ? [] : [{ date: checkIn.answered_at, value }]
    }),
  }
}

/** Whether Home shows the Due today card: the Check-ins page is in the menu and a live form has a schedule. */
export const showsDueCard = (forms: readonly CheckInForm[], checkInsHidden: boolean): boolean =>
  !checkInsHidden &&
  forms.some((form) => form.schedule !== null && !form.archived && form.deleted_at === null)

/** The slots Home lists: those still to do today, due ones first. */
export const openSlots = (slots: readonly DueSlot[]): DueSlot[] => [
  ...slots.filter((slot) => slot.state === 'due'),
  ...slots.filter((slot) => slot.state === 'upcoming'),
]

export interface SlotActions {
  confirm: boolean
  fill: boolean
  skip: boolean
}

/**
 * What a slot of today offers on the Check-ins page: a due slot is filled in or skipped, and a
 * routine's confirmed as preset; an upcoming slot can be filled in early.
 */
export const slotActions = (slot: Pick<DueSlot, 'state'>, isRoutine: boolean): SlotActions => {
  if (slot.state === 'due') return { confirm: isRoutine, fill: true, skip: true }
  return { confirm: false, fill: slot.state === 'upcoming', skip: false }
}

/** On Home's card a routine's due slot is Done or Skip in place; any other slot links to filling in. */
export const dueCardActions = (slot: Pick<DueSlot, 'state'>, isRoutine: boolean): SlotActions => {
  const actions = slotActions(slot, isRoutine)
  return actions.confirm ? { ...actions, fill: false } : { ...actions, skip: false }
}
