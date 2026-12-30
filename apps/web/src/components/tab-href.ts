/** A link tab's URL, keeping `embed` from the current query so the Android app's web view stays embedded. */
export const tabHref = (path: string, query: Record<string, string | undefined>): string => {
  if (query.embed === undefined) return path
  const [address, hash] = path.split('#')
  const embed = new URLSearchParams({ embed: query.embed }).toString()
  return `${address}${address.includes('?') ? '&' : '?'}${embed}${hash === undefined ? '' : `#${hash}`}`
}
