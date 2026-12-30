import { isEmbedded } from '../embed'
import { mayLeave, setLeaveGuard } from '../leaveGuard'
import { opensOnce, staysWhenSignedOut } from '../shell'
import { auth, dropPageSession, logout, storedAuth } from './auth'
import { clearPeriodData } from './periodDataCache'
import { forgetBrowserPush } from './push-signout'

/** How long a sign-out waits for the browser to be taken off the account's push notifications. */
export const PUSH_WAIT_MS = 3000

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** Whether this page has been left for good, so that it may not come back as it was. */
let left = false

const leaveFor = (to: string | undefined): void => {
  left = true
  if (to === undefined) window.location.reload()
  else window.location.assign(to)
}

/** Signs this page out, and resolves once the browser gets no more pushes. */
const signOutHere = async (): Promise<void> => {
  const { token } = auth.value
  logout()
  if (token) await forgetBrowserPush(token).catch(() => undefined)
}

/**
 * Signs out because someone asked to, and loads a page anew, so that nothing the first account had in memory
 * is left for the next one. Without `to`, a page visitors can see loads again, the home page as the welcome
 * page, and any other gives way to the login page, which does not come back here: the next to sign in may be
 * someone else. Two kinds of page only sign out where they are: one that an emailed link or a provider opened,
 * which shows nothing of the account and may be what the person logs out for, and one in the app, which would
 * get the app's session again.
 */
export const signOut = async (to?: string): Promise<void> => {
  const { pathname } = window.location
  const stays = pathname === '/' || staysWhenSignedOut(pathname, auth.value.user)
  const signedOut = signOutHere()
  if (isEmbedded() || (to === undefined && opensOnce(pathname))) return
  setLeaveGuard(undefined)
  await Promise.race([signedOut, wait(PUSH_WAIT_MS)])
  leaveFor(to ?? (stays ? undefined : '/login'))
}

/** **Log out** in the menu: asks first when the page has something unsaved, as its links do. */
export const signOutFromMenu = (event: Event): void => {
  event.preventDefault()
  if (mayLeave()) void signOut()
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
  if (isEmbedded()) return void signOutHere()
  const { pathname, search } = window.location
  if (opensOnce(pathname)) return
  const { user } = auth.value
  const held = storedAuth().token
  if (held && held !== ended) {
    clearPeriodData(() => sessionStorage)
    return leaveFor(undefined)
  }
  void signOutHere()
  leaveFor(
    staysWhenSignedOut(pathname, user)
      ? undefined
      : `/login?signed_out=1&next=${encodeURIComponent(pathname + search)}`,
  )
}

/**
 * The browser may keep a page whole for its Back button. One that was left for good, or whose account is not
 * the browser's any more, loads again. Until it has, it acts for nobody: not for the account it had, and what
 * that one had still to save must not go to the one signed in now.
 */
export const reloadStaleRestoredPages = (): void => {
  if (isEmbedded()) return
  window.addEventListener('pageshow', ({ persisted }) => {
    if (!persisted) return
    if (!left && storedAuth().user === auth.value.user) return
    left = true
    dropPageSession()
    setLeaveGuard(undefined)
    window.location.reload()
  })
}
