import type { ZodOpenApiPathsObject, ZodOpenApiResponseObject } from 'zod-openapi'

import { z } from 'zod'

import { baseResponseSchemaMeta } from '../schemas/common.ts'
import {
  createHealthBridgePairingBodySchema,
  createHealthBridgePairingResponseSchema,
  healthBridgeCapabilitiesSchema,
  healthBridgeDevicesResponseSchema,
  healthBridgeErrorSchema,
  healthBridgeHealthSchema,
  healthBridgePairingCompletionSchema,
  healthBridgeRedeemBodySchema,
} from '../schemas/health-bridge.ts'
import { errorResponse } from './responses.ts'

const DOCS = 'https://github.com/fiddur/aurboda/blob/main/docs/health-bridge.md'

const protocolNote = `The Health Bridge iPhone app's endpoint (see ${DOCS}); it answers the app's protocol shapes, not Aurboda's \`{ success, … }\` envelope.`

const protocolError = (description: string): ZodOpenApiResponseObject => ({
  content: { 'application/json': { schema: healthBridgeErrorSchema } },
  description,
})

export const paths: ZodOpenApiPathsObject = {
  '/health-bridge/devices': {
    get: {
      description:
        "List the signed-in user's iPhones paired with Health Bridge, newest first. Their credentials are never listed.",
      responses: {
        200: {
          content: { 'application/json': { schema: healthBridgeDevicesResponseSchema } },
          description: 'The paired devices',
        },
        401: errorResponse('Not authenticated'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'List Health Bridge devices',
      tags: ['Health Bridge'],
    },
  },
  '/health-bridge/devices/{id}': {
    delete: {
      description:
        'Revoke a paired Health Bridge device: its credential stops working at once and cannot be restored. The data it sent is kept. Allowed for a read-only account, since it is a security action.',
      requestParams: { path: z.object({ id: z.string().meta({ description: 'The device id' }) }) },
      responses: {
        200: {
          content: { 'application/json': { schema: baseResponseSchemaMeta } },
          description: 'Revoked',
        },
        401: errorResponse('Not authenticated'),
        404: errorResponse('No such device for this user'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Revoke a Health Bridge device',
      tags: ['Health Bridge'],
    },
  },
  '/health-bridge/health': {
    get: {
      description: `A health probe for the Health Bridge receiver. ${protocolNote}`,
      responses: {
        200: {
          content: { 'application/json': { schema: healthBridgeHealthSchema } },
          description: 'The receiver is up',
        },
      },
      summary: 'Health Bridge health probe',
      tags: ['Health Bridge'],
      'x-audience': 'webhook',
    },
  },
  '/health-bridge/pairings': {
    post: {
      description: `Create a pairing invitation for the Health Bridge iPhone app (see ${DOCS}). The response holds the invitation, with a single-use secret shown only here, and the \`healthbridge://pair\` link to open on the iPhone or show as a QR code. It expires in 20 minutes; a user may have at most 10 open invitations, and 20 paired devices.`,
      requestBody: { content: { 'application/json': { schema: createHealthBridgePairingBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: createHealthBridgePairingResponseSchema } },
          description: 'The invitation, with its secret',
        },
        400: errorResponse('Invalid body or server URL, or too many open pairing invitations'),
        401: errorResponse('Not authenticated'),
      },
      security: [{ bearerAuth: [] }],
      summary: 'Create a Health Bridge pairing',
      tags: ['Health Bridge'],
    },
  },
  '/health-bridge/v1/capabilities': {
    get: {
      description: `What this receiver accepts. Authenticates with \`Authorization: Bearer <device credential>\`, the credential the app registered when it redeemed its invitation (not an Aurboda token). ${protocolNote}`,
      responses: {
        200: {
          content: { 'application/json': { schema: healthBridgeCapabilitiesSchema } },
          description: 'The capabilities',
        },
        401: protocolError('No, a malformed, an unknown or a revoked device credential (`unauthorized`)'),
      },
      summary: 'Health Bridge receiver capabilities',
      tags: ['Health Bridge'],
      'x-audience': 'webhook',
    },
  },
  '/health-bridge/v1/pairing/redeem': {
    post: {
      description: `The Health Bridge app redeems a pairing invitation and registers the device credential it generated. Unauthenticated: the invitation secret is the authority. An invitation is single use; the same device retrying with the same credential gets the same answer. Pairing an installation again replaces its earlier credential. Every refusal is the same \`400\`; at most 5 attempts a minute per client address. ${protocolNote}`,
      requestBody: { content: { 'application/json': { schema: healthBridgeRedeemBodySchema } } },
      responses: {
        200: {
          content: { 'application/json': { schema: healthBridgePairingCompletionSchema } },
          description: 'Paired',
        },
        400: protocolError(
          'An unknown, expired or used invitation, a manual code, or a malformed or oversized body (`pairing_invitation_invalid`)',
        ),
        429: protocolError('Too many attempts from this address (`pairing_rate_limited`); see `Retry-After`'),
      },
      summary: 'Redeem a Health Bridge pairing invitation',
      tags: ['Health Bridge'],
      'x-audience': 'webhook',
    },
  },
}
