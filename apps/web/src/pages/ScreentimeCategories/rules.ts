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

/** The whole site for a site entry, else a keyword from the window title. */
export const suggestEntryTerm = (entry: {
  title?: string
  is_site?: boolean
}): { term: string; isSite: boolean } | undefined => {
  if (!entry.title) return undefined
  if (entry.is_site) return { isSite: true, term: entry.title }
  const keyword = suggestTitleKeyword(entry.title)
  return keyword === undefined ? undefined : { isSite: false, term: keyword }
}

/** Appends `term`, escaped, as a new alternative; the existing rule text is kept byte for byte. */
export const appendRuleTerm = (regex: string | undefined, term: string): string => {
  const escaped = escapeRegexChars(term)
  if (!regex) return escaped
  if (regex.split('|').includes(escaped)) return regex
  return `${regex}|${escaped}`
}

const spellsName = (appName: string): ((term: string) => boolean) => {
  const spellings = new Set([appName.toLowerCase(), escapeRegexChars(appName).toLowerCase()])
  return (term) => spellings.has(term.trim().toLowerCase())
}

export const removeRuleTerm = (regex: string, appName: string): string | undefined => {
  const spells = spellsName(appName)
  const kept = regex.split('|').filter((term) => !spells(term))
  return kept.length > 0 ? kept.join('|') : undefined
}

export type RuleMatch = { by: 'name' | 'pattern' | 'site' | 'title'; term: string }

/** With the flags the server matches rules with; undefined for a pattern that does not compile. */
export const compileRule = (source: string, ignoreCase: boolean): RegExp | undefined => {
  try {
    return new RegExp(source, ignoreCase ? 'im' : 'm')
  } catch {
    return undefined
  }
}

/**
 * `name` is a term spelling the app's name, which removeRuleTerm can take out; otherwise the first
 * term that matches the name as a pattern, then one of the sites, then one of the titles.
 */
export const ruleMatchForApp = (
  rule: { ignore_case: boolean; rule_regex?: string },
  app: { activity: string; titles: string[]; sites?: string[] },
): RuleMatch | undefined => {
  if (!rule.rule_regex) return undefined
  const terms = rule.rule_regex.split('|')
  const named = terms.find(spellsName(app.activity))
  if (named !== undefined) return { by: 'name', term: named }
  const compiled = terms.flatMap((term) => {
    const regex = term ? compileRule(term, rule.ignore_case) : undefined
    return regex ? [{ regex, term }] : []
  })
  const byName = compiled.find(({ regex }) => regex.test(app.activity))
  if (byName) return { by: 'pattern', term: byName.term }
  const sites = app.sites ?? []
  const bySite = compiled.find(({ regex }) => sites.some((site) => regex.test(site)))
  if (bySite) return { by: 'site', term: bySite.term }
  const byTitle = compiled.find(({ regex }) => app.titles.some((title) => regex.test(title)))
  return byTitle && { by: 'title', term: byTitle.term }
}
