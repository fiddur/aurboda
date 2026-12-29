const PARAM = 'edit'

/** The address that opens the dashboard at `path` ready to edit. */
export const editHref = (path: string): string => `${path}?${PARAM}=1`

export const readEditParam = (): boolean => new URLSearchParams(window.location.search).get(PARAM) === '1'

/** Takes `?edit=` out of the address, so that a reload, a copied address or Back does not start editing. */
export const clearEditParam = (): void => {
  const url = new URL(window.location.href)
  if (!url.searchParams.has(PARAM)) return
  url.searchParams.delete(PARAM)
  window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
}
