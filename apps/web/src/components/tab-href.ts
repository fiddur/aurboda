/** A link tab's URL, keeping `embed` from the current query so the Android app's web view stays embedded. */
export const tabHref = (path: string, query: Record<string, string | undefined>): string =>
  query.embed === undefined ? path : `${path}?${new URLSearchParams({ embed: query.embed }).toString()}`
