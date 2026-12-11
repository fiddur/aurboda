export const canNativeShare = (nav: { share?: unknown } | undefined): boolean =>
  typeof nav?.share === 'function'

export const isAbortError = (err: unknown): boolean => err instanceof Error && err.name === 'AbortError'

type ClipboardNavigator = { clipboard?: { writeText?: (text: string) => Promise<void> } } | undefined

/**
 * Copies `text` to the clipboard; where the clipboard API is missing (an instance served over plain http) or
 * refuses, shows it in `prompt` to copy by hand. Answers whether it was copied.
 */
export const copyText = async (
  text: string,
  nav: ClipboardNavigator,
  prompt: (message: string, text: string) => unknown,
  message = 'Copy this link:',
): Promise<boolean> => {
  if (typeof nav?.clipboard?.writeText === 'function') {
    try {
      await nav.clipboard.writeText(text)
      return true
    } catch {
      // Refused (no permission, no focus): the prompt below still lets it be copied.
    }
  }
  prompt(message, text)
  return false
}
