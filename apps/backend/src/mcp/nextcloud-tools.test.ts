import { describe, expect, test, vi } from 'vitest'

import type { McpServer } from './helpers.ts'

import { NextcloudApiError, NextcloudInputError } from '../integrations/nextcloud/errors.ts'
import { type NextcloudToolService, registerNextcloudTools } from './nextcloud-tools.ts'

type ToolHandler = (
  params: Record<string, unknown>,
) => Promise<{ content: { text: string }[]; isError?: boolean }>

const setup = (nextcloud?: NextcloudToolService) => {
  const tools = new Map<string, ToolHandler>()
  const server = {
    tool: (name: string, _description: string, _shape: unknown, handler: ToolHandler) =>
      tools.set(name, handler),
  } as unknown as McpServer
  registerNextcloudTools(server, 'alice', nextcloud)
  return async (name: string, params: Record<string, unknown> = {}) => {
    const handler = tools.get(name)
    if (!handler) throw new Error(`no tool ${name}`)
    const { content, isError } = await handler(params)
    return { isError, text: content[0]?.text ?? '' }
  }
}

const service = () => ({
  disconnect: vi.fn(async () => ({ revoked: true, success: true })),
  getConnection: vi.fn(async () => ({ connected: true, success: true })),
  getFilesFolder: vi.fn(async () => ({ folder_path: '/Sport', success: true })),
  linkContacts: vi.fn(async () => ({ data: [], failed: [], success: true })),
  listCalendars: vi.fn(async () => ({ data: [], success: true })),
  listContacts: vi.fn(async () => ({ addressbooks: [], data: [], success: true })),
  listFolders: vi.fn(async () => ({ folders: [], path: '/Sport', success: true })),
  pollLogin: vi.fn(async () => ({ connected: false, status: 'pending' as const, success: true })),
  setCalendars: vi.fn(async () => ({ data: [], success: true })),
  setFilesFolder: vi.fn(async () => ({ folder_path: '/Sport', success: true })),
  startLogin: vi.fn(async () => ({
    expires_at: 'then',
    login_url: 'https://cloud.example.org/a',
    success: true,
  })),
  startSync: vi.fn(async () => 'syncing' as const),
  unlinkContact: vi.fn(async () => true),
})

describe('the Nextcloud tools', () => {
  test('answer what the service does', async () => {
    const nextcloud = service()
    const call = setup(nextcloud)
    expect(JSON.parse((await call('get_nextcloud_connection')).text)).toEqual({
      connected: true,
      success: true,
    })
    expect(JSON.parse((await call('poll_nextcloud_login')).text)).toMatchObject({ status: 'pending' })
    expect(JSON.parse((await call('disconnect_nextcloud')).text)).toMatchObject({ revoked: true })
    expect(JSON.parse((await call('list_nextcloud_calendars')).text)).toEqual({ data: [], success: true })
    expect(JSON.parse((await call('sync_nextcloud')).text)).toEqual({ status: 'syncing', success: true })

    await call('start_nextcloud_login', { server_url: 'cloud.example.org' })
    expect(nextcloud.startLogin).toHaveBeenCalledWith('alice', 'cloud.example.org')
    await call('set_nextcloud_calendars', { hrefs: ['/a/'] })
    expect(nextcloud.setCalendars).toHaveBeenCalledWith('alice', ['/a/'])
  })

  test('list, link and unlink contacts', async () => {
    const nextcloud = service()
    const call = setup(nextcloud)
    expect(JSON.parse((await call('list_nextcloud_contacts')).text)).toEqual({
      addressbooks: [],
      data: [],
      success: true,
    })
    const body = { contacts: [{ addressbook_href: '/a/', uid: 'u1' }], notify_days_before: 3 }
    expect(JSON.parse((await call('link_nextcloud_contacts', body)).text)).toMatchObject({ failed: [] })
    expect(nextcloud.linkContacts).toHaveBeenCalledWith('alice', body)

    expect(JSON.parse((await call('unlink_nextcloud_contact', { person_id: 'p1' })).text)).toEqual({
      success: true,
    })
    expect(nextcloud.unlinkContact).toHaveBeenCalledWith('alice', 'p1')
    nextcloud.unlinkContact.mockResolvedValue(false)
    expect(await call('unlink_nextcloud_contact', { person_id: 'p1' })).toEqual({
      isError: true,
      text: 'This person is not linked to a contact',
    })
  })

  test('read, browse to and choose the folder of activity files', async () => {
    const nextcloud = service()
    const call = setup(nextcloud)
    expect(JSON.parse((await call('get_nextcloud_files_folder')).text)).toEqual({
      folder_path: '/Sport',
      success: true,
    })
    await call('list_nextcloud_folders', { path: '/Sport' })
    expect(nextcloud.listFolders).toHaveBeenCalledWith('alice', '/Sport')
    await call('set_nextcloud_files_folder', { folder_path: null })
    expect(nextcloud.setFilesFolder).toHaveBeenCalledWith('alice', null)
  })

  test('answer an error with its reason', async () => {
    const nextcloud = service()
    nextcloud.listCalendars.mockRejectedValue(new NextcloudInputError('Nextcloud is not connected'))
    nextcloud.pollLogin.mockRejectedValue(new NextcloudApiError('Nextcloud answered 503', 503))
    const call = setup(nextcloud)
    expect(await call('list_nextcloud_calendars')).toEqual({
      isError: true,
      text: 'Nextcloud is not connected',
    })
    expect(await call('poll_nextcloud_login')).toEqual({ isError: true, text: 'Nextcloud answered 503' })
  })

  test('say so when the server has no Nextcloud integration', async () => {
    expect(await setup()('get_nextcloud_connection')).toMatchObject({ isError: true })
  })
})
