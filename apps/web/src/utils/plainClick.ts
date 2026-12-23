/** A click the app may handle itself: primary button, no modifier keys (else the browser opens a tab, window, download…). */
export const isPlainLeftClick = (
  e: Pick<MouseEvent, 'button' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'defaultPrevented'>,
): boolean => e.button === 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && !e.defaultPrevented

/** Takes a link's click over from the browser and from preact-iso, whose window listener ignores `defaultPrevented`. */
export const claimClick = (e: Pick<Event, 'preventDefault' | 'stopPropagation'>): void => {
  e.preventDefault()
  e.stopPropagation()
}
