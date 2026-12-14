import axios from 'axios'
import { addSeconds, formatISO, isAfter, isBefore } from 'date-fns'

type RtData = {
  startTime: Date
  endTime: Date
  duration: number
  activity: string
  mobile: boolean
  category: string
  productivity: number
}

/**
 * The rows of an interval answer. RescueTime can answer a bad request with HTTP 200 and an `error` text instead of
 * rows; one that mentions the key means the key was turned down, and the error then carries `keyRejected`.
 */
type RtRow = [string, number, number, string, string, number]

export const rescueTimeRows = (data: unknown): unknown[] => {
  const body = (data ?? {}) as { rows?: unknown; error?: unknown }
  if (Array.isArray(body.rows)) return body.rows
  if (typeof body.error === 'string') {
    const error = new Error(body.error)
    throw /key/i.test(body.error) ? Object.assign(error, { keyRejected: true }) : error
  }
  throw new Error('RescueTime sent an unexpected response')
}

export const rescuetimeClient = (key: string) => {
  if (!key) throw new Error('RescueTime key missing')

  return {
    async getIntervalData(start: Date, end: Date): Promise<RtData[]> {
      const response = await axios.get(
        `https://www.rescuetime.com/anapi/data?key=${key}&perspective=interval&resolution_time=minute&restrict_begin=${formatISO(start, { representation: 'date' })}&restrict_end=${formatISO(end, { representation: 'date' })}&format=json`,
      )
      return (rescueTimeRows(response.data) as RtRow[])
        .map(([time, duration, , activity, category, productivity]) => ({
          activity,
          category,
          duration,
          endTime: addSeconds(new Date(`${time}+02:00`), duration),
          mobile: activity.startsWith('mobile - '),
          productivity,
          startTime: new Date(`${time}+02:00`),
        }))
        .filter(({ startTime, endTime }: RtData) => isBefore(startTime, end) && isAfter(endTime, start))
    },
  }
}
