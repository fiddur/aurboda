import { useEffect } from 'preact/hooks'

import { isEmbedded } from '../embed'
import { fetchPushConfig } from '../state/api'
import { auth } from '../state/auth'
import { browserPush } from '../state/push-browser'
import { dropPushOfNobody } from '../state/push-signout'
import { queryClient } from '../state/queryClient'
import { reconcilePushSubscription } from './push'
import { PUSH_CONFIG_STALE_MS, PUSH_KEY, pushServerApi } from './usePush'

/**
 * On sign-in, a push subscription left in this browser by another account is dropped, and the
 * account's own one is renewed when the server's VAPID key changed since it was made, or registered
 * again when the session that made it has ended. A browser nobody is signed in to is unsubscribed.
 */
export const usePushReconcile = (): void => {
  const token = auth.value.token
  useEffect(() => {
    if (isEmbedded() || !browserPush.supported) return
    const warn = (error: unknown) => console.warn('Could not check this browser’s push subscription:', error)
    if (!token) return void dropPushOfNobody().catch(warn)
    const publicKey = async () =>
      (
        await queryClient.fetchQuery({
          queryFn: fetchPushConfig,
          queryKey: [...PUSH_KEY, 'config'],
          staleTime: PUSH_CONFIG_STALE_MS,
        })
      ).public_key
    const refresh = () => queryClient.invalidateQueries({ queryKey: PUSH_KEY })
    reconcilePushSubscription(browserPush, pushServerApi, publicKey)
      .then((changed) => (changed ? refresh() : undefined))
      .catch((error: unknown) => {
        warn(error)
        return refresh()
      })
  }, [token])
}
