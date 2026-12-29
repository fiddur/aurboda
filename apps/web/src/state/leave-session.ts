import { auth, logout, storedAuth } from './auth'
import { clearPeriodData } from './periodDataCache'

/**
 * For a tab whose session has ended. When another tab signed in to another account, it loads the page again as
 * that one: taking it over in place would leave the first account's data on a page that acts for the second.
 * Otherwise it signs the browser out and goes to the login page, which comes back here.
 */
export const leaveEndedSession = (): void => {
  const saved = storedAuth()
  if (saved.token && saved.user !== auth.value.user) {
    clearPeriodData(() => sessionStorage)
    window.location.reload()
    return
  }
  logout()
  const next = encodeURIComponent(window.location.pathname + window.location.search)
  window.location.assign(`/login?signed_out=1&next=${next}`)
}
