import { createHealthBridgePairingBodySchema } from '@aurboda/api-spec'
import { z } from 'zod'

import {
  CREATE_PAIRING_ERRORS,
  createPairing,
  type HealthBridgePairingDeps,
  listDevices,
  revokeDevice,
} from '../services/health-bridge-pairing.ts'
import { errorResponse, jsonResponse, type McpServer } from './helpers.ts'

export interface HealthBridgeToolsDeps {
  pairing: HealthBridgePairingDeps
  /** The account's audit log; never given a secret. */
  audit: (user: string, message: string, details: Record<string, unknown>) => void
}

const ABOUT =
  'Health Bridge is an iPhone app that reads Apple Health and uploads it to a receiver it is paired with; Aurboda is such a receiver.'

export const registerHealthBridgeTools = (server: McpServer, user: string, deps: HealthBridgeToolsDeps) => {
  server.tool(
    'create_health_bridge_pairing',
    `Create an invitation that pairs the Health Bridge iPhone app with this account. ${ABOUT} Answers the invitation and its healthbridge://pair link, to open on the iPhone or show as a QR code. The invitation holds a single-use secret, shown only here, and expires in 20 minutes; at most 10 may be open at once. server_url is the base URL the phone reaches this API at (default: the server's configured API URL), for example a LAN address.`,
    { ...createHealthBridgePairingBodySchema.shape },
    async (params) => {
      const result = await createPairing(deps.pairing, user, params)
      if (!result.ok) return errorResponse(CREATE_PAIRING_ERRORS[result.reason])
      deps.audit(user, 'Health Bridge pairing created', {
        device_name: params.device_name ?? null,
        label: result.invitation.label,
      })
      return jsonResponse({
        expires_at: result.expires_at,
        invitation: result.invitation,
        link: result.link,
        success: true,
      })
    },
  )

  server.tool(
    'list_health_bridge_devices',
    `List the iPhones paired with this account through Health Bridge, newest first: id, name, platform, when paired and when last used. ${ABOUT} Their credentials are never listed.`,
    {},
    async () => jsonResponse({ devices: await listDevices(deps.pairing, user), success: true }),
  )

  server.tool(
    'revoke_health_bridge_device',
    'Revoke an iPhone paired through Health Bridge, by its id from list_health_bridge_devices. Its credential stops working at once and cannot be restored; the data it already sent is kept. Pairing it again takes a new invitation.',
    { id: z.string().uuid().describe('The device id, from list_health_bridge_devices') },
    async ({ id }) => {
      const revoked = await revokeDevice(deps.pairing, user, id)
      if (!revoked) return errorResponse('Health Bridge device not found')
      deps.audit(user, 'Health Bridge device revoked', { id: revoked.id, name: revoked.name })
      return jsonResponse({ success: true })
    },
  )
}
