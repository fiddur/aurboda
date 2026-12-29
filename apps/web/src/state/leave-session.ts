import { isEmbedded } from '../embed'
import { setLeaveGuard } from '../leaveGuard'
import { opensOnce, staysWhenSignedOut } from '../shell'
import { auth, logout, storedAuth } from './auth'
import { clearPeriodData } from './periodDataCache'

/** How long a sign-out waits for the browser to be taken off the account's push notifications. */
export const PUSH_WAIT_MS = 3000

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * Signs out because someone asked to, and loads a page anew, so that nothing the first account had in memory
 * is left for the next one. Without `to`, a page visitors can see loads again, the home page as the welcome
 * page, and any other gives way to the login page, which does not come back here: the next to sign in may be
 * someone else. A page in the app cannot load again without getting the app's session, so there it only signs
 * out.
 */
export const signOut = async (to?: string): Promise<void> => {
  const { pathname } = window.location
  const stays = pathname === '/' || (!opensOnce(pathname) && staysWhenSignedOut(pathname, auth.value.user))
  const signedOut = logout()
  if (isEmbedded()) return
  setLeaveGuard(undefined)
  await Promise.race([signedOut, wait(PUSH_WAIT_MS)])
  // The browser may keep this page whole for its Back button.
  window.addEventListener('pageshow', () => window.location.reload(), { once: true })
  if (to === undefined && stays) window.location.reload()
  else window.location.assign(to ?? '/login')
}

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
  if (isEmbedded()) return void logout()
  const { pathname, search } = window.location
  if (opensOnce(pathname)) return
  const { user } = auth.value
  const held = storedAuth().token
  if (held && held !== ended) {
    clearPeriodData(() => sessionStorage)
    window.location.reload()
    return
  }
  void logout()
  if (staysWhenSignedOut(pathname, user)) window.location.reload()
  else window.location.assign(`/login?signed_out=1&next=${encodeURIComponent(pathname + search)}`)
}
