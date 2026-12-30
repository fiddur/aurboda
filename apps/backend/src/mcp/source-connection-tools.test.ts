import { describe, expect, test, vi } from 'vitest'

import type { McpServer } from './helpers.ts'

import { NextcloudInputError } from '../integrations/nextcloud/errors.ts'
import { registerSourceConnectionTools, type SourceConnectionToolDeps } from './source-connection-tools.ts'

type ToolHandler = (
  params: Record<string, unknown>,
) => Promise<{ content: { text: string }[]; isError?: boolean }>

const setup = (deps: SourceConnectionToolDeps = {}) => {
  const tools = new Map<string, ToolHandler>()
  const server = {
    tool: (name: string, _description: string, _shape: unknown, handler: ToolHandler) =>
      tools.set(name, handler),
  } as unknown as McpServer
  registerSourceConnectionTools(server, 'alice', deps)
  return async (name: string, params: Record<string, unknown>) => {
    const { content, isError } = await tools.get(name)!(params)
    return { isError, text: content[0]?.text ?? '' }
  }
}

const dropboxFolder = { connected: true, folder_path: '/Rides', success: true }

const services = () => ({
  dropbox: { getFolder: vi.fn(async () => dropboxFolder), setFolder: vi.fn(async () => dropboxFolder) },
  nextcloud: {
    getConnection: vi.fn(async () => ({ connected: false, success: true })),
    setFilesFolder: vi.fn(async () => ({ folder_path: '/Sport', success: true })),
  },
})

describe('get_source_connection', () => {
  test('answers what the service of the provider does', async () => {
    const call = setup(services())
    expect(JSON.parse((await call('get_source_connection', { provider: 'dropbox' })).text)).toEqual(
      dropboxFolder,
    )
    expect(JSON.parse((await call('get_source_connection', { provider: 'nextcloud' })).text)).toEqual({
      connected: false,
      success: true,
    })
  })

  test.each([
    ['dropbox', 'Dropbox integration is not available on this server.'],
    ['nextcloud', 'Nextcloud integration is not available on this server.'],
  ])('says so when the server has no %s integration', async (provider, text) => {
    const call = setup()
    expect(await call('get_source_connection', { provider })).toEqual({ isError: true, text })
    expect(await call('set_import_folder', { folder_path: '/Rides', provider })).toEqual({
      isError: true,
      text,
    })
  })
})

describe('set_import_folder', () => {
  test('stores the path as the REST body of the provider reads it', async () => {
    const deps = services()
    const call = setup(deps)
    const dropbox = await call('set_import_folder', { folder_path: '/Rides/', provider: 'dropbox' })
    expect(JSON.parse(dropbox.text)).toEqual(dropboxFolder)
    expect(deps.dropbox.setFolder).toHaveBeenCalledWith('alice', '/Rides')
    const nextcloud = await call('set_import_folder', { folder_path: '/Sport/', provider: 'nextcloud' })
    expect(JSON.parse(nextcloud.text)).toEqual({ folder_path: '/Sport', success: true })
    expect(deps.nextcloud.setFilesFolder).toHaveBeenCalledWith('alice', '/Sport')
  })

  test('null imports none from Nextcloud, and is an error for Dropbox', async () => {
    const deps = services()
    const call = setup(deps)
    await call('set_import_folder', { folder_path: null, provider: 'nextcloud' })
    expect(deps.nextcloud.setFilesFolder).toHaveBeenCalledWith('alice', null)
    expect(await call('set_import_folder', { folder_path: null, provider: 'dropbox' })).toEqual({
      isError: true,
      text: 'provider "dropbox" always imports from a folder: give a folder_path, / for all files.',
    })
    expect(deps.dropbox.setFolder).not.toHaveBeenCalled()
  })

  test.each([
    ['dropbox', 'Rides', 'A Dropbox folder path starts with /'],
    [
      'nextcloud',
      '/Sport/../x',
      'Must be a path such as /Sport/Rides, starting with / and without . or .. in it',
    ],
  ])('refuses a path that %s cannot have', async (provider, folder_path, text) => {
    const deps = services()
    expect(await setup(deps)('set_import_folder', { folder_path, provider })).toEqual({ isError: true, text })
    expect(deps.dropbox.setFolder).not.toHaveBeenCalled()
    expect(deps.nextcloud.setFilesFolder).not.toHaveBeenCalled()
  })

  test('answers a refusal of the Nextcloud service with its reason', async () => {
    const deps = services()
    deps.nextcloud.setFilesFolder.mockRejectedValue(new NextcloudInputError('Nextcloud is not connected'))
    expect(await setup(deps)('set_import_folder', { folder_path: '/Sport', provider: 'nextcloud' })).toEqual({
      isError: true,
      text: 'Nextcloud is not connected',
    })
  })
})
