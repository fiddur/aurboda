import { isEmbedded } from '../embed'
import { opensOnce, staysWhenSignedOut } from '../shell'
import { auth, logout, storedAuth } from './auth'
import { clearPeriodData } from './periodDataCache'

/**
 * For a tab whose session `ended`. When the browser holds another one by now, as after signing in to another
 * account in another tab, it loads the page again with that: taking it over in place would leave the first
 * account's data on a page that acts for the second. Otherwise it signs the browser out. A page that visitors
 * can see then stays, loaded again without the account's data, and any other gives way to the login page,
 * which comes back here. A page opened by an emailed link shows nothing of the account and may not load again,
 * so it is left alone, and the page after it leaves. The app keeps its own session, so a page in it only signs
 * itself out.
 */
export const leaveEndedSession = (ended = auth.value.token): void => {
  if (isEmbedded()) return logout()
  const { pathname, search } = window.location
  if (opensOnce(pathname)) return
  const { user } = auth.value
  const held = storedAuth().token
  if (held && held !== ended) {
    clearPeriodData(() => sessionStorage)
    window.location.reload()
    return
  }
  logout()
  if (staysWhenSignedOut(pathname, user)) window.location.reload()
  else window.location.assign(`/login?signed_out=1&next=${encodeURIComponent(pathname + search)}`)
}
