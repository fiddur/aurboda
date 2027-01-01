const missed = new Set<HTMLLinkElement>()

const isOwnSheet = (target: EventTarget | null): target is HTMLLinkElement =>
  target instanceof HTMLLinkElement &&
  target.rel === 'stylesheet' &&
  target.href.startsWith(`${window.location.origin}/`)

/**
 * Notes each style sheet that does not come. The element does not tell: one that is still on its way has no `sheet`
 * either, and to replace that one would leave the page that waits for it waiting.
 */
export const watchStyles = (): void => {
  document.addEventListener(
    'error',
    ({ target }) => {
      if (isOwnSheet(target)) missed.add(target)
    },
    true,
  )
}

const loadAgain = (link: HTMLLinkElement): Promise<void> =>
  new Promise((resolve, reject) => {
    const next = link.cloneNode() as HTMLLinkElement
    next.addEventListener('load', () => resolve())
    next.addEventListener('error', () => reject(new Error(`Could not load ${link.href}`)))
    missed.delete(link)
    link.replaceWith(next)
  })

/**
 * Vite asks for a style sheet once in the life of the app, whether it came or not. One that did not would be missing
 * from every page that needs it, also after the page's code could be loaded.
 */
export const loadMissedStyles = async (): Promise<void> => {
  await Promise.all([...missed].filter((link) => link.isConnected).map(loadAgain))
}
