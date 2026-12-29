/** A value this tab keeps. Where storage is blocked there is none, and keeping one does nothing. */
const createNote = (key: string) => ({
  get: (): string | null => {
    try {
      return window.sessionStorage.getItem(key)
    } catch {
      return null
    }
  },
  set: (value: string | null): void => {
    try {
      if (value === null) window.sessionStorage.removeItem(key)
      else window.sessionStorage.setItem(key, value)
    } catch {
      // Nothing is kept.
    }
  },
})

/**
 * What a tab at `/confirm/oidc` keeps while it is at the provider. A new tab gets a copy of what the tab
 * that opened it keeps, so each start sets both.
 */
export const confirmTab = {
  /** Set in the tab of the prompt itself, which goes back to its page (`loginNext`) afterwards. */
  here: createNote('aurboda_confirm_here'),
  /** The id of the prompt that opened the tab. */
  prompt: createNote('aurboda_confirm_prompt'),
}
