export interface HelpTab {
  label: string
  path: string
}

export const helpTabs = (showBlog: boolean): HelpTab[] => [
  { label: 'Help', path: '/help' },
  { label: "What's new", path: '/changelog' },
  ...(showBlog ? [{ label: 'Blog', path: '/blog' }] : []),
]
