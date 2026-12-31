import type { AxiosInstance, AxiosRequestConfig, InternalAxiosRequestConfig } from 'axios'

import type { PageRenewal, PageVisit } from './page-renewal'

declare module 'axios' {
  interface AxiosRequestConfig {
    /** The caller sees to it itself that nothing newer is replaced. */
    replaces_knowingly?: true
    /**
     * The page the change was made in, for a save that starts later: `pageRenewal.visit()` at the time of the change.
     * A function, since axios copies plain objects.
     */
    from_page?: () => PageVisit
  }
}

export type SaveOptions = Pick<AxiosRequestConfig, 'from_page' | 'replaces_knowingly'>

const REPLACES = new Set(['patch', 'put'])

/**
 * Every PUT and PATCH asks `renewal` first where the page shows, or has shown, only a kept copy. All others are left
 * as they are: an interceptor that is not synchronous would delay them.
 */
export const guardReplacing = (
  client: AxiosInstance,
  renewal: Pick<PageRenewal, 'mayReplace' | 'visit'>,
): void => {
  const wanted = (config: InternalAxiosRequestConfig): boolean => {
    if (config.replaces_knowingly || !REPLACES.has(config.method?.toLowerCase() ?? '')) return false
    const page = config.from_page?.() ?? renewal.visit()
    if (page.kept.size === 0 && !page.outdated) return false
    config.from_page = () => page
    return true
  }
  client.interceptors.request.use(
    async (config) => {
      if (config.from_page) await renewal.mayReplace(config.from_page())
      return config
    },
    undefined,
    { runWhen: wanted },
  )
}
