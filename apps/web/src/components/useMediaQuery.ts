import { useEffect, useState } from 'preact/hooks'

const matches = (query: string): boolean =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches

/** `$phone-breakpoint` of `styles/_mixins.scss`. */
export const PHONE_QUERY = '(max-width: 639px)'

/** `$shell-breakpoint` of `styles/_mixins.scss`. */
export const NARROW_SHELL_QUERY = '(max-width: 60em)'

/** Whether a CSS media query matches, following changes. */
export const useMediaQuery = (query: string): boolean => {
  const [match, setMatch] = useState(() => matches(query))
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const list = window.matchMedia(query)
    const onChange = () => setMatch(list.matches)
    onChange()
    list.addEventListener('change', onChange)
    return () => list.removeEventListener('change', onChange)
  }, [query])
  return match
}
