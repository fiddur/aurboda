import { deletePushSubscription, fetchPushSubscriptions } from './api/notifications'
import { storedAuth } from './auth'
import { browserPush } from './push-browser'

const removeFromServer = async (endpoint: string, token: string): Promise<void> => {
  const current = (await fetchPushSubscriptions(endpoint, token)).find((subscription) => subscription.current)
  if (current) await deletePushSubscription(current.id, token)
}

/**
 * Best effort: the browser takes the notifications it shows off the screen and unsubscribes, and the server
 * forgets it. The browser does not wait for the server, since the page is left within seconds (`signOut`) and a
 * signed-out browser is to get no pushes.
 */
export const forgetBrowserPush = async (token: string): Promise<void> => {
  if (!browserPush.supported) return
  const endpoint = await browserPush.endpoint()
  const outcomes = await Promise.allSettled([
    browserPush.closeShown(),
    ...(endpoint === null ? [] : [browserPush.unsubscribe(), removeFromServer(endpoint, token)]),
  ])
  for (const outcome of outcomes) {
    if (outcome.status === 'rejected') {
      console.warn('Could not remove push from this browser on sign-out:', outcome.reason)
    }
  }
}

/**
 * A browser nobody is signed in to gets no pushes: this finishes a sign-out that was offline, or whose page was
 * left before it was done. It goes by what the browser has stored, since a page that gives way to another account
 * has no session for a moment either.
 */
export const dropPushOfNobody = async (): Promise<void> => {
  if (!storedAuth().token) await browserPush.unsubscribe()
}
