import { isSourceTokenScope, MCP_TWINS, toolNeeds } from '@aurboda/api-spec'
import { describe, expect, test } from 'vitest'

import { isMutatingMcpTool } from '../services/usage-channel.ts'

/** They change nothing of yours, but show what is not read: ways into the account, or what is on another server. */
const READING_TOOLS_WITH_ANOTHER_NEED = {
  check_archive_import_paths: ['write:sources'],
  export_data_dump: ['unlisted'],
  find_food_by_barcode: ['write:food'],
  get_dropbox_folder: ['write:sources'],
  get_my_email: ['account'],
  get_nextcloud_connection: ['write:sources'],
  list_connected_apps: ['account'],
  list_home_assistant_entities: ['write:sources'],
  list_nextcloud_calendars: ['write:sources'],
  list_nextcloud_contacts: ['write:sources'],
  list_nextcloud_folders: ['write:sources'],
  list_push_subscriptions: ['account'],
  match_recipe_ingredients: ['write:food'],
  preview_recipe: ['write:food'],
  query_audit_log: ['account'],
  search_recipes: ['write:food'],
}

describe('what a tool asks of a token, against what it does', () => {
  const tools = Object.keys(MCP_TWINS)

  test('no tool that changes something opens with read', () => {
    expect(tools.filter((tool) => toolNeeds(tool)?.includes('read')).length).toBeGreaterThan(100)
    expect(tools.filter((tool) => isMutatingMcpTool(tool) && toolNeeds(tool)?.includes('read'))).toEqual([])
  })

  test('no tool asks for a source scope, so a token used at /mcp is never offered to be limited to a source', () => {
    expect(tools.filter((tool) => toolNeeds(tool)?.some(isSourceTokenScope))).toEqual([])
  })

  test('every tool that only reads opens with read or admin, except those named here', () => {
    const others = tools
      .filter((tool) => !isMutatingMcpTool(tool))
      .map((tool) => [tool, toolNeeds(tool)] as const)
      .filter(([, needs]) => needs?.length !== 1 || (needs[0] !== 'read' && needs[0] !== 'admin'))
    expect(Object.fromEntries(others)).toEqual(READING_TOOLS_WITH_ANOTHER_NEED)
  })
})
