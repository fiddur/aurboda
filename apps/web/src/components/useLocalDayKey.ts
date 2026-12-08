import { useEffect, useState } from 'preact/hooks'

import { localDateKey } from '../utils/chart-range'

export const msToNextLocalDay = (now: Date): number =>
  new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime() - now.getTime()

/** Today's local `YYYY-MM-DD`, re-rendering just after each local midnight. */
export const useLocalDayKey = (): string => {
  const [day, setDay] = useState(() => localDateKey(new Date()))
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const schedule = () => {
      timer = setTimeout(
        () => {
          setDay(localDateKey(new Date()))
          schedule()
        },
        msToNextLocalDay(new Date()) + 1000,
      )
    }
    schedule()
    return () => clearTimeout(timer)
  }, [])
  return day
}
