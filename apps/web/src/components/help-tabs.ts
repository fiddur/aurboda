export interface HelpTab {
  label: string
  path: string
}

export const helpTabs = (showBlog: boolean): HelpTab[] => [
  { label: 'Help', path: '/help' },
  { label: "What's new", path: '/changelog' },
  ...(showBlog ? [{ label: 'Blog', path: '/blog' }] : []),
]

/** The tab's URL, keeping `embed` from the current query so the Android app's web view stays embedded. */
export const helpTabHref = (path: string, query: Record<string, string | undefined>): string =>
  query.embed === undefined ? path : `${path}?${new URLSearchParams({ embed: query.embed }).toString()}`
