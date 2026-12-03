export const escapeRegexChars = (s: string): string => s.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&')

export const suggestTitleKeyword = (title: string): string | undefined => {
  const parts = title
    .split(/\s[—–\-|]\s|:\s/)
    .map((p) => p.trim())
    .filter((p) => p.length >= 2 && p.length <= 40)
  if (parts.length === 0) return undefined
  const browserNames = [
    'mozilla firefox',
    'google chrome',
    'chromium',
    'gnu emacs',
    'safari',
    'microsoft edge',
  ]
  const filtered = parts.filter((p) => !browserNames.includes(p.toLowerCase()))
  if (filtered.length === 0) return parts[0]
  return filtered.reduce((a, b) => (a.length <= b.length ? a : b))
}

/** Appends `term`, escaped, as a new alternative; the existing rule text is kept byte for byte. */
export const appendRuleTerm = (regex: string | undefined, term: string): string => {
  const escaped = escapeRegexChars(term)
  if (!regex) return escaped
  if (regex.split('|').includes(escaped)) return regex
  return `${regex}|${escaped}`
}

export const removeRuleTerm = (regex: string, appName: string): string | undefined => {
  const spellings = new Set([appName.toLowerCase(), escapeRegexChars(appName).toLowerCase()])
  const kept = regex.split('|').filter((term) => !spellings.has(term.trim().toLowerCase()))
  return kept.length > 0 ? kept.join('|') : undefined
}
