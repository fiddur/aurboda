export const GIVE_UP_MS = 3000
export const LOOK_EVERY_MS = 50

export type FocusTarget = Pick<HTMLElement, 'focus' | 'isConnected'> & {
  matches: (selector: string) => boolean
}

/**
 * Gives focus back to `target` when a prompt has closed. The button that was pressed is often disabled
 * while its request runs, so the browser cannot do it: this waits until it is enabled. It stops when
 * the user put focus somewhere else meanwhile.
 */
export const giveFocusBack = (target: FocusTarget | null, focusIsLost: () => boolean): void => {
  const giveUpAt = Date.now() + GIVE_UP_MS
  const look = () => {
    if (!target?.isConnected || !focusIsLost()) return
    if (!target.matches(':disabled')) target.focus({ preventScroll: true })
    else if (Date.now() < giveUpAt) setTimeout(look, LOOK_EVERY_MS)
  }
  look()
}
