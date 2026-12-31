import { signal } from '@preact/signals'
import { useEffect } from 'preact/hooks'

const missing = signal(0)

/** The code of the page that is open could not be loaded, so nothing of it is shown. */
export const isPageMissing = (): boolean => missing.value > 0

export const useMissingPage = (when: boolean): void => {
  useEffect(() => {
    if (!when) return
    missing.value += 1
    return () => void (missing.value -= 1)
  }, [when])
}
