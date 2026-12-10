import type {
  BaseResponse,
  CreateHealthBridgePairingBody,
  CreateHealthBridgePairingResponse,
  HealthBridgeDevice,
  HealthBridgeDevicesResponse,
} from '@aurboda/api-spec'

import axios from 'axios'

import { API_URL } from '../../config'
import { auth } from '../auth'

const authHeaders = () => ({ Authorization: `Bearer ${auth.value.token}` })

/** The invitation holds a single-use secret: keep the answer in component state only. */
export const createHealthBridgePairing = async (
  body: CreateHealthBridgePairingBody,
): Promise<CreateHealthBridgePairingResponse> => {
  const response = await axios.post<CreateHealthBridgePairingResponse>(
    `${API_URL}/health-bridge/pairings`,
    body,
    { headers: authHeaders() },
  )
  return response.data
}

export const listHealthBridgeDevices = async (): Promise<HealthBridgeDevice[]> => {
  const response = await axios.get<HealthBridgeDevicesResponse>(`${API_URL}/health-bridge/devices`, {
    headers: authHeaders(),
  })
  return response.data.devices
}

export const revokeHealthBridgeDevice = async (id: string): Promise<void> => {
  await axios.delete<BaseResponse>(`${API_URL}/health-bridge/devices/${encodeURIComponent(id)}`, {
    headers: authHeaders(),
  })
}
