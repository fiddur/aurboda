import { describe, expect, test } from 'vitest'

import { classifyClient, isMutatingMcpTool, mcpToolCallNames } from './usage-channel.ts'

describe('classifyClient', () => {
  test('trusts the client header first', () => {
    expect(classifyClient({ 'user-agent': 'curl/8.0', 'x-aurboda-client': 'web' })).toBe('web')
    expect(classifyClient({ 'user-agent': 'Mozilla/5.0', 'x-aurboda-client': 'android' })).toBe('android')
    expect(classifyClient({ 'x-aurboda-client': 'Android' })).toBe('android')
  })

  test('ignores an unknown client header value', () => {
    expect(classifyClient({ 'user-agent': 'curl/8.0', 'x-aurboda-client': 'toaster' })).toBe('api')
  })

  test('falls back to the user agent', () => {
    expect(classifyClient({ 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) Firefox/140.0' })).toBe('web')
    expect(classifyClient({ 'user-agent': 'Dalvik/2.1.0 (Linux; U; Android 15; Pixel 8)' })).toBe('android')
    expect(classifyClient({ 'user-agent': 'okhttp/4.12.0' })).toBe('android')
    expect(classifyClient({ 'user-agent': 'Ktor client' })).toBe('android')
  })

  test('anything else is the API', () => {
    expect(classifyClient({ 'user-agent': 'python-requests/2.32' })).toBe('api')
    expect(classifyClient({})).toBe('api')
  })
})

describe('isMutatingMcpTool', () => {
  test.each([
    'add_metric',
    'create_challenge',
    'update_meal',
    'delete_note',
    'set_tag_mapping',
    'merge_routes',
    'sync_source',
    'reprocess_garmin_pushes',
    'resync_garmin_activity_detail',
    'start_livsmedelsverket_import',
    'ack_outbound_sync',
    'unfollow_actor',
    'resnapshot_meals_for_food_item',
    'publish_article_draft',
    'resend_post_updates',
    'hide_public_tag_post',
    'unhide_public_tag_post',
    'submit_check_in',
    'restore_check_in',
    'start_archive_import',
    'import_archive_file',
    'complete_archive_import',
    'leave_challenge',
    'remove_challenge_member',
    'reset_dashboard_layout',
    'set_dashboard_layout',
    'start_activity',
    'stop_activity',
    'create_health_bridge_pairing',
    'revoke_health_bridge_device',
    'match_routes',
    'match_segment',
    'scan_suggested_segments',
    'disconnect_nextcloud',
    'poll_nextcloud_login',
    'link_nextcloud_contacts',
    'unlink_nextcloud_contact',
    'set_import_folder',
  ])('%s mutates', (name) => {
    expect(isMutatingMcpTool(name)).toBe(true)
  })

  test.each([
    'get_latest_sleep',
    'query_metrics',
    'list_activity_types',
    'describe_tools',
    'preview_deduction_rule',
    'list_challenges',
    'get_challenge',
    'preview_article',
    'export_article_markdown',
    'list_due',
    'query_check_ins',
    'list_archive_import_sources',
    'list_archive_imports',
    'get_post_replies',
    'get_dashboard_layout',
    'get_recent_activities',
    'query_screen_time',
    'list_health_bridge_devices',
    'list_nextcloud',
    'get_nextcloud_files_folder',
    'get_source_connection',
    'match_recipe_ingredients',
  ])('%s reads', (name) => {
    expect(isMutatingMcpTool(name)).toBe(false)
  })
})

describe('mcpToolCallNames', () => {
  test('names the tools a single message or a batch calls', () => {
    expect(
      mcpToolCallNames({ id: 1, jsonrpc: '2.0', method: 'tools/call', params: { name: 'get_trend' } }),
    ).toEqual(['get_trend'])
    expect(
      mcpToolCallNames([
        { id: 1, jsonrpc: '2.0', method: 'initialize' },
        { id: 2, jsonrpc: '2.0', method: 'tools/list' },
        { id: 3, jsonrpc: '2.0', method: 'tools/call', params: { name: 'add_note' } },
        { id: 4, jsonrpc: '2.0', method: 'tools/call', params: {} },
      ]),
    ).toEqual(['add_note'])
  })

  test('is empty for a body that is no JSON-RPC message', () => {
    expect(mcpToolCallNames(undefined)).toEqual([])
    expect(mcpToolCallNames('tools/call')).toEqual([])
  })
})
