import type { WebAuthnCredential } from '@aurboda/api-spec'

import axios from 'axios'

import { API_URL } from '../../config'
import { createPasskey } from '../../utils/passkeyCreate'
import { auth } from '../auth'
import { requestErrorMessage } from './feed'

const authHeaders = () => ({ Authorization: `Bearer ${auth.value.token}` })

export const listPasskeys = async (): Promise<WebAuthnCredential[]> => {
  const response = await axios.get<{ credentials: WebAuthnCredential[] }>(`${API_URL}/webauthn/credentials`, {
    headers: authHeaders(),
  })
  return response.data.credentials
}

export const registerPasskey = async (
  nickname?: string,
): Promise<{ verified: boolean; credentialId?: string; error?: string }> => {
  try {
    const optionsResp = await axios.post<{ options_json: string }>(
      `${API_URL}/webauthn/register/options`,
      {},
      { headers: authHeaders() },
    )
    const responseJson = await createPasskey(optionsResp.data.options_json)

    const verifyResp = await axios.post<{
      verified: boolean
      credential_id?: string
      error?: string
    }>(
      `${API_URL}/webauthn/register/verify`,
      { nickname, response_json: responseJson },
      { headers: authHeaders() },
    )
    return {
      credentialId: verifyResp.data.credential_id,
      error: verifyResp.data.error,
      verified: verifyResp.data.verified,
    }
  } catch (err) {
    return { error: requestErrorMessage(err, 'Registration failed'), verified: false }
  }
}

export const renamePasskey = async (credentialId: string, nickname: string): Promise<void> => {
  await axios.patch(
    `${API_URL}/webauthn/credentials/${encodeURIComponent(credentialId)}`,
    { nickname },
    { headers: authHeaders() },
  )
}

export const deletePasskey = async (credentialId: string): Promise<void> => {
  await axios.delete(`${API_URL}/webauthn/credentials/${encodeURIComponent(credentialId)}`, {
    headers: authHeaders(),
  })
}
