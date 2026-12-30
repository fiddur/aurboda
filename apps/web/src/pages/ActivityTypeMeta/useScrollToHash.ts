import { useEffect, useRef } from 'preact/hooks'

/** Scrolls once to the section the address names, when it has something to show. */
export const useScrollToHash = (sectionId: string, loaded: boolean): void => {
  const scrolled = useRef(false)
  useEffect(() => {
    if (scrolled.current || !loaded || window.location.hash !== `#${sectionId}`) return
    scrolled.current = true
    document.getElementById(sectionId)?.scrollIntoView({ block: 'start' })
  }, [loaded, sectionId])
}
