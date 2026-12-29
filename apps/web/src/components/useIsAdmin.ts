import { useQuery } from '@tanstack/react-query'

import { getSession } from '../state/api/sessions'
import { auth } from '../state/auth'

/**
 * Whether the user runs this server, as it says now: `auth` has what was true at the sign-in, which can be long ago.
 * That is what counts until the server has answered.
 */
export const useIsAdmin = (): boolean => {
  const { is_admin, user } = auth.value
  const { data } = useQuery({ queryFn: getSession, queryKey: ['session', user] })
  return data?.is_admin ?? is_admin === true
}
