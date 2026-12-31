import { isEmbedded } from '../embed'
import { mayLeave, setLeaveGuard } from '../leaveGuard'
import { opensOnce, staysWhenSignedOut } from '../shell'
import { auth, type AuthState, dropPageSession, logout, storedAuth } from './auth'
import { keptAnswers } from './kept'
import { clearPeriodData } from './periodDataCache'
import { forgetBrowserPush } from './push-signout'

/** How long a sign-out waits for the browser to give up the account's push notifications and what it kept. */
export const PUSH_WAIT_MS = 3000

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** Whether this page has been left for good, so that it may not come back as it was. */
let left = false

const leaveFor = (to: string | undefined): void => {
  left = true
  if (to === undefined) window.location.reload()
  else window.location.assign(to)
}

/**
 * Leaves the page for good. Until it has, it acts for nobody: not for the account it had, and what that one had
 * still to save must not go to the one signed in now. What the browser has stored stays as it is.
 */
const giveWay = (to?: string): void => {
  dropPageSession()
  clearPeriodData(() => sessionStorage)
  setLeaveGuard(undefined)
  leaveFor(to)
}

/** Signs this page out, and resolves once the browser gets no more pushes and holds no more kept answers. */
const signOutHere = async (ended = false): Promise<void> => {
  const { token } = auth.value
  logout(ended)
  await Promise.all([
    keptAnswers.forget(),
    token ? forgetBrowserPush(token).catch(() => undefined) : undefined,
  ])
}

/**
 * What to load once `user` has signed out: the same page (undefined) where it is of use to a visitor, else the
 * login page. `/oauth/authorize` goes to the login page by itself, and comes back from there.
 */
const pageAfterSignOut = (user: string | undefined): string | undefined => {
  const { pathname } = window.location
  const stays = pathname === '/' || pathname === '/oauth/authorize' || staysWhenSignedOut(pathname, user)
  return stays ? undefined : '/login'
}

/** The same for a session that ended by itself: the login page then says so, and comes back here. */
const pageAfterSessionEnd = (user: string | undefined): string | undefined => {
  const { pathname, search } = window.location
  return staysWhenSignedOut(pathname, user)
    ? undefined
    : `/login?signed_out=1&next=${encodeURIComponent(pathname + search)}`
}

/**
 * Signs out because someone asked to, and loads a page anew, so that nothing the first account had in memory
 * is left for the next one. Without `to`, a page visitors can see loads again, the home page as the welcome
 * page, and any other gives way to the login page, which does not come back here: the next to sign in may be
 * someone else. Two kinds of page only sign out where they are: one that an emailed link or a provider opened,
 * which shows nothing of the account and may be what the person logs out for, and one in the app, which would
 * get the app's session again. `ended` is for a page that finds its session ended and sees to the way back itself.
 */
export const signOut = async (to?: string, ended = false): Promise<void> => {
  const next = to ?? pageAfterSignOut(auth.value.user)
  const signedOut = signOutHere(ended)
  if (isEmbedded() || (to === undefined && opensOnce(window.location.pathname))) return
  setLeaveGuard(undefined)
  await Promise.race([signedOut, wait(PUSH_WAIT_MS)])
  leaveFor(next)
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
  if (opensOnce(window.location.pathname)) return
  const held = storedAuth().token
  if (held && held !== ended) {
    clearPeriodData(() => sessionStorage)
    return leaveFor(undefined)
  }
  const next = pageAfterSessionEnd(auth.value.user)
  void signOutHere(true)
  leaveFor(next)
}

const pageForStored = (held: AuthState, user: string | undefined): string | undefined => {
  if (held.user) return undefined
  return held.session_ended ? pageAfterSessionEnd(user) : pageAfterSignOut(user)
}

const storedUser = (): string | undefined => storedAuth().user

const followStoredSession = (): void => {
  const held = storedAuth()
  const { user } = auth.value
  if (left || held.user === user) return
  const { pathname } = window.location
  if (opensOnce(pathname)) {
    auth.value = held
    return
  }
  if (user || pathname === '/login') giveWay(pageForStored(held, user))
}

/**
 * Keeps this tab with the account the browser has stored, which another tab may have changed. Only the account
 * counts: every renewal and confirmation stores a new session of the same one, and those change nothing here.
 * A signed-in tab gives way to another account, or to nobody, without asking: the page is not that person's any
 * more. A signed-out one stays, but for the login page, which goes on as whoever signed in. It loads again too,
 * so that a sign-in still under way in it does not land on the other account's page. A page opened by an emailed
 * link or a provider may not load again, and takes the change over where it is.
 *
 * A tab that is shown looks for itself, in case it heard of nothing, but only at what changed while it was hidden:
 * where the storage is full, it may hold a session the browser has not stored.
 */
export const followOtherTabs = (): void => {
  if (isEmbedded()) return
  let known = storedUser()
  window.addEventListener('storage', ({ key }) => {
    // Without a key, everything was cleared.
    if (key === 'auth' || key === null) followStoredSession()
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && storedUser() !== known) followStoredSession()
    known = storedUser()
  })
}

/**
 * The browser may keep a page whole for its Back button. One that was left for good, or whose account is not
 * the browser's any more, loads again.
 */
export const reloadStaleRestoredPages = (): void => {
  if (isEmbedded()) return
  window.addEventListener('pageshow', ({ persisted }) => {
    if (!persisted) return
    if (left || storedAuth().user !== auth.value.user) giveWay()
  })
}
