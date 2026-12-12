import { describe, expect, test, vi } from 'vitest'

import type { HealthBridgeCentralApi } from '../services/central-health-bridge.ts'
import type { McpServer } from './helpers.ts'

import { registerHealthBridgeTools } from './health-bridge-tools.ts'

type ToolHandler = (
  params: Record<string, unknown>,
) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>

const DEVICE_ID = '0b6c1f0e-3f7e-4a43-9a51-3c1d7d1f2a10'

const setup = (centralDb: Partial<HealthBridgeCentralApi> = {}) => {
  const tools = new Map<string, ToolHandler>()
  const server = {
    tool: (name: string, _desc: string, _shape: unknown, handler: ToolHandler) => {
      tools.set(name, handler)
    },
  } as unknown as McpServer
  const audit = vi.fn()
  const db = {
    createHealthBridgeInvitationWithinLimit: vi.fn(async () => ({
      expires_at: new Date(),
      id: 'i',
      username: 'alice',
    })),
    deleteHealthBridgeDevice: vi.fn(async (_user: string, id: string) =>
      id === DEVICE_ID ? { id, name: 'iPhone' } : null,
    ),
    findHealthBridgeDeviceByCredentialHash: vi.fn(async () => null),
    listHealthBridgeDevices: vi.fn(async () => []),
    redeemHealthBridgeInvitation: vi.fn(),
    setHealthBridgeSleepResetEpoch: vi.fn(async () => {}),
    touchHealthBridgeDevice: vi.fn(async () => {}),
    ...centralDb,
  } as HealthBridgeCentralApi
  registerHealthBridgeTools(server, 'alice', {
    audit,
    pairing: {
      apiBaseUrl: 'https://aurboda.example/api',
      centralDb: db,
      isDeletedUser: () => false,
      now: () => new Date('2026-12-10T16:00:00Z'),
    },
  })
  return { audit, db, tools }
}

const call = async (tools: Map<string, ToolHandler>, name: string, params: Record<string, unknown> = {}) => {
  const result = await tools.get(name)!(params)
  return { isError: result.isError ?? false, text: result.content[0]!.text }
}

describe('Health Bridge MCP tools', () => {
  test('registers the three tools', () => {
    expect([...setup().tools.keys()].sort()).toEqual([
      'create_health_bridge_pairing',
      'list_health_bridge_devices',
      'revoke_health_bridge_device',
    ])
  })

  test('create_health_bridge_pairing answers the invitation and its link, and audits without the secret', async () => {
    const { audit, tools } = setup()
    const { isError, text } = await call(tools, 'create_health_bridge_pairing', { device_name: 'Work phone' })
    expect(isError).toBe(false)
    const body = JSON.parse(text)
    expect(body).toMatchObject({
      expires_at: '2026-12-10T16:20:00.000Z',
      invitation: {
        label: 'Aurboda (aurboda.example)',
        schema_id: 'health_bridge.receiver_pairing_invitation.v2',
      },
      success: true,
    })
    expect(body.link).toMatch(/^healthbridge:\/\/pair\?payload=/)
    expect(audit).toHaveBeenCalledWith('alice', 'Health Bridge pairing created', {
      device_name: 'Work phone',
      label: 'Aurboda (aurboda.example)',
    })
    expect(JSON.stringify(audit.mock.calls)).not.toContain(body.invitation.invitation_secret)
  })

  test('create_health_bridge_pairing refuses an invalid server URL', async () => {
    const { db, tools } = setup()
    const { isError, text } = await call(tools, 'create_health_bridge_pairing', { server_url: 'ftp://x' })
    expect(isError).toBe(true)
    expect(text).toContain('server_url')
    expect(db.createHealthBridgeInvitationWithinLimit).not.toHaveBeenCalled()
  })

  test('list_health_bridge_devices lists them', async () => {
    const { tools } = setup()
    expect(JSON.parse((await call(tools, 'list_health_bridge_devices')).text)).toEqual({
      devices: [],
      success: true,
    })
  })

  test('revoke_health_bridge_device revokes and audits, or says it found none', async () => {
    const { audit, tools } = setup()
    expect(await call(tools, 'revoke_health_bridge_device', { id: DEVICE_ID })).toEqual({
      isError: false,
      text: JSON.stringify({ success: true }, null, 2),
    })
    expect(audit).toHaveBeenCalledWith('alice', 'Health Bridge device revoked', {
      id: DEVICE_ID,
      name: 'iPhone',
    })
    expect(
      (await call(tools, 'revoke_health_bridge_device', { id: '6f1c2a4b-9d3e-4f5a-8b7c-1d2e3f4a5b6c' }))
        .isError,
    ).toBe(true)
  })
})
