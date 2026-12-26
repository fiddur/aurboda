/** `URL.canParse`, which WebViews older than Chrome 120 do not have. */
export const canParseUrl = (value: string): boolean => {
  try {
    return Boolean(new URL(value))
  } catch {
    return false
  }
}
