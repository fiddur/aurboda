import { canParseUrl } from './canParseUrl'

const WITH_SCHEME = /^https?:\/\/\S+$/i
/** `host.tld/path`; a numeric ending is no domain, so "1.5/2" stays a food name. */
const WITHOUT_SCHEME = /^[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}[\p{L}\p{N}-]+(?::\d+)?\/\S+$/u

/** The https address when the whole of `text` is one web address, else null. */
export const recipeAddressFromText = (text: string): { url: string; host: string } | null => {
  const trimmed = text.trim()
  const withScheme = WITH_SCHEME.test(trimmed)
  if (!withScheme && !WITHOUT_SCHEME.test(trimmed)) return null
  const address = `https://${withScheme ? trimmed.replace(/^https?:\/\//i, '') : trimmed}`
  if (!canParseUrl(address)) return null
  const { host, hostname, href } = new URL(address)
  return hostname.includes('.') ? { host, url: href } : null
}

/** The https address of a site typed with or without its scheme (`site.tld` is enough), else null. */
export const siteAddressFromText = (text: string): string | null => {
  const address = `https://${text.trim().replace(/^https?:\/\//i, '')}`
  if (/\s/.test(address) || !canParseUrl(address)) return null
  const { hostname, href } = new URL(address)
  return hostname.includes('.') ? href : null
}
