import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js'

import type { McpServer } from './helpers.ts'

import { isMutatingMcpTool, READING_MCP_TOOLS } from '../services/usage-channel.ts'
import { registeredTools } from './tool-catalogue.ts'

/**
 * MCP tool annotations, decided from the tool's name. Read vs write is `isMutatingMcpTool`, the same
 * split the read-only account gate and usage recording use, with the exceptions named in
 * `CREDENTIAL_TOOLS`. Only tools
 * that lose data are destructive: an edit (`update_`, `set_`, `rename_`) can be undone by another
 * edit, a delete or a merge cannot. Read tools spell out `destructiveHint: false` although the spec
 * ignores it beside `readOnlyHint`: Gemini applies the spec's default of `true` and files them as
 * Write/Delete otherwise.
 */

export const READ_ONLY_TOOL_PREFIXES = [
  'check_',
  'describe_',
  'discover_',
  'find_',
  'get_',
  'list_',
  'preview_',
  'query_',
  'search_',
] as const

export const READ_ONLY_TOOLS = new Set(['export_article_markdown', ...READING_MCP_TOOLS])

/** They change no data, so an expired plan still allows them, but what they answer is a credential. */
export const CREDENTIAL_TOOLS = new Set(['export_data_dump'])

export const DESTRUCTIVE_TOOL_PREFIXES = [
  'clear_',
  'delete_',
  'disconnect_',
  'leave_',
  'merge_',
  'reject_',
  'remove_',
  'reset_',
  'revoke_',
] as const

export const DESTRUCTIVE_TOOLS = new Set(['resnapshot_meals_for_food_item'])

export const IDEMPOTENT_TOOL_PREFIXES = [
  'ack_',
  'approve_',
  'boost_',
  'clear_',
  'delete_',
  'disconnect_',
  'dismiss_',
  'follow_',
  'hide_',
  'join_',
  'leave_',
  'like_',
  'mark_',
  'match_',
  'recalculate_',
  'recategorize_',
  'reject_',
  'remove_',
  'rename_',
  'reset_',
  'restore_',
  'resnapshot_',
  'resolve_',
  'revoke_',
  'set_',
  'skip_',
  'subscribe_',
  'unboost_',
  'unfollow_',
  'unhide_',
  'unlike_',
  'unlink_',
  'update_',
] as const

export const OPEN_WORLD_TOOL_PREFIXES = ['sync_'] as const

export const OPEN_WORLD_TOOLS = new Set([
  'add_challenge_comment',
  'add_oidc_provider',
  'add_recipe_site',
  'add_relay',
  'approve_follower',
  'boost_timeline_post',
  'connect_recipe_site',
  'create_article',
  'create_text_post',
  'delete_feed_post',
  'disconnect_nextcloud',
  'disconnect_recipe_site',
  'discover_challenges',
  'find_food_by_barcode',
  'follow_actor',
  'follow_tag',
  'get_challenge_standings',
  'get_challenge_thread',
  'get_joined_challenge',
  'get_timeline_replies',
  'import_activitywatch_categories',
  'import_recipe',
  'join_challenge',
  'leave_challenge',
  'like_timeline_post',
  'link_nextcloud_contacts',
  'list_home_assistant_entities',
  'list_joined_challenges',
  'list_nextcloud_calendars',
  'list_nextcloud_contacts',
  'list_nextcloud_folders',
  'match_recipe_ingredients',
  'poll_nextcloud_login',
  'preview_challenge',
  'preview_recipe',
  'publish_article_draft',
  'reject_follower',
  'remove_recipe_site',
  'remove_relay',
  'reply_to_timeline_post',
  'resend_post_updates',
  'resolve_fediverse_url',
  'resync_garmin_activity_detail',
  'search_recipes',
  'send_email_verification',
  'send_test_push',
  'set_nextcloud_calendars',
  'set_nextcloud_files_folder',
  'share_activity',
  'share_challenge',
  'share_dashboard_period',
  'share_exercise',
  'start_livsmedelsverket_import',
  'start_nextcloud_login',
  'subscribe_withings_push',
  'unboost_timeline_post',
  'unfollow_actor',
  'unfollow_tag',
  'unlike_timeline_post',
  'update_article',
  'update_feed_post',
  'update_oidc_provider',
  'update_user_settings',
])

const startsWithAny = (name: string, prefixes: readonly string[]): boolean =>
  prefixes.some((prefix) => name.startsWith(prefix))

const isOpenWorld = (name: string): boolean =>
  OPEN_WORLD_TOOLS.has(name) || startsWithAny(name, OPEN_WORLD_TOOL_PREFIXES)

export const toolAnnotations = (name: string): ToolAnnotations | undefined => {
  const openWorldHint = isOpenWorld(name)
  if (isMutatingMcpTool(name) || CREDENTIAL_TOOLS.has(name)) {
    return {
      destructiveHint: DESTRUCTIVE_TOOLS.has(name) || startsWithAny(name, DESTRUCTIVE_TOOL_PREFIXES),
      idempotentHint: startsWithAny(name, IDEMPOTENT_TOOL_PREFIXES),
      openWorldHint,
      readOnlyHint: false,
    }
  }
  if (READ_ONLY_TOOLS.has(name) || startsWithAny(name, READ_ONLY_TOOL_PREFIXES)) {
    return { destructiveHint: false, idempotentHint: true, openWorldHint, readOnlyHint: true }
  }
  return undefined
}

export const annotateTools = (server: McpServer): void => {
  for (const [name, tool] of Object.entries(registeredTools(server))) {
    const annotations = toolAnnotations(name)
    if (annotations) tool.update({ annotations })
  }
}
