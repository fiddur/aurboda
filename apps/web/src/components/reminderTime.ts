/** `HH:MM` down to its five-minute step, or null when it is not a time. */
export const snapToFiveMinutes = (value: string): string | null => {
  const match = /^(\d{2}):(\d{2})/.exec(value)
  if (!match) return null
  const hours = Number(match[1])
  const minutes = Number(match[2])
  if (hours > 23 || minutes > 59) return null
  return `${match[1]}:${String(minutes - (minutes % 5)).padStart(2, '0')}`
}
