import { deletePushSubscription, fetchPushSubscriptions } from './api/notifications'
import { browserPush } from './push-browser'

/**
 * Best effort: the browser unsubscribes and the server forgets it. The browser does not wait for the server,
 * since the page is left within seconds (`signOut`) and a signed-out browser is to get no pushes.
 */
export const forgetBrowserPush = async (token: string): Promise<void> => {
  if (!browserPush.supported) return
  const endpoint = await browserPush.endpoint()
  if (endpoint === null) return
  const removeFromServer = async () => {
    const current = (await fetchPushSubscriptions(endpoint, token)).find(
      (subscription) => subscription.current,
    )
    if (current) await deletePushSubscription(current.id, token)
  }
  const outcomes = await Promise.allSettled([browserPush.unsubscribe(), removeFromServer()])
  for (const outcome of outcomes) {
    if (outcome.status === 'rejected') {
      console.warn('Could not remove push from this browser on sign-out:', outcome.reason)
    }
  }
}
