import { useEffect, useState } from 'preact/hooks'

/** The current time in ms, refreshed every `ms` while `enabled`. */
export const useNow = (ms: number, enabled = true): number => {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!enabled) return undefined
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), ms)
    return () => clearInterval(timer)
  }, [ms, enabled])
  return now
}
