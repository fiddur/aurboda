const HOLD_MS = 1_000
const PERSON_MOVES = ['keydown', 'pointerdown', 'touchstart', 'wheel']

export interface ScrollPlace {
  element: Element
  top: number
}

/**
 * Puts each place back where it was, and again while what is in it still loads or scrolls by itself, until the
 * person does anything.
 */
export const holdScroll = (places: ScrollPlace[]): (() => void) => {
  const until = performance.now() + HOLD_MS
  let frame = 0
  const stop = () => {
    cancelAnimationFrame(frame)
    for (const type of PERSON_MOVES) window.removeEventListener(type, stop, true)
  }
  const hold = () => {
    for (const { element, top } of places) if (element.scrollTop !== top) element.scrollTop = top
    if (performance.now() < until) frame = requestAnimationFrame(hold)
    else stop()
  }
  for (const type of PERSON_MOVES) window.addEventListener(type, stop, { capture: true, passive: true })
  hold()
  return stop
}
