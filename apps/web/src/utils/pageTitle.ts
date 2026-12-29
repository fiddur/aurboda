import { signal } from '@preact/signals'
import { useRoute } from 'preact-iso'
import { useLayoutEffect } from 'preact/hooks'

interface PageTitle {
  path: string
  title: string
  parent?: string
}

const current = signal<PageTitle | null>(null)

export const pageTitleOf = (path: string): string | undefined =>
  current.value?.path === path ? current.value.title : undefined

export const pageParentOf = (path: string): string | undefined =>
  current.value?.path === path ? current.value.parent : undefined

/**
 * Names the page after its object in the narrow top bar, while the page shows. The path is the route's
 * and not the location's: the router keeps the old page rendered while it loads the next one.
 * `parent` is for a page whose address does not tell what is above it.
 */
export const usePageTitle = (title: string | undefined, parent?: string): void => {
  const { path } = useRoute()

  useLayoutEffect(() => {
    if (!path || !title) return
    const own = { parent, path, title }
    current.value = own
    return () => {
      if (current.value === own) current.value = null
    }
  }, [path, title, parent])
}
