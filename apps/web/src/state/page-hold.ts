import { useEffect } from 'preact/hooks'

const held = new Set<object>()

export const isPageHeld = (): boolean => held.size > 0

/**
 * Keeps the page from being mounted anew while `when`: for what runs in it without anything being typed, and for a
 * page that looks after what it shows itself.
 */
export const useHeldPage = (when = true): void => {
  useEffect(() => {
    if (!when) return
    const hold = {}
    held.add(hold)
    return () => void held.delete(hold)
  }, [when])
}
