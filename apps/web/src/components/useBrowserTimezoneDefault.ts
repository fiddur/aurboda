import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect } from 'preact/hooks'

import { fetchUserSettings, updateUserSettings } from '../state/api'
import { auth } from '../state/auth'
import { keptQueries } from '../state/kept'
import { browserTimezone, createTimezoneAdopter } from '../utils/browserTimezone'

const adopt = createTimezoneAdopter()

/** Gives a signed-in user without a stored time zone the browser's, silently. */
export const useBrowserTimezoneDefault = () => {
  const queryClient = useQueryClient()
  const { token, user } = auth.value
  const { data } = useQuery({
    enabled: !!token,
    queryFn: fetchUserSettings,
    queryKey: ['userSettings'],
    staleTime: 5 * 60 * 1000,
  })
  const storedTz = data?.tz
  const kept = keptQueries.showsKept(['userSettings'])

  useEffect(() => {
    if (!token || !user || kept) return
    void adopt({
      browserTz: browserTimezone(),
      // Read again rather than filled in from the answer, which may arrive when another account is signed in.
      onSaved: () => void queryClient.invalidateQueries({ queryKey: ['userSettings'] }),
      save: updateUserSettings,
      storedTz,
      user,
    })
  }, [token, user, storedTz, kept, queryClient])
}
