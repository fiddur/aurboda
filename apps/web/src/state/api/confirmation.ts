import type { ConfirmationResponse } from '@aurboda/api-spec'

import axios from 'axios'

import { API_URL } from '../../config'
import { auth } from '../auth'

/** Longer than this and the "Confirm it's you" prompt offers its ways without the answer. */
const TIMEOUT_MS = 5000

/** Until when the session of `token` counts as confirmed, and the ways its account has to confirm. */
export const fetchConfirmation = async (token = auth.value.token): Promise<ConfirmationResponse> => {
  const response = await axios.get<ConfirmationResponse>(`${API_URL}/auth/confirmation`, {
    headers: { Authorization: `Bearer ${token}` },
    timeout: TIMEOUT_MS,
  })
  return response.data
}

/** Starts the wait of the session of `token`, or answers the one that runs. */
export const startConfirmationWait = async (token: string | undefined): Promise<ConfirmationResponse> => {
  const response = await axios.post<ConfirmationResponse>(
    `${API_URL}/auth/confirmation/wait`,
    {},
    { headers: { Authorization: `Bearer ${token}` } },
  )
  return response.data
}
