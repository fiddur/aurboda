import type { ConfirmationResponse } from '@aurboda/api-spec'

import axios from 'axios'

import { API_URL } from '../../config'
import { auth } from '../auth'

/** Longer than this and the "Confirm it's you" prompt offers its ways without the answer. */
const TIMEOUT_MS = 5000

/** Until when this session counts as confirmed, and the ways the account has to confirm. */
export const fetchConfirmation = async (): Promise<ConfirmationResponse> => {
  const response = await axios.get<ConfirmationResponse>(`${API_URL}/auth/confirmation`, {
    headers: { Authorization: `Bearer ${auth.value.token}` },
    timeout: TIMEOUT_MS,
  })
  return response.data
}
