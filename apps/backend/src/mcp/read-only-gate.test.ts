import { isAllowedWhenReadOnly, MCP_TWINS, OPERATIONS_BY_SCOPE } from '@aurboda/api-spec'
import { describe, expect, test } from 'vitest'

import { isToolAllowedWhenReadOnly, readOnlyToolMessage } from './read-only-gate.ts'

describe('isToolAllowedWhenReadOnly', () => {
  test.each([
    'get_latest_sleep',
    'query_activities',
    'get_activity',
    'export_data_dump',
    'delete_my_account',
    'get_my_plan',
    'get_my_email',
    'set_my_email',
    'send_email_verification',
    'list_notifications',
    'mark_notifications_read',
    'set_notification_preference',
    'delete_push_subscription',
    'send_test_push',
    'list_reminders',
    'get_note',
    'get_journal_context',
    'get_note_neighbors',
    'search_notes',
    'list_note_revisions',
    'list_note_tags',
    'list_note_link_suggestions',
    'list_check_in_forms',
    'list_check_in_templates',
    'query_check_ins',
    'query_test_runs',
    'list_due',
    'get_note_attachment',
    'list_deleted_note_attachments',
    'list_note_templates',
    'get_check_in_adherence',
    'list_people',
    'get_person',
    'list_important_dates',
    'list_posts',
    'list_follows',
    'get_post_replies',
    'get_challenge',
    'list_person_activities',
    'list_health_bridge_devices',
    'revoke_health_bridge_device',
    'list_connected_apps',
    'disconnect_app',
    'match_recipe_ingredients',
  ])('allows %s', (name) => expect(isToolAllowedWhenReadOnly(name)).toBe(true))

  test.each([
    'add_metric',
    'update_activity',
    'delete_note',
    'sync_source',
    'set_tag_mapping',
    'run_notification_action',
    'skip_autoshare',
    'add_reminder',
    'update_reminder',
    'delete_reminder',
    'restore_note',
    'merge_note_tags',
    'dismiss_note_link_suggestion',
    'dismiss_suggested_segment',
    'add_check_in_form',
    'update_check_in_form',
    'delete_check_in_form',
    'restore_check_in_form',
    'submit_check_in',
    'update_check_in',
    'delete_check_in',
    'restore_check_in',
    'delete_test_run',
    'restore_test_run',
    'add_note_attachment',
    'delete_note_attachment',
    'restore_note_attachment',
    'add_note_template',
    'update_note_template',
    'delete_note_template',
    'restore_note_template',
    'add_person',
    'update_person',
    'delete_person',
    'restore_person',
    'merge_people',
    'add_person_date',
    'update_person_date',
    'delete_person_date',
    'check_archive_import_paths',
    'create_health_bridge_pairing',
    'run_track_task',
    'run_source_task',
    'set_post_reaction',
    'follow_account',
    'update_outbound_sync',
  ])('refuses %s', (name) => expect(isToolAllowedWhenReadOnly(name)).toBe(false))
})

describe('a read-only account over REST', () => {
  const isAllowed = (operation: string) => {
    const [method = '', path = ''] = operation.split(' ')
    return isAllowedWhenReadOnly(method, path)
  }

  test('may do what it may do with the MCP tool of the same thing, and no more', () => {
    const differing = Object.entries(MCP_TWINS).filter(([tool, operations]) =>
      operations.some((operation) => isAllowed(operation) !== isToolAllowedWhenReadOnly(tool)),
    )
    expect(differing).toEqual([])
  })

  test('may do all that only reads', () => {
    expect(OPERATIONS_BY_SCOPE.read?.filter((operation) => !isAllowed(operation))).toEqual([])
  })
})

describe('readOnlyToolMessage', () => {
  test('names the payment link when there is one', () => {
    expect(readOnlyToolMessage({ error: 'Read-only', payment_url: 'https://pay.example' })).toBe(
      'Read-only. Renew it at https://pay.example',
    )
    expect(readOnlyToolMessage({ error: 'Read-only', payment_url: null })).toBe('Read-only.')
  })
})
