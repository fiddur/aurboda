type ToolArguments = Record<string, unknown>

export interface RetiredTool {
  /** The tool that took over. */
  tool: string
  /** The old arguments as that tool takes them. */
  toArguments: (old: ToolArguments) => ToolArguments
}

/** The arguments the old tool had. It ignored any other, which the new tool may refuse. */
const keep =
  (...names: string[]) =>
  (old: ToolArguments): ToolArguments =>
    Object.fromEntries(Object.entries(old).filter(([name]) => names.includes(name)))

const mergedInto = (
  tool: string,
  fixed: ToolArguments,
  toArguments: RetiredTool['toArguments'] = keep(),
): RetiredTool => ({ tool, toArguments: (old) => ({ ...toArguments(old), ...fixed }) })

const syncWindow = keep('full_resync', 'start_date')

/**
 * Tools that are gone, by name. An assistant can have a tool list from before, so a call to one still answers, as a call
 * to the tool that took over. Listed for people in `docs/mcp-server.md`, "Old tool names".
 */
export const RETIRED_TOOLS: Readonly<Record<string, RetiredTool>> = {
  get_dropbox_folder: mergedInto('get_source_connection', { provider: 'dropbox' }),
  get_nextcloud_connection: mergedInto('get_source_connection', { provider: 'nextcloud' }),
  get_outbound_sync_history: mergedInto('get_outbound_sync', { view: 'history' }, keep('limit', 'tz')),
  list_nextcloud_calendars: mergedInto('list_nextcloud', { kind: 'calendars' }),
  list_nextcloud_contacts: mergedInto('list_nextcloud', { kind: 'contacts' }),
  list_nextcloud_folders: mergedInto('list_nextcloud', { kind: 'folders' }, keep('path')),
  set_dropbox_folder: mergedInto('set_import_folder', { provider: 'dropbox' }, keep('folder_path')),
  set_nextcloud_files_folder: mergedInto('set_import_folder', { provider: 'nextcloud' }, keep('folder_path')),
  sync_calendars: mergedInto('sync_source', { provider: 'calendar' }, keep('full_resync')),
  sync_dropbox: mergedInto('sync_source', { provider: 'dropbox' }),
  sync_garmin: mergedInto('sync_source', { provider: 'garmin' }, syncWindow),
  sync_gravl: mergedInto('sync_source', { provider: 'gravl' }, syncWindow),
  sync_home_assistant: mergedInto('sync_source', { provider: 'home_assistant' }, syncWindow),
  sync_lastfm: mergedInto('sync_source', { provider: 'lastfm' }, syncWindow),
  sync_nextcloud: mergedInto('sync_source', { provider: 'nextcloud' }),
  sync_oura: mergedInto('sync_source', { provider: 'oura' }, syncWindow),
  sync_rescuetime: mergedInto('sync_source', { provider: 'rescuetime' }, syncWindow),
  sync_strava: mergedInto('sync_source', { provider: 'strava' }, keep('full_resync')),
  sync_wahoo: mergedInto('sync_source', { provider: 'wahoo' }),
  sync_weather: mergedInto('sync_source', { provider: 'weather' }, syncWindow),
  sync_withings: mergedInto('sync_source', { provider: 'withings' }, syncWindow),
}

export const retiredTool = (name: unknown): RetiredTool | undefined =>
  typeof name === 'string' && Object.hasOwn(RETIRED_TOOLS, name) ? RETIRED_TOOLS[name] : undefined
