const PARAM = 'added'

/** The meal's page, telling that the row at `index` was added just now. */
export const mealWithAddedHref = (mealId: string, index: number): string =>
  `/meals/${mealId}?${PARAM}=${index}`

/** The position in `?added=`, once: it is dropped from the address, so a reload does not tell it again. */
export const takeAddedParam = (value: string | undefined): number | null => {
  if (value === undefined) return null
  const url = new URL(window.location.href)
  url.searchParams.delete(PARAM)
  history.replaceState(history.state, '', `${url.pathname}${url.search}${url.hash}`)
  return /^\d+$/.test(value) ? Number(value) : null
}
