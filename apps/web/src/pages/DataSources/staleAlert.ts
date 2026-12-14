export const STALE_DAYS_ERROR =
  'Enter a whole number of days from 1 to 365, or leave it empty to turn this off'

/** Empty or 0 turns the alert off; otherwise a whole number of days from 1 to 365. */
export const parseStaleDaysInput = (raw: string): { days: number } | { error: string } => {
  const trimmed = raw.trim()
  if (trimmed === '' || trimmed === '0') return { days: 0 }
  if (!/^\d+$/.test(trimmed)) return { error: STALE_DAYS_ERROR }
  const days = Number(trimmed)
  return days >= 1 && days <= 365 ? { days } : { error: STALE_DAYS_ERROR }
}
