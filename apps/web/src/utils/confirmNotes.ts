/** A value kept in the browser's storage. Where storage is blocked there is none, and keeping one does nothing. */
const createNote = (key: string, storage: () => Storage) => ({
  get: (): string | null => {
    try {
      return storage().getItem(key)
    } catch {
      return null
    }
  },
  set: (value: string | null): void => {
    try {
      if (value === null) storage().removeItem(key)
      else storage().setItem(key, value)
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
  here: createNote('aurboda_confirm_here', () => window.sessionStorage),
  /** The id of the prompt that opened the tab. */
  prompt: createNote('aurboda_confirm_prompt', () => window.sessionStorage),
}

/**
 * The id of the prompt whose own sign-in was the last one to finish. It is a mark, not a secret: a
 * prompt goes on without a press only when it holds its own id.
 */
export const answeredPrompt = createNote('aurboda_confirm_answered', () => window.localStorage)
