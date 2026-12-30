import { useEffect, useRef } from 'preact/hooks'

const scrollTo = (sectionId: string) => document.getElementById(sectionId)?.scrollIntoView({ block: 'start' })

/**
 * Scrolls to the section the address names, once it has something to show, and again on each press of
 * a link to it while the page is open: the router changes the address then, but scrolls nowhere.
 */
export const useScrollToHash = (sectionId: string, loaded: boolean): void => {
  const scrolled = useRef(false)

  useEffect(() => {
    if (scrolled.current || !loaded || window.location.hash !== `#${sectionId}`) return
    scrolled.current = true
    scrollTo(sectionId)
  }, [loaded, sectionId])

  useEffect(() => {
    // The router listens on the window too, and before this, so the address is the link's own by now.
    const onClick = (e: MouseEvent) => {
      const link = (e.target as Element | null)?.closest('a')
      if (link?.hash === `#${sectionId}` && link.href === window.location.href) scrollTo(sectionId)
    }
    window.addEventListener('click', onClick)
    return () => window.removeEventListener('click', onClick)
  }, [sectionId])
}
