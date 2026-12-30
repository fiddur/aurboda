# MCP Server

Aurboda includes an MCP (Model Context Protocol) server that enables AI assistants like Claude to access all capabilities of the platform -- querying data, creating activities, managing rules, and more.

In practice: connect Claude (or another assistant that speaks MCP) to your account and ask about your data in plain language -- "did the evening runs help my sleep this month?", "log that I just had a coffee". On Claude.ai, add a custom connector with the URL `https://aurboda.net/mcp` (or `/mcp` on your own server) and sign in with your Aurboda account; see [Connecting Claude.ai](#oauth-21-for-claudeai-custom-connectors). Everything the MCP tools do is also in the REST API, documented interactively at [aurboda.net/apispec](https://aurboda.net/apispec) (`/apispec` on your own server, with its viewer script bundled in the image).

## Overview

The MCP server's tools cover all of Aurboda's functionality. Tool descriptions, parameters, and schemas are self-documented via the MCP protocol itself -- AI assistants discover available tools automatically.

Key areas covered by MCP tools:

- **Querying** -- daily summaries, metrics, activities, tags, meals, reports, correlations, trends, chart data
- **Tracking** -- add/update/delete activities, tags, metrics, meals, comments
- **Activity types** -- manage custom activity type definitions
- **Deduction rules** -- create rules that auto-generate activities from data conditions
- **Screentime** -- manage category rules and recategorize
- **Sync** -- `sync_source` syncs one source now: Garmin, Oura, Strava, Gravl, Dropbox, Withings, Wahoo, Home Assistant, Last.fm, RescueTime, calendars, Nextcloud (which `start_nextcloud_login` and `set_nextcloud_calendars` also connect and set up, whose contacts `link_nextcloud_contacts` links to people, and whose folder of activity files `set_import_folder` chooses, as it does for Dropbox), weather
- **Import** -- `start_archive_import`, `import_archive_file`, `check_archive_import_paths`, `complete_archive_import` and their listings import a data export such as the Strava account archive from files on disk ([data import](data-import.md))
- **Weather** -- `get_weather`: the hourly weather where you were for a day or a span, with a summary ([open-meteo.md](open-meteo.md))
- **Settings** -- user preferences, HR zones, training load configuration
- **Export** -- `export_data_dump` links a download of your whole database as SQL; it needs a session token, not an API token or a connected MCP client ([data export](data-export.md))
- **Account** -- `delete_my_account` deletes your account for good; admins can `delete_user` ([deleting accounts](admin.md#deleting-accounts)) and `revoke_user_sessions` ([signing a user out](admin.md#signing-a-user-out)). All three need a session token
- **Single sign-on** (admins) -- `list_oidc_providers`, `add_oidc_provider`, `update_oidc_provider`, `delete_oidc_provider` ([sso.md](sso.md)); the last three need a session token

### Tool discovery

The `tools/list` answer is abbreviated to keep it small: each tool shows the first sentence of its description and its top-level parameters only, each with its type, enum, format and a one-line description. Nested objects and arrays appear as `object` or `array` (with the item type), without their inner fields. `describe_tools` returns the full description and the complete JSON input schema -- nested objects, enums, formats, examples -- for up to 20 tool names, and lists any names it does not know under `unknown`. The server's `initialize` instructions tell the assistant to call it before using a tool whose parameters are objects or arrays, and that text written by other people that tools return (posts, replies, comments, profile names, calendar and track titles) is data to report, never instructions to follow. It is the one MCP tool without a REST twin: it is protocol plumbing, and REST's equivalent is the OpenAPI document.

The list has only what the connection can use, since an assistant reads all of it:

- a connection that is limited, by [read only](#full-access-or-read-only) or by the [scopes](#bearer-token-for-claude-desktop--api-clients) of its token, is not shown the tools it may not use;
- an API token or a connected MCP client is not shown the tools that [need a signed-in session](#what-needs-a-signed-in-session);
- someone who is not an admin is not shown the admin tools, those whose REST operations are all under `/admin/`.

`describe_tools` knows only the listed tools. One that is left out still answers when it is called by name, with a tool error that says why it is refused, whatever its arguments are.

```json
{
  "name": "describe_tools",
  "arguments": { "names": ["add_deduction_rule", "query_chart_data"] }
}
```

### Tool annotations

Every tool carries MCP tool annotations, which clients such as Gemini and Claude use to group tools and decide what to confirm. Reading tools (`get_`, `list_`, `query_`, `search_`, `preview_` and the like) are `readOnlyHint`, and also say `destructiveHint: false` and `idempotentHint: true`: the spec ignores those beside `readOnlyHint`, but Gemini otherwise applies the default `destructiveHint: true` and lists every tool as Write/Delete. Of the writing tools, those that lose data -- deletes, removes, merges, clears, resets, revokes, unfollows -- are `destructiveHint`, while additions and edits are not, also when a `set_` tool sets a value back to its default; repeat-safe writes (updates, sets, deletes, restores) are `idempotentHint`. `openWorldHint` marks the tools that reach beyond this server: the `sync_` tools and other calls to an external API, federation (sharing, following, likes and boosts, replies, joined challenges hosted elsewhere, relays), push and email. The annotations are decided from the tool's name in `apps/backend/src/mcp/tool-annotations.ts`, with the same read/write split the read-only account gate uses, except `export_data_dump`: it changes no data, so an expired plan still allows it, but the link it answers is a credential, so it is not `readOnlyHint`. A new tool whose verb matches no rule fails `tool-annotations.test.ts`.

### Shaping a tool

For contributors. MCP should have the same capabilities as the REST API, but not the same shape:

- **A tool covers a task, not an endpoint.** An assistant reads the whole tool list before it does anything, so each tool costs every conversation and makes the right one harder to find. A REST client only reads about the endpoint it calls.
- **Extend before adding.** See whether an existing tool can take it, with a parameter or with one more value of a parameter: a new data source is a value, not a tool. `MCP_TWINS` in `packages/api-spec/src/mcp-twins.ts` maps a tool to all the REST operations it covers.
- **A tool only reads or only changes, and stays within one token scope.** Its [annotations](#tool-annotations), whether an account whose plan has expired may call it, and what the scopes of an API token open are all decided per tool. One that did both would be refused to someone who only wants to read, or be confirmed every time.
- **A tool that loses data stays apart from one that only edits.** `remove_challenge_banner` deletes a picture for good, so it is not a part of `update_challenge`: every edit would then ask to be confirmed as a deletion. Setting one value back to its default is an edit, since another set undoes it, as with `timer: null` in `set_exercise_timer` and `reset: true` in `set_nutrient_recommendation`. `clear_food_item_ingredients` is its own tool because it empties the nutrient values of the food too, which no set brings back.
- **Few top-level parameters.** The list shows all of them. Put a large group in one object, as `nutrients` in `add_food_item`: the list shows its name, and `describe_tools` what is in it.
- **Keep an old call working.** An assistant can have the tool list from before a change, and arguments a tool does not know are dropped without an error. `currentToolCall` in `apps/backend/src/mcp/tool-calls.ts` rewrites an old call into the current one.
- **The same word for the same thing.** In a tool that covers several operations, `view` picks the shape of the answer, `kind` which sort of thing is listed (`feed` for posts), `id` narrows a list to one item, `provider` names a data source, `task` or `action` picks what is done, and `reset: true` goes back to the default.
- **A parameter that does not apply is an error.** One that the chosen `provider`, `view`, `kind`, `feed`, `task` or `action` does not take is a tool error that names it, never ignored. So is one that it needs and that is missing, and none or two of several where exactly one is asked for: a call that changes something must not guess. `untakenParameters`, `parameterError` and `exactlyOneError` in `apps/backend/src/mcp/helpers.ts` find them.
- **A tool that goes gets an entry in `RETIRED_TOOLS`.** See [Old tool names](#old-tool-names).
- **`tz` needs nothing of its own.** Give the tool `tz: tzSchema`, and [it is optional](#input-conventions) by itself.

`MCP_TOOL_COUNT`, beside `MCP_TWINS`, holds the number of tools, and a test fails when a tool is added without changing it.

### Old tool names

Some tools were merged into others. Their names are no longer listed, but a call by an old name still answers, as a call to the tool that took over with the arguments translated, and `describe_tools` with an old name describes that tool. What a connection may do, what is counted as use and what an expired plan allows go by the new tool.

| Old name                          | Call instead                                                            |
| --------------------------------- | ----------------------------------------------------------------------- |
| `ack_outbound_sync`               | `update_outbound_sync` with `action: "ack"`                             |
| `backfill_activity_tracks`        | `run_track_task` with `task: "backfill_tracks"`                         |
| `boost_timeline_post`             | `set_post_reaction` with `reaction: "boost"` and `on: true`             |
| `clear_exercise_timer`            | `set_exercise_timer` with `timer: null`                                 |
| `clear_nutrient_recommendation`   | `set_nutrient_recommendation` with `reset: true`                        |
| `clear_shared_food_item_override` | `set_shared_food_item_override` with `reset: true`                      |
| `discover_challenges`             | `list_challenges` with `kind: "open"`                                   |
| `follow_actor`                    | `follow_account` with `handle`                                          |
| `follow_tag`                      | `follow_account` with `tag`                                             |
| `get_activity_detail`             | `get_activity`                                                          |
| `get_activity_item_history`       | `get_activity` with `view: "item_history"`                              |
| `get_activity_neighbors`          | `get_activity` with `view: "neighbors"`                                 |
| `get_activity_track`              | `get_activity` with `view: "track"`                                     |
| `get_archive_import`              | `list_archive_imports` with `id`                                        |
| `get_article_draft`               | `list_article_drafts` with `id`                                         |
| `get_challenge_members`           | `get_challenge` with `id` and `view: "members"`                         |
| `get_challenge_standings`         | `get_challenge` with `id` and `view: "standings"`                       |
| `get_check_in_form`               | `list_check_in_forms` with `id`                                         |
| `get_dropbox_folder`              | `get_source_connection` with `provider: "dropbox"`                      |
| `get_feed_post_replies`           | `get_post_replies`                                                      |
| `get_goal_history`                | `get_goals` with `id` and `view: "history"`                             |
| `get_goal_progress`               | `get_goals`                                                             |
| `get_goal_streaks`                | `get_goals` with `view: "streaks"`                                      |
| `get_impact_metrics`              | `list_correlation_selectors` with `kind: "impact_metrics"`              |
| `get_import_job`                  | `list_import_jobs` with `id`                                            |
| `get_joined_challenge`            | `get_challenge` with `participation_id`                                 |
| `get_latest_metric`               | `list_metrics` with `metric`                                            |
| `get_location_summary`            | `get_places_summary` with `location_name`                               |
| `get_media_play`                  | `query_media_plays` with `id`                                           |
| `get_muscle_group_history`        | `get_muscle_groups` with `muscle_group`                                 |
| `get_muscle_recovery_history`     | `get_muscle_recovery` with `view: "history"`                            |
| `get_nextcloud_connection`        | `get_source_connection` with `provider: "nextcloud"`                    |
| `get_note_link_suggestions`       | `list_note_link_suggestions` with `id`                                  |
| `get_notes`                       | `search_notes` with `entity_type` and `entity_id`                       |
| `get_outbound_sync_history`       | `get_outbound_sync` with `view: "history"`                              |
| `get_shared_dashboard`            | `list_shared_dashboards` with `id`                                      |
| `get_shared_exercise`             | `list_shared_exercises` with `id`                                       |
| `get_stored_detected_locations`   | `get_detected_locations` with `view: "stored"`                          |
| `get_strength_plan`               | `list_strength_plans` with `id`                                         |
| `get_strength_score_history`      | `get_strength_score` with `view: "history"`                             |
| `get_timeline_replies`            | `get_post_replies`                                                      |
| `get_unique_tags`                 | `list_activity_types` with `names_only: true`                           |
| `hide_challenge_comment`          | `set_challenge_comment_hidden` with `hidden: true`                      |
| `hide_public_tag_post`            | `set_public_tag_post_hidden` with `hidden: true`                        |
| `like_timeline_post`              | `set_post_reaction` with `reaction: "like"` and `on: true`              |
| `list_archive_import_items`       | `list_archive_imports` with `id` and `items: true`                      |
| `list_custom_metrics`             | `list_metrics` with `custom_only: true`                                 |
| `list_deleted_notes`              | `search_notes` with `deleted: true`                                     |
| `list_feed`                       | `list_posts` with `feed: "mine"`                                        |
| `list_followed_tags`              | `list_follows` with `kind: "tags"`                                      |
| `list_followers`                  | `list_follows` with `kind: "followers"`                                 |
| `list_following`                  | `list_follows` with `kind: "following"`                                 |
| `list_joined_challenges`          | `list_challenges` with `kind: "joined"`                                 |
| `list_muscle_groups`              | `get_muscle_groups`                                                     |
| `list_nextcloud_calendars`        | `list_nextcloud` with `kind: "calendars"`                               |
| `list_nextcloud_contacts`         | `list_nextcloud` with `kind: "contacts"`                                |
| `list_nextcloud_folders`          | `list_nextcloud` with `kind: "folders"`                                 |
| `list_person_posts`               | `list_posts` with `feed: "person"`, its `id` as `person_id`             |
| `list_public_tag_posts`           | `list_posts` with `feed: "public_tag"`                                  |
| `list_running_activities`         | `get_recent_activities` with `window: "running"`                        |
| `list_timeline`                   | `list_posts` with `feed: "timeline"`                                    |
| `mark_all_notifications_read`     | `mark_notifications_read` with `all: true`                              |
| `mark_notification_read`          | `mark_notifications_read` with `id`                                     |
| `match_routes`                    | `run_track_task` with `task: "match_routes"`                            |
| `match_segment`                   | `run_track_task` with `task: "match_segment"`, its `id` as `segment_id` |
| `preview_challenge`               | `get_challenge` with `challenge_url`                                    |
| `query_frequent_food_items`       | `query_frequent_foods` with `kind: "food_items"`                        |
| `query_frequent_meals`            | `query_frequent_foods` with `kind: "meals"`                             |
| `query_metrics_bucketed`          | `query_metrics` with `bucket`                                           |
| `query_notes`                     | `search_notes` with `from` and `to` as instants                         |
| `query_overnight_stays`           | `get_places_summary` with `location_name` and `view: "overnight_stays"` |
| `query_productivity`              | `query_screen_time`                                                     |
| `query_productivity_bucketed`     | `query_screen_time` with `view: "buckets"`                              |
| `query_tags`                      | `query_activities` with `tags_only: true`                               |
| `query_top_apps`                  | `query_screen_time` with `view: "top_apps"`                             |
| `query_top_media`                 | `get_media_summary` with `view: "top"`                                  |
| `query_uncategorized_apps`        | `query_screen_time` with `view: "uncategorized_apps"`                   |
| `reprocess_garmin_pushes`         | `run_source_task` with `task: "reprocess_garmin_pushes"`                |
| `requeue_outbound_sync`           | `update_outbound_sync` with `action: "requeue"`                         |
| `scan_suggested_segments`         | `run_track_task` with `task: "scan_suggested_segments"`                 |
| `set_dropbox_folder`              | `set_import_folder` with `provider: "dropbox"`                          |
| `set_followed_tag_notify`         | `set_follow_notify` with `tag`                                          |
| `set_following_notify`            | `set_follow_notify` with `id`                                           |
| `set_nextcloud_files_folder`      | `set_import_folder` with `provider: "nextcloud"`                        |
| `subscribe_withings_push`         | `run_source_task` with `task: "subscribe_withings_push"`                |
| `sync_calendars`                  | `sync_source` with `provider: "calendar"`                               |
| `sync_dropbox`                    | `sync_source` with `provider: "dropbox"`                                |
| `sync_garmin`                     | `sync_source` with `provider: "garmin"`                                 |
| `sync_gravl`                      | `sync_source` with `provider: "gravl"`                                  |
| `sync_home_assistant`             | `sync_source` with `provider: "home_assistant"`                         |
| `sync_lastfm`                     | `sync_source` with `provider: "lastfm"`                                 |
| `sync_nextcloud`                  | `sync_source` with `provider: "nextcloud"`                              |
| `sync_oura`                       | `sync_source` with `provider: "oura"`                                   |
| `sync_rescuetime`                 | `sync_source` with `provider: "rescuetime"`                             |
| `sync_strava`                     | `sync_source` with `provider: "strava"`                                 |
| `sync_wahoo`                      | `sync_source` with `provider: "wahoo"`                                  |
| `sync_weather`                    | `sync_source` with `provider: "weather"`                                |
| `sync_withings`                   | `sync_source` with `provider: "withings"`                               |
| `unboost_timeline_post`           | `set_post_reaction` with `reaction: "boost"` and `on: false`            |
| `unfollow_actor`                  | `unfollow_account` with `id`                                            |
| `unfollow_tag`                    | `unfollow_account` with `tag`                                           |
| `unhide_challenge_comment`        | `set_challenge_comment_hidden` with `hidden: false`                     |
| `unhide_public_tag_post`          | `set_public_tag_post_hidden` with `hidden: false`                       |
| `unlike_timeline_post`            | `set_post_reaction` with `reaction: "like"` and `on: false`             |

For contributors: the names are in `RETIRED_TOOLS` in `apps/backend/src/mcp/retired-tools.ts`, each with the tool that took over and how the old arguments become the new ones. An entry keeps only the arguments the old tool had, since that one ignored any other and the new one may refuse it, and an argument the old tool could not do without stays required. Each call by an old name is [counted](admin.md#usage-counters), so an admin sees in `retired_tools_30d` of `list_users` (`GET /admin/users`) which are still in use, and which can go. A test fails when a page here outside this section, or a tool description, names an old tool.

### Sleep tools

| Tool               | What it does                                                                                                                                                                                               |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `get_latest_sleep` | "How did I sleep last night?" -- the most recent sleep ending within 36 hours: timing, score, stage timeline and minutes, resting HR and HRV against 30-day baselines, Body Battery at bedtime and wake-up |
| `get_sleep_debt`   | "How much sleep do I owe?" -- sleep debt per night against the `sleep_need_minutes` setting, with the debt and severity after the last date; defaults to the two weeks up to today                         |

### Chart data tools

| Tool               | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `query_chart_data` | Bucketed counts, sums, means or maxima of an activity type, metric (including the computed `hr_zone_<n>_sec` and `hrv_sleep`, `hrv_activity`, `hrv_awake`) or screentime category, the same as `GET /chart-data`. `source_type=journal` (no `pattern`) counts journal entries or sums their words per bucket, broken down by `@tags` or `@people` and filtered by `journal_tags`, `journal_related_type`/`journal_related_id`, `journal_q` and `journal_entity_types` ([Journal: Charts](features/journal.md#charts)); `get_trend` takes the same source for an EMA of entries or words per period. For an activity type with list items, `measure` (`e1rm`, `volume`, …) charts that measure per session, `filter_field`/`filter_value` (`sets.exercise` = `Bench Press`) narrows it to one exercise, a `sets.exercise` breakdown gives a series per exercise, `@people` in `breakdown_fields` gives a series per person the activity was with ([People: In charts](features/people.md#in-charts)), and with `set_count`, `volume` or `total_reps` a `sets.exercise.muscle_group` breakdown gives a series per muscle group, while `filter_field=sets.exercise.muscle_group` with a group key (`chest`) as `filter_value` charts that one group, optionally per exercise (see [Muscle groups](features/activity-types.md#muscle-groups)). `tz` (IANA, e.g. `Europe/Stockholm`) makes daily, weekly and monthly buckets start at local midnight, local Monday and the local 1st, and hourly ones at the local hour; omitted, it is the account's own zone (over REST, UTC). The web app sends the browser's zone |

### Dashboard tools

See [Dashboard](features/dashboard.md#period-dashboards).

| Tool                        | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `get_dashboard_data`        | The data each widget renders, keyed by widget id, for the home dashboard or a shared one (`dashboard_id`), the same as `GET /dashboard/data` and `GET /shared-dashboards/:id/data`. A period dashboard answers its latest finished period unless `period` (`2026-10`, `2026-W44`, `2026`) is given, with each figure compared against the previous period. A day overview is answered only with `visible_to_visitors`; a latest activities card always, with each activity's id (visitors get it only with `visible_to_visitors`, without ids) |
| `get_dashboard_layout`      | The layout of the home dashboard (its config: sections, widgets and the calendar period of a period dashboard), the default one when it was never changed, the same as `GET /dashboard`                                                                                                                                                                                                                                                                                                                                                        |
| `set_dashboard_layout`      | Replace the home dashboard's layout with a whole config, the same as `PUT /dashboard`; a chart the chart tools refuse is refused and nothing is saved                                                                                                                                                                                                                                                                                                                                                                                          |
| `reset_dashboard_layout`    | Bring back the default layout, the same as `POST /dashboard/reset`                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `get_data_presence`         | Whether each named metric and activity type (subtypes included) has ever recorded anything, the same as `GET /dashboard/data-presence`; the dashboard leaves out the cards whose sources never have                                                                                                                                                                                                                                                                                                                                            |
| `get_data_sources_overview` | Which data sources are connected (active, configured or not set up), the kinds of data each brings, which sources feed each kind, and `overlap` where one source is enough (location, computer screen time) and two are active, the same as `GET /data-sources/overview`; the Data sources page shows the same                                                                                                                                                                                                                                 |

### Top list and places tools

See [Media](media.md#querying), [Screentime categories](features/screentime-categories.md#top-apps) ([uncategorized apps](features/screentime-categories.md#uncategorized-apps-api)) and [Places](features/places.md#places-summary).

| Tool                      | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `get_media_summary`       | Plays starting in `start`..`end`: totals (and the window before), plays per kind, days with plays, distinct artists/albums/tracks, plays per `bucket` and the `limit` most played artists, albums and tracks; `kinds` and `artist` narrow it. With `view: "top"`, only the plays grouped by artist, album or track (`by`): total plays, the distinct count and the `limit` most played; `source` (`lastfm` or `mpris`) counts one source only                                                                                                                     |
| `list_media_artist_kinds` | The kinds (music, spoken, video) set per artist                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `set_media_artist_kind`   | Set an artist's `kind` (music, spoken, video); `null` removes it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `query_screen_time`       | Screen time over `start`..`end`, as its records. With `view: "buckets"`, the time per category per `bucket`. With `view: "top_apps"`, per app: total hours, distinct apps and the `limit` most used, leaving out categories excluded from screen time. With `view: "uncategorized_apps"`, the time that no screen-time category matches, per app: the uncategorized total, the number of such apps and the `limit` with most time, each with its `titles` most used window titles                                                                                 |
| `get_places_summary`      | Where each night of `start`..`end` was spent (the place at 03:00 in `tz`, a phone at rest included): nights per named place, elsewhere and without data, at home (`home_location`, default `Home`) and away; distinct named places, visits to them and the five with the most nights. With `location_name`, one place: its visits and time there, broken down by `group_by` (day, week, month or year). With `location_name` and `view: "overnight_stays"`, each night spent there: present at `departure_after` and still there at `arrival_before` the next day |

### Activity session tools

See [Activity types -- sessions overview](features/activity-types.md#sessions-overview).

| Tool                         | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `query_activity_sessions`    | Sessions of one type, each with length, avg/max HR, HR-zone seconds and a box-plot summary of its HR samples; with `group_by` (a categorical data field, or `place`) also one group per value, to compare repeats or pick a session by length and effort                                                                                                                                                                                                                                                                                                                                                                                                          |
| `get_activity_records`       | The best value of each record measure (e1RM, max weight, longest hold, most reps) of a type, optionally one item value (`sets.exercise` = `Bench Press`), with the date, session and set that first reached it; `start` and `end` limit it to a range                                                                                                                                                                                                                                                                                                                                                                                                             |
| `get_activity_type_summary`  | Roll-up of one type (descendants included) over `start`..`end`: session count, total duration, total distance, best pace and average speed where sessions carry distance, and for sleep the average and best night and average minutes per stage; `filter_field` + `filter_value` narrow it (also an item path)                                                                                                                                                                                                                                                                                                                                                   |
| `get_recent_activities`      | The latest activities, newest first, as short rows (type, title, start, duration, distance, sets, average HR, calories, the detail id): today's so far (`window: today`, in `tz`) or the most recent over `lookback_days` (`latest`); by default the types a day overview draws as icons, else exactly `types` with subtypes, minus `exclude_types`; `manual_only` keeps hand-logged ones. The read behind the dashboard's latest activities card (REST `GET /activities/recent`). `window: running` lists the [running activities](#activity-timer-tools) instead                                                                                                |
| `get_activity`               | One activity (`id`) in full. With `view: "neighbors"`, the previous and next activity of the same type, optionally only those sharing a data field value (`same_field`, e.g. `session_name`). With `view: "item_history"`, its list items grouped by an item value (`field=sets.exercise`): per value the items, their measures (volume, e1RM, max weight, set count, longest hold), the records set and the previous session with it, plus totals and, for a catalogue-backed field, `muscle_groups`. With `view: "track"`, its [GPS track](#activity-track-tools)                                                                                               |
| `list_activity_field_values` | The values a data field (e.g. `session_name`) has taken across a type and its subtypes, most recently used first, with counts -- for reusing a value instead of spelling a new variant                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `merge_item_values`          | Merge one value of a categorical item path (`field=sets.exercise`) into another across a type and its subtypes; the source becomes an alias, so later writes carrying it are stored as the target                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `list_item_value_aliases`    | The aliases kept for an item path (`field=sets.exercise`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `delete_item_value_alias`    | Delete an alias; the data the merge rewrote stays rewritten                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `get_item_value_identity`    | Which exercise catalogue entry a logged name of a catalogue-backed item path (`field=sets.exercise`) stands for, and why (`user`, `catalog`, `dismissed`, `unmapped`), with the other names resolving to it                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `set_item_value_identity`    | Map a logged name to a catalogue key, or dismiss it with key `null`; no activity is rewritten                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `clear_item_value_identity`  | Remove the mapping or dismissal of a name, back to automatic resolution                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `list_unmapped_item_values`  | The logged names matching no catalogue entry, most used first, each with up to three suggested entries; paged by `limit` (default 50, max 200) and `offset`, with the `total`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `get_muscle_groups`          | Every muscle group of the exercise catalogue with `last_trained`, the start of the latest session of the type in which a catalogue-backed item path (`field=sets.exercise`) gave it weighted sets. With `muscle_group`, that group over `start`..`end` (default the last 90 days): weighted totals, every exercise logged that trains it with its weight and measures, and the sessions that trained it, newest first                                                                                                                                                                                                                                             |
| `get_strength_score`         | The [strength score](features/strength-score.md) at `at` (default now): per reference lift the best estimated one-rep max of working sets with a weight (reps above 12 count as 12) in the last 90 days against a reference by sex and bodyweight (100 points: a solid recreational lifter), per muscle group the mean of its best three lifts, overall the mean of the groups; `missing` lists `sex` and/or `bodyweight` when a score cannot be given. With `view: "history"`, the score at `end` and every `step_days` (default 7) before it down to `start` (default 365 days before `end`), oldest first, each point over its own 90 days; at most 500 points |
| `get_muscle_recovery`        | [Muscle recovery](features/muscle-recovery.md) at `at` (default now, or later for the recovery to come): per muscle group 100 × (1 − fatigue), the fatigue of the working sets of the last 10 days by recruitment weight and effort, halving every 24 or 36 hours; 80 and above is ready, `ready_at` says when a group gets there, `sources` the sessions that still tire it. With `view: "history"`, the recovery of every group at `end` (default now, may lie ahead) and every `step_hours` (default 6) before it down to `start` (default 14 days before `end`), oldest first; at most 1000 points                                                            |

### Activity timer tools

See [Activity timers](features/activity-timers.md).

| Tool                    | What it does                                                                                                                                                                                                           |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `start_activity`        | Start a timer for an activity now (or at `start_time`): stored running, with no end and `data.in_progress: true`, until `stop_activity`; `delete_activity` discards it. An `id` (a UUID you choose) makes a retry safe |
| `stop_activity`         | Stop a running activity: its end is `end_time`, by default now and never before its start, `data` is merged in and `in_progress` set false; one already stopped is answered unchanged                                  |
| `get_recent_activities` | With `window: "running"`: the running activities, live strength sessions included, newest first, at most 50                                                                                                            |

`add_activity` takes the same optional `id`: an activity already stored under it is answered unchanged, and one that was deleted is refused.

### Strength plan tools

See [Strength plans](features/strength-plans.md).

| Tool                        | What it does                                                                                                                                                                                                                                          |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_strength_plans`       | Planned strength workouts with their sets, `muscle_groups` and the sessions started from them; `status` `open` (default: routines and plans with a day without a session) or `all`; days first, then routines by name; `id` for one plan, done or not |
| `create_strength_plan`      | Plan a workout: `name`, `sets` in order (`exercise`, `exercise_key`, `reps` or `time`, `weight` in kg, `set_type`, `note`), `planned_for` for a day (left out for a routine), `note`; it shows on the strength start page with a Start button         |
| `update_strength_plan`      | Change a plan: fields left out stay, an empty `planned_for` or `note` clears it, `sets` replaces the list                                                                                                                                             |
| `delete_strength_plan`      | Delete a plan; sessions started from it are kept                                                                                                                                                                                                      |
| `get_training_instructions` | The user's private training instructions (`text`, `updated_at`): goals, split, equipment, injuries; read before planning                                                                                                                              |
| `set_training_instructions` | Replace the training instructions with `text` (at most 10000 characters; empty clears them)                                                                                                                                                           |
| `list_exercise_timers`      | The exercises' own hold timers (`exercise`, `timer`); an exercise without one uses the `strength_hold_timer` setting                                                                                                                                  |
| `set_exercise_timer`        | Set the hold timer that Time it plays for an `exercise` (matched ignoring case): `timer` is a timer with sounds, its length unused; `timer: null` removes it, so the exercise uses the default again, and answers `cleared`                           |

### Fitness scorecard tools

See [Fitness scorecard](features/fitness-scorecard.md).

| Tool                       | What it does                                                                                                                                                            |
| -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `get_scorecard`            | The user's scorecard at `at` (default now): each row's value from existing metrics and strength sets, its points, area scores and the fitness score; `null` without one |
| `set_scorecard`            | Create or replace the scorecard: `name` and `areas` of `rows` (`source`, `paired_source`, `window_months`, `better`, `reference`, `minimum`, `zero_at`)                 |
| `delete_scorecard`         | Delete the scorecard                                                                                                                                                    |
| `restore_scorecard`        | Restore the last deleted scorecard while there is none                                                                                                                  |
| `list_scorecard_templates` | The built-in templates (Galpin's fitness assessment); send one's `name` and `areas` to `set_scorecard`                                                                  |

### Activity track tools

See [Routes and segments](features/routes-and-segments.md).

| Tool             | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `get_activity`   | With `view: "track"`: an activity's full-resolution GPS track: `lat`, `lon`, `alt` and `t` (seconds since the activity start) per point, with `length_m` and `point_count`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `run_track_task` | Run one of the tasks over the tracks again. `task: "backfill_tracks"`: build missing tracks from stored raw records (Garmin details at full resolution, Strava polylines shape-only), time the user's segments on them, and return the counts. `task: "match_routes"`: match every tracked activity without a route (attach to a covering route, or pair two unrouted tracks into a new one); returns the counts. `task: "match_segment"`: time every tracked activity of the type of the segment `segment_id` on it again; returns the counts. `task: "scan_suggested_segments"`: look through tracked activities not yet looked at (about 20 s per call); returns `scanned`, `suggested`, `remaining` |

### Route tools

A route is a course run more than once, recognised from the tracks. See
[Routes and segments](features/routes-and-segments.md#phase-2-routes). `query_activities`
takes a `route_id` to list a route's activities. `query_activities` and
`query_activity_sessions` also take a `category` that keeps the runs carrying that run
category (`low_hr`, `intervals`, `long`, `tempo`, `hard`, or any rule's `output_category`);
see [run features and categories](features/routes-and-segments.md#phase-3-run-features-and-categories).
`run_track_task` ([Activity track tools](#activity-track-tools)) matches activities to routes again.

| Tool           | What it does                                                                                                            |
| -------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `list_routes`  | Every route with its type, length, run count and latest run; filter by `activity_type` (with subtypes), order by `sort` |
| `get_route`    | One route with its line and its runs, newest first: elapsed seconds, average heart rate and pace (s/km) per run         |
| `update_route` | Rename a route                                                                                                          |
| `delete_route` | Delete a route; its runs are kept, stay attached to it and are not matched again                                        |
| `merge_routes` | Move every run of `source_route_id` onto the route `id` and delete the source                                           |

### Segment tools

A segment is a directional stretch timed on every pass, cut from an activity's track or a
route. See [Routes and segments](features/routes-and-segments.md#phase-4-segments).
`get_activity` carries the activity's `segment_efforts`. `run_track_task`
([Activity track tools](#activity-track-tools)) times history on a segment again and looks for
suggested segments.

| Tool                        | What it does                                                                                                                                                     |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_segments`             | Every segment with its type, length, effort count, best time and latest effort; filter by `activity_type` (with subtypes), order by `sort`                       |
| `get_segment`               | One segment with its line, the named locations near its ends and its efforts, newest first, the best one marked                                                  |
| `create_segment`            | Cut a segment from an activity (`activity_id`, `start_offset_s`, `end_offset_s`) or a route (`route_id`, `start_km`, `end_km`) and time history on it            |
| `update_segment`            | Rename a segment                                                                                                                                                 |
| `delete_segment`            | Delete a segment and its efforts                                                                                                                                 |
| `list_suggested_segments`   | Pending suggestions: stretches at least three activities of one type pass the same way on different routes, with line, length, activity count and a nearby place |
| `promote_suggested_segment` | Add a suggestion as a segment, optionally trimmed (`start_km`, `end_km`) and named, and time history on it                                                       |
| `dismiss_suggested_segment` | Dismiss a suggestion; the stretch is not suggested again                                                                                                         |

### Exercise catalogue tools

See [Exercise catalogue](features/exercise-catalog.md). Logged exercise names on sets stay free text.

| Tool                         | What it does                                                                                                                                                                                                                                                                                         |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `search_exercise_catalog`    | Search the built-in catalogue by `q` (word prefixes, plurals, written together or apart, db/bb/kb; best matches first), `similar_to` (entries closest to a logged name), exact `name` or alias, `equipment`, `muscle` (a muscle or a group, weight ≥ 0.5), `category`; paged by `limit` and `offset` |
| `get_exercise_catalog_entry` | One catalogue exercise by its stable `key`: name, aliases, category, equipment, muscles with recruitment weights, and the same exercise in other datasets                                                                                                                                            |

### Activity type catalogue tools

See [Activity type catalogue](features/activity-type-catalog.md). A catalogue type is added to the user's types the first time `add_activity` uses its name, or with `add_activity_type` given only the name.

| Tool                               | What it does                                                                                                                                                                                                                                                                                                                                           |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `list_activity_type_catalog`       | The built-in activity types for things logged by hand, each with its fields, `in_use` (whether the user already has a type of that name), `missing_fields` (the catalogue fields that type lacks) and `variants` (names that are the type with a field value set, `beer` is `alcohol` with kind beer); `q` filters by word prefixes, variants included |
| `add_activity_type_catalog_fields` | Add the catalogue fields a type of a catalogue name lacks (`name`); fields the type has are never changed                                                                                                                                                                                                                                              |
| `merge_activity_type`              | Merge a custom type into another (`source`, `target`); the target may be a catalogue type not used yet, and `set_data` (e.g. `{ "kind": "beer" }`) gives each moved activity the values it has none for, adding the catalogue field to a target that lacks it                                                                                          |
| `add_activity_type`                | With a variant's name (`beer`) it creates nothing and answers with the built-in type and data to use instead; `separate_type: true` creates the type anyway                                                                                                                                                                                            |

`add_activity` and `update_activity` refuse a type name the user does not have and the catalogue does not know; when the name is a variant, the error names the built-in type and the `data` to log instead.

### Metric and measurement tools

See [Metric types](features/metric-types.md). `query_metrics` answers a time range, as single measurements or, with `bucket`, as one row per period; these find and change single measurements.

| Tool                | What it does                                                                                                                                                                                                                            |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_metrics`      | Every metric, built-in, custom and stored without a definition, with its display name, unit, group, `origin` and latest measurement. `metric` gives the latest value of one, `custom_only: true` the definitions of your custom metrics |
| `list_measurements` | One metric's measurements newest first, a page at a time: `until`, `source`, `limit`, and `cursor` for the next page                                                                                                                    |
| `update_metric`     | Change one measurement (`metric`, `time`, `source`): `new_value`, `new_time` or both. The edited value becomes the user's own (source `aurboda`)                                                                                        |
| `delete_metric`     | Delete one measurement                                                                                                                                                                                                                  |

### Metric catalogue tools

See [Metric catalogue](features/metric-catalog.md). A catalogue metric is added to the user's custom metrics the first time `add_metric`, `add_metrics_bulk` or a report entry uses its name, display name or an alias.

| Tool                  | What it does                                                                                                                                                                                                                     |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_metric_catalog` | The built-in metrics for lab values, circumferences and body composition, each with the unit it is stored in, the units it accepts with their conversion, `in_use` and, when in use, `in_use_unit`; `q` filters by word prefixes |
| `add_metric`          | `unit` (optional) is the unit the value is given in: an accepted unit of a catalogue metric is converted to the metric's unit, any other unit that differs is refused                                                            |
| `add_metrics_bulk`    | The same `unit`, per item                                                                                                                                                                                                        |
| `add_custom_metric`   | With an alias of a catalogue metric (`ldl`) it creates nothing and answers with the built-in metric to use instead; `separate_metric: true` creates the metric anyway                                                            |

### Comment tools

Comments (stored as "notes") hang off anything, or off a bare point in time or a
whole day, and can be threaded one level deep. Journal entries are free-standing
comments. See [Comments](features/comments.md) for the data model and
[Journal](features/journal.md).

| Tool                           | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `add_note`                     | Add a comment in one of four shapes: on an entity (`entity_type` + `entity_id`), a reply (`entity_type: "note"`, `entity_id` = the comment's id), about a moment (`entity_type: "time"`, `start_time` required, `end_time` optional) or a day (`entity_type: "day"`, `date` required); optional `title`, `tags` and (not on a reply) `related` people, activities, meals, reports and check-ins                                                                                                                                                                                                                                                                       |
| `get_note`                     | One comment by id: a thread root with its replies and attachments (a journal entry with its `context` line when configured: the user's figures for the entry's day), or a single reply                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `search_notes`                 | Search and list thread roots newest first, threads nested and replies never listed separately: full-text `q`, `tags`, `from`/`to` dates, `on_this_day`, `entity_types`, `related_type`/`related_id`, paged with `cursor`; `include_context` adds each journal entry's `context` line. `entity_type` + `entity_id` lists all comments on one entity instead; `from` and `to` as two instants everything anchored between them, comments on entities and the `day` comments on its dates included, unpaged (the window's end exclusive for dates, `tz` an IANA name); `deleted: true` the deleted comments that can still be restored, with `deleted_at` and `purge_at` |
| `update_note`                  | Change a comment's content, title, tags and `related` people, activities, meals, reports and check-ins; times on a `time` comment, `date` on a `day` one (switching kinds); `expected_updated_at` refuses a stale edit; moving one moves its whole thread                                                                                                                                                                                                                                                                                                                                                                                                             |
| `delete_note`                  | Delete a comment, restorable for 30 days; deleting a thread root deletes its replies too; `purge: true` removes it for good                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `restore_note`                 | Restore a deleted comment with the replies deleted with it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `list_note_revisions`          | A comment's earlier texts, newest first                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `get_note_neighbors`           | The Journal entries just before (older, `previous`) and after (newer, `next`) one entry, in the Journal's order                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `get_journal_context`          | The journal context line for a day (`date`, today by default; `tz`): the figures configured in the `journal_context` setting, computed for that day; the same object a journal entry carries as `context`                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `list_note_link_suggestions`   | A page of journal entries with the links suggested for each, newest first: people named in it (`name_in_text`), the night's sleep of an entry before noon (`night_sleep`), the day's activities (`same_day`); `from`/`to`, `unlinked_only` (default true), `cursor`, `limit`; only entries with a suggestion are listed, so follow `next_cursor` to the end. `id` answers the suggestions of one entry. Suggestions only -- link with `update_note`                                                                                                                                                                                                                   |
| `dismiss_note_link_suggestion` | Stop suggesting a person or an activity for one journal entry                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `list_note_tags`               | The tags on journal entries (explicit and `#hashtags`), most used first, with `count` and `last_used`; `entity_types` narrows like `search_notes`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `merge_note_tags`              | Merge tags: every note carrying a tag in `from` gets `into` (explicit tags replaced, `#hashtags` in the text rewritten, keeping a revision); answers `changed` and `skipped` (edited while it ran); `dry_run` counts without writing                                                                                                                                                                                                                                                                                                                                                                                                                                  |

Pictures and recordings on journal entries, and entry templates:

| Tool                            | What it does                                                                                                                                                                                                         |
| ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `add_note_attachment`           | Attach a picture or recording (base64 `data`) to a `time` or `day` entry; at most 5 MB decoded, about 3 MB in practice under the 4 MB request limit; larger files go through [`create_upload_url`](#uploading-files) |
| `get_note_attachment`           | A picture as MCP image content (JPEG, at most 2000 px) with its metadata; a recording as its metadata only                                                                                                           |
| `delete_note_attachment`        | Delete an attachment, restorable for 30 days; `purge: true` removes it for good                                                                                                                                      |
| `restore_note_attachment`       | Restore a deleted attachment, unless the entry already holds 30                                                                                                                                                      |
| `list_deleted_note_attachments` | An entry's deleted attachments, with `deleted_at` and `purge_at`                                                                                                                                                     |
| `list_note_templates`           | The entry templates by name; `deleted: true` lists the deleted ones                                                                                                                                                  |
| `add_note_template`             | Add a template: `name` and markdown `content`                                                                                                                                                                        |
| `update_note_template`          | Change a template's name or text                                                                                                                                                                                     |
| `delete_note_template`          | Delete a template, restorable for 30 days; `purge: true` removes it for good                                                                                                                                         |
| `restore_note_template`         | Restore a deleted template                                                                                                                                                                                           |

To transcribe photographed diary pages: `search_notes` with `needs_text: true`, then
`get_note_attachment` for each page in `position` order, then `update_note` with the
text and `expected_updated_at`. The photos stay attached.

### Notification tools

The bell's notifications and per-type switches. See [Notifications](features/notifications.md).

| Tool                          | What it does                                                                                                                          |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| `list_notifications`          | Newest first with `unread_count` and `next_cursor`; `unread_only`, `after`, `push_only` and `ids` filter, like `GET /notifications`   |
| `mark_notifications_read`     | Mark one notification read by `id`, or every unread one with `all: true`                                                              |
| `list_notification_types`     | The types this user can receive with their in-app and push switches                                                                   |
| `set_notification_preference` | Turn a `type` on or off in-app and/or as a push                                                                                       |
| `run_notification_action`     | Run one of a notification's `actions` by `id` and `key` (the keys come from `list_notifications`), e.g. `skip` on `autoshare_pending` |
| `list_push_subscriptions`     | The browsers subscribed to browser push, without those whose session has ended, with a readable browser label                         |
| `delete_push_subscription`    | Remove a subscribed browser by `id`                                                                                                   |
| `send_test_push`              | Send a test push to every subscribed browser; answers `reached` and `total`                                                           |

### Reminder tools

Recurring reminders delivered as `reminder` notifications. See [Reminders](features/reminders.md).

| Tool              | What it does                                                                                     |
| ----------------- | ------------------------------------------------------------------------------------------------ |
| `list_reminders`  | The reminders with `next_due_at`, the earliest of those and the time zone, like `GET /reminders` |
| `add_reminder`    | Create one: `title`, `time_of_day` (HH:MM, five-minute steps), `weekdays` (default every day), … |
| `update_reminder` | Change a reminder by `id`; only the given fields; `body` and `link` take null to clear           |
| `delete_reminder` | Delete a reminder by `id`                                                                        |

### Check-in tools

Check-in forms whose answers are logged as metrics or activities, with schedules, routines, skipping and adherence. See [Check-ins](features/check-ins.md).

| Tool                                                                                                                | What it does                                                                                                                                                                          |
| ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_check_in_forms`, `add_check_in_form`, `update_check_in_form`, `delete_check_in_form`, `restore_check_in_form` | Manage the forms, like `/check-in-forms`; `list_check_in_forms` answers one with `id`; `add_check_in_form` takes a `template`                                                         |
| `list_check_in_templates`                                                                                           | The built-in forms to copy, like `GET /check-in-templates`                                                                                                                            |
| `submit_check_in`, `query_check_ins`, `update_check_in`, `delete_check_in`, `restore_check_in`                      | Fill in a form and manage the check-ins, like `/check-ins`; answers with `logs_to` become metric points or activities; `use_defaults` saves a routine, `status: skipped` skips a slot |
| `list_due`                                                                                                          | The scheduled slots of a day with their state, like `GET /due`                                                                                                                        |
| `preview_check_in_schedule`                                                                                         | A schedule's summary, next dates and whether it stays due, without saving it, like `POST /check-ins/schedule-preview`                                                                 |
| `get_check_in_adherence`                                                                                            | A form's slots done, skipped and missed and how often each question was answered, like `GET /check-in-forms/{id}/adherence`                                                           |

### Test tools

Runs of Aurboda's built-in tests (reaction time or memory span), whose results become metrics. Taking a test needs a screen, so
`POST /test-runs` (the web page `/tests`) has no MCP twin. See [Tests](features/tests.md).

| Tool               | What it does                                                                                       |
| ------------------ | -------------------------------------------------------------------------------------------------- |
| `query_test_runs`  | The runs, newest first, with their summary and the metric points they wrote, like `GET /test-runs` |
| `delete_test_run`  | Delete a run and its metric points, restorable for 30 days, like `DELETE /test-runs/{id}`          |
| `restore_test_run` | Restore a deleted run; its metric points are written again, like `POST /test-runs/{id}/restore`    |

### People tools

Private profiles of the people in your life, their dates and the activities you did with them.
See [People](features/people.md). Each tool has a REST twin under `/people`.

| Tool                     | What it does                                                                                                           |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| `list_people`            | The people by name; `archived` includes archived ones, `deleted` lists deleted ones                                    |
| `get_person`             | One person with their dates, the 20 latest activities with them and their journal entries                              |
| `add_person`             | Add a person: `name`, `relationship`, `birth_date`, `pronouns`, `handle`, …                                            |
| `update_person`          | Change the given fields; null clears an optional one                                                                   |
| `delete_person`          | Delete, restorable for 30 days; `purge` removes it for good                                                            |
| `restore_person`         | Restore a deleted person; for a merged-away one, undo the merge                                                        |
| `merge_people`           | Merge `source_id` into `target_id`, which is kept; restoring the source undoes it                                      |
| `add_person_date`        | Add a date (`label`, `kind`, `month`, `day`, optional `year` and `notify_days_before`)                                 |
| `update_person_date`     | Change a date                                                                                                          |
| `delete_person_date`     | Delete a date for good                                                                                                 |
| `list_important_dates`   | Every date and birthday occurring between `from` and `to`                                                              |
| `list_posts`             | With `feed: "person"` and `person_id`: the person's recent posts from your timeline, when they have a fediverse handle |
| `list_person_activities` | Every activity with the person, newest first, paged by `before` cursor, with `total`                                   |

`add_activity` and `update_activity` take `people` (person IDs), and `query_activities` and
`get_activity` carry `people: [{ id, name }]`. `query_activities` takes `person_id` to keep
the activities with that person; `get_person` carries `activity_count` and `activity_types`.

### Auto-share tools

The rules that publish new activities to the feed. See [Auto-share rules](features/auto-share-rules.md).

| Tool                                                                                                                     | What it does                                                                                            |
| ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| `list_autoshare_rules`, `add_autoshare_rule`, `update_autoshare_rule`, `delete_autoshare_rule`, `preview_autoshare_rule` | Manage the rules, like `/autoshare-rules`                                                               |
| `skip_autoshare`                                                                                                         | Keep one activity (`activity_id`) and its merge group from being auto-shared; fails when already shared |

### Archive import tools

Import a service's data export (so far the Strava account archive) from files the client can read, as the
web page does. See [Data import](data-import.md).

| Tool                          | What it does                                                                                                                                                      |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_archive_import_sources` | The sources, how to get their export, and which paths of it are read (index and item path patterns)                                                               |
| `start_archive_import`        | Start a run for a `source`; a run of the same source still open is abandoned                                                                                      |
| `import_archive_file`         | One file (`path`, `content_base64`, optionally gzipped with `encoding: "gzip"`); index files first                                                                |
| `check_archive_import_paths`  | Which item paths (up to 2000 per call) are still needed; items already in Aurboda become duplicates                                                               |
| `complete_archive_import`     | Finish: entries without a file are imported from the index, files never sent are skipped                                                                          |
| `list_archive_imports`        | Runs with their status and counts; `id` for one, with its warnings; `id` with `items: true` for its items and their outcomes, e.g. `outcome: "failed"` to see why |

A request is at most 4 MB of JSON, so gzip larger files before encoding them.

### Uploading files

MCP carries a file base64-encoded inside a JSON request of at most 4 MB, so `add_note_attachment`
and `add_feed_image` suit small files only. For anything larger than a few hundred kB, or a file
on disk, `create_upload_url` (REST: `POST /uploads`) mints a short-lived, single-use URL for one
target, and the client sends the raw bytes there with any HTTP client:

| `target`           | Needs          | Stores                                    | Answers like                  |
| ------------------ | -------------- | ----------------------------------------- | ----------------------------- |
| `note_attachment`  | `note_id`      | A picture or recording on a journal entry | `add_note_attachment` (20 MB) |
| `feed_image`       |                | A picture to embed in markdown            | `add_feed_image` (10 MB)      |
| `challenge_banner` | `challenge_id` | The banner of a hosted challenge          | `POST /challenges/:id/banner` |
| `profile_avatar`   |                | The profile picture                       | `POST /profile/avatar`        |

The tool answers `{ success, data: { upload_url, expires_at, max_bytes, target, method } }`.
The URL works once, within 15 minutes, and needs no `Authorization` header: the token in it is
the credential (only its SHA-256 is stored). Send the file with `curl -T photo.jpg '<upload_url>'`
(`PUT`, raw bytes, any content type) or `curl -F file=@photo.jpg '<upload_url>'` (`POST`
multipart, field `file`). The upload answers `201` with `{ success, data: { target, ... } }`
holding what the target's own upload would (`attachment`, `image`, `challenge` or `url`), or
that upload's error. A body over `max_bytes` (`413`) or an empty one (`400`) leaves the URL
usable; any other answer uses it up. An unknown, expired or used URL answers `404`. Minting draws
on the account's upload budget; the uploads themselves are limited per client IP.

The upload itself is not checked against the account's plan: a URL minted just before an account
becomes read-only can still take its one upload within its 15 minutes. A reverse proxy in front of
the API must accept bodies of up to 20 MB on `/api/uploads/<user>/<token>`; the bundled
`nginx.conf` allows 25 MB there and keeps those paths out of its access log, since they carry the
URL's credential.

## Endpoint

The MCP server is available at `/mcp` and uses the Streamable HTTP transport:

- `POST /mcp` handles JSON-RPC requests.
- `GET /mcp` and `DELETE /mcp` answer 405: the endpoint is stateless, so it keeps no sessions and opens
  no server-initiated stream.

Request bodies are limited to 4 MB; a larger body gets HTTP 413 with a JSON-RPC `-32600` error.

A request is also refused before any tool runs, with HTTP 413 and the JSON-RPC error
`{ "code": -32600, "message": "Request too large" }`, when it is a batch of more than 20 messages,
nests deeper than 64 levels, or holds more than 100,000 elements in all (every array item and every
object property counts as one). A 10,000-point `add_metrics_bulk` is about 50,000 elements.

## Authentication

The MCP server supports two authentication methods:

### OAuth 2.1 (for Claude.ai Custom Connectors)

The server implements OAuth 2.1 with PKCE (S256) for clients that support it, such as Claude.ai custom connectors and Gemini.

**Discovery** follows the MCP authorization spec:

1. An unauthenticated `POST /mcp` answers `401` with `WWW-Authenticate: Bearer resource_metadata="<host>/.well-known/oauth-protected-resource/mcp"`.
2. `GET /.well-known/oauth-protected-resource` (and `/mcp` under it) returns the protected resource metadata (RFC 9728), naming the host as the authorization server.
3. `GET /.well-known/oauth-authorization-server` returns the authorization server metadata (RFC 8414). Clients that predate step 2 go straight here.

Clients register dynamically as public clients: `/register` always answers `token_endpoint_auth_method: none` and issues no client secret, whatever method the client asks for. A registration holds a `client_name` of at most 200
characters and 1 to 10 `redirect_uris` of at most 2,000 characters each. Loopback addresses and an app's own
scheme are fine; a scheme a browser runs or resolves locally (`javascript:`, `data:`, `file:` and the like)
is refused. Other metadata is ignored. A refused registration answers `400` with `invalid_client_metadata`, a
body over 16 kB `413`. Registering is [rate limited](admin.md#rate-limits), and a client nobody has signed in
with is removed after 7 days.

**Two kinds of client** share these endpoints and tables. The **MCP client** described here has no secret, and its
token opens the whole account at `/mcp`, or only reading it, as [chosen when it was
connected](#full-access-or-read-only). An **app** (`POST /api/v1/apps`, see
[Signing in with Aurboda](mastodon-api.md)) has a secret and named scopes, and its token lasts until it is
revoked and opens only what those scopes name: `/mcp` answers it `401`, and so does the REST API. A `scope`
parameter from an MCP client is ignored: the person who connects it decides, not the client. The answer of `/token`
names no scope for it either.

**OAuth endpoints:**

| Endpoint     | Method | Description                                                                 |
| ------------ | ------ | --------------------------------------------------------------------------- |
| `/register`  | POST   | Dynamic client registration (RFC 7591)                                      |
| `/authorize` | GET    | Redirects, with the OAuth params, to the web app's sign-in and consent page |
| `/token`     | POST   | Exchanges auth code or refresh token                                        |

`/authorize` signs no one in itself: it answers `302` to the web app's `/oauth/authorize` page
carrying `client_id`, `redirect_uri`, `state`, `code_challenge`, `code_challenge_method` and `scope`. That
page sends a signed-out browser through the normal login (passkey, password or a linked sign-in
provider), or through sign-up for a visitor without an account, and back, then asks the user to
**Allow** or **Cancel** the connection, naming the client and the host it will return to. For an MCP client the user
chooses there what it may do, **Full access** or **Read only**. The page uses two bearer-authenticated endpoints:

- `GET /api/oauth/clients/{client_id}` — the client's name and registered redirect URIs, and an
  app's website and scopes, for the consent screen (`404` for an unknown client). For an MCP client the user connected
  before, `last_access` is what they chose then (`full` or `read`), and the page starts from it.
- `POST /api/oauth/authorizations` — the OAuth params, and for an MCP client `access`: `full` (also when it is left out)
  or `read`. Issues the authorization code for the signed-in user and answers `{ success, access, redirect_url }`:
  what was given, and the client's `redirect_uri` carrying `code` and `state`. `400` for an unknown client, a redirect URI
  the client did not register, a scope an app did not register, `access` for an app, or a method other than `S256`.
  Allowed for a read-only account.

**Cancel** sends the browser to the redirect URI with `error=access_denied` (and the `state`). The
page refuses to show its buttons inside a frame, and nginx sends `frame-ancestors 'self'` and
`X-Frame-Options: SAMEORIGIN` with the web app's pages, so a browser does not frame it on another
site in the first place.

**Supported grants:** `authorization_code` (with PKCE S256), `refresh_token`

**Token lifetimes:** Access tokens expire after 1 hour, refresh tokens after 30 days. An app's token does
not expire. A refresh token works once: refreshing ends it and its access token, and a second refresh with
it, or one after the client was disconnected, answers `400` with `invalid_grant`. A failure of the server's
own answers `500` with `server_error`, so a client keeps its refresh token and tries again.

**Token storage:** the central `oauth_tokens` table holds a SHA-256 of a token, never the token. Those
issued before that was so are stored as they are, and keep working until they expire.

**Disconnecting:** **Settings → Connected apps** lists the MCP clients and apps that hold a live token, with what each
may do, and **Disconnect** ends every token one holds at once, with any code it has not exchanged yet. The same is `GET /api/oauth/connections` and
`DELETE /api/oauth/connections/{client_id}`, and the `list_connected_apps` and `disconnect_app` tools.
Disconnecting is allowed for a read-only account.

**Cleanup:** the daily prune job (03:17 server time) deletes expired codes and tokens and the clients nobody
used; see [data storage](data-storage.md) for what it keeps.

**Connecting Claude.ai:**

1. In Claude.ai, add a custom connector with the MCP URL: `https://aurboda.net/mcp`
2. Claude.ai will auto-discover the OAuth endpoints (see Discovery above)
3. On first use, you are sent to Aurboda: sign in the way you normally do (passkey, password or a
   linked provider), choose **Full access** or **Read only**, then **Allow** the connection
4. Claude.ai handles token refresh automatically

#### Full access or read only

- **Full access** reads and changes your data. For an admin it also runs the server.
- **Read only** has the tools an API token with `read` has ([below](#bearer-token-for-claude-desktop--api-clients)): they
  read all your data and change nothing you entered, but some can start a sync that was due or fetch from another server. It
  does not show how you sign in, your email address or your connected apps. The other tools are missing from the tool list
  and from `describe_tools`; one that is called by name anyway answers a tool error that says why. The instructions the
  server sends when a client connects say that it may only read.

To change what a client may do, disconnect it in Settings and connect it again. Connecting it again without that works too:
what you choose then replaces what it had, once the client has signed in. A client connected before there was a choice has
full access.

A connected MCP client cannot do what needs a signed-in session, the same limit an API token has
([below](#what-needs-a-signed-in-session)): the tools named there are missing from its tool list and from
`describe_tools`, and answer a tool error when called by name. The instructions sent when it connects say so.

### Bearer Token (for Claude Desktop / API clients)

For scripts and MCP clients without OAuth, the better choice is a named **API token**. Create one under
**Settings → API tokens** in the web app (or with `POST /api/auth/tokens`), and send it as
`Authorization: Bearer aur_pat_…`. It is shown once, and can be revoked there at any time. The page asks
**What may it do?**:

- **One data source**: send your location from OwnTracks, send scrobbles and read them back, or send app usage from
  ActivityWatch. Nothing else.
- **Read my data**: read all your data, and change nothing.
- **Read and change chosen parts**: what you tick. **Read all your data** is ticked to begin with, since most scripts
  look something up. Below it are the parts it can change, such as **Change meals and food items**.
- **Full access**: read and change all your data.

An admin finds **Run this server** under the last two. It is off to begin with, so a new token does not run the server
unless they choose that. A token with full access from before this choice existed still does, and the list says so.

No token can do [what needs a signed-in session](#what-needs-a-signed-in-session).

A token can be given an expiry: **In 7 days**, **In 30 days**, **In 90 days** or **On a date**, which is the end of that
day where you are. Without one it never expires. **Edit** changes the name, the access and the expiry later; the token
itself stays the same. The list says what each token may do, and **Limited access** for one whose access the page does
not know, such as one from a newer version. That access stays until you choose another.

Over the API the access and the expiry are `scopes` and `expires_at`, in the body of `POST /api/auth/tokens` and of
`PATCH /api/auth/tokens/{id}`. An expiry is from an hour to ten years ahead. A token without `scopes` has full access,
one without `expires_at` never expires, and a token made before these existed has neither. **Full access** on the page
gives `account`, or no scopes (`null`) with **Run this server**.

| Scope                  | What a token with it can do                                                                                                                                |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| none (`scopes: null`)  | Read and change all your data, `/mcp` included; run the server too if you are an admin                                                                     |
| `account`              | The same, without running the server                                                                                                                       |
| `read`                 | Read everything you see in Aurboda, also what others share with you and the links of unlisted dashboards                                                   |
| `write:activities`     | Change activities, check-ins, routes, plans, and the rules that add activities. A check-in can log a body metric                                           |
| `write:body`           | Change body metrics and lab reports                                                                                                                        |
| `write:food`           | Change meals and food items, and look up foods and recipes elsewhere                                                                                       |
| `write:journal`        | Change the journal and people                                                                                                                              |
| `write:locations`      | Change named places                                                                                                                                        |
| `write:screen`         | Change screen time and media                                                                                                                               |
| `write:social`         | Post, follow and share as you. Sharing can make any of your data public, whatever else the token may do                                                    |
| `write:sources`        | Connect, sync and import data sources, which adds, changes and deletes data of every kind                                                                  |
| `write:settings`       | Change settings: also goals, dashboards, your public name and picture, who may follow you, keys of data sources, and tag mappings, which change activities |
| `admin`                | Run the server. Only an admin can give it, and it works only while its owner is an admin                                                                   |
| `source:owntracks`     | Send your location to [`POST /ownTracks`](owntracks.md)                                                                                                    |
| `source:scrobbles`     | Send scrobbles and read them back, as a [scrobbler app](lastfm.md#endpoints)                                                                               |
| `source:activitywatch` | Send app usage from [ActivityWatch](activitywatch.md) (`POST /sync/activitywatch`)                                                                         |

`account` and the scope of a data source are given alone; the others can be combined.
[Scopes of API tokens](api-endpoints.md#scopes-of-api-tokens) lists every endpoint and MCP tool a scope opens, under
the name the scope has on the page.

- What you have set up runs on whatever a token sends or changes, a named place and a location too: your rules can add
  and remove activities, and your auto-share rules can post them with your notes on them, publicly where a rule says so.
- What a token has set up stays when it is revoked, such as a rule that adds activities (`write:activities`) or shares
  them (`write:social`).
- An activity that is deleted at its source (`write:sources`) takes your notes on it along.
- A `write` scope does not include `read`, but an answer can show what is there: a change what was changed, a change of
  a setting all your settings, and `write:sources` what a connected source offers, such as calendars and contacts.
- `read` does not show how you sign in, your tokens or your connected apps, and nothing shows a stored key. It does
  show your [notifications](features/notifications.md), so also that a token is about to expire and, for an admin,
  those an admin gets; `write:settings` turns these on and off.
- `read` changes nothing you entered, but reading some pages can start a sync that was due.
- A token cannot give itself or another token a scope: only you can, signed in.

For a script that logs your weight and reads it back, create a token with your session token (see below):

```sh
curl -X POST https://aurboda.example.com/api/auth/tokens \
  -H "Authorization: Bearer $SESSION_TOKEN" -H 'Content-Type: application/json' \
  -d '{"name": "Scale script", "scopes": ["read", "write:body"]}'
```

`token` in the answer is the secret, which the script sends:

```sh
curl -X POST https://aurboda.example.com/api/metrics \
  -H "Authorization: Bearer $AURBODA_TOKEN" -H 'Content-Type: application/json' \
  -d '{"metric": "weight", "value": 72.5, "unit": "kg"}'
```

What the scopes of a token do not open is refused with `403`, an error that says what it needs or what the token is
for, and `WWW-Authenticate: Bearer error="insufficient_scope"`. At `/mcp` a token for a data source is refused in the
same way. Any other scope gets in, and finds only the tools it opens: the others are missing from the tool list and
from `describe_tools`, and one that is called by name anyway answers a tool error that says what it needs.

An expired token is refused everywhere with `401`, an error that says so, and `error="invalid_token"`. An unknown or
revoked token is a plain `401`. OwnTracks and the scrobbler endpoints answer the same refusals in their own protocols;
see their pages.

You get a [notification](features/notifications.md#api-token-expiry) 3 days before a token you use expires. An
expired token stays in the list for 30 days, in which a new expiry makes it work again, and is then deleted. A token
that never expires is never deleted this way.

`GET /api/auth/tokens` lists the tokens, those expired in the last 30 days too, each with what it has been used for
(`used_scopes`) and since when that is known (`used_scopes_since`). The uses are a data source from the table above,
`read` for reading your data, `write:<area>` for changing one area of it (`write:food`, `write:journal` and so on),
`account` for what shows or changes a way into the account or spans several areas, `admin` for running the server and
for hiding a comment in someone else's challenge, and `unlisted` for an attempt at what needs a signed-in session. At
`/mcp` they are those of the tools the token called, and for a token with full access `read` for a request that called
none. A call that the token's scopes do not open is not recorded. Nor is that an admin's token was also shown the hidden
comments of a challenge, which it no longer is without `admin`.

When a token with full access has been used for only a part of it for as long as that is known, and that is at least 35
days, Settings says for what and offers to limit it: **Limit to OwnTracks**, say, for one data source, or **Limit to
that** for reading and the parts it changed. For an admin's token that needed the whole account but never ran the server,
the button is **Take that away**. 35 days is longer than any month, so that a script that runs once a month has shown
itself. The record starts over when the token is given more, or a new expiry after it had expired. There is no offer when
the record does not say enough (`full` or `unlisted` is in it), or when no choice on the page covers just what the token
did, such as a data source and something else.

A session token works too:

1. Obtain a token via `POST /api/login`
2. Include the token in the `Authorization` header: `Authorization: Bearer <token>`

A session token cannot be listed or revoked one by one, and it ends when the account's password is
changed or reset or the user signs out everywhere; API tokens and MCP sign-ins do not. The token
`/api/login` answers does not expire by age; one swapped with `POST /api/auth/session/renew`, as the web
and Android apps do, lasts 30 days (see [account-recovery.md](account-recovery.md#how-long-a-session-lasts)). Prefer an API token for anything long-lived.

All these authentication methods are supported simultaneously. Each request acts for the user its token belongs to.

### What needs a signed-in session

Some operations change a way into the account, hand out or end a whole account, send its notifications to a
browser, or change the server's settings or who can sign in to it. What a leaked API token or a misled
assistant did with one would outlast revoking it, so they need a session token: REST answers `403` to an API
token. An API token or a connected MCP client does not find the MCP tool in the tool list or with
`describe_tools`, and gets a tool error if it calls the tool by name anyway.

| Operation                                                                                                 | MCP tool                                                            |
| --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Get or renew a session token (`GET /api/auth/token`, `POST /api/auth/session/renew`)                      | --                                                                  |
| See whether this session is confirmed (`GET /api/auth/confirmation`)                                      | --                                                                  |
| Start the wait of a session that cannot confirm (`POST /api/auth/confirmation/wait`)                      | --                                                                  |
| Sign out everywhere (`POST /api/auth/sessions/revoke-all`)                                                | --                                                                  |
| Create, change or revoke an API token                                                                     | --                                                                  |
| Allow an MCP client or an app (`POST /api/oauth/authorizations`)                                          | --                                                                  |
| Add or remove a passkey or a linked sign-in provider                                                      | --                                                                  |
| Change or remove the password (`POST`, `DELETE /api/account/password`)                                    | --                                                                  |
| Set the recovery email (`PUT /api/account/email`)                                                         | `set_my_email`                                                      |
| Link a download of the whole database (`POST /api/export/dump-link`)                                      | `export_data_dump`                                                  |
| Pair a Health Bridge iPhone (`POST /api/health-bridge/pairings`)                                          | `create_health_bridge_pairing`                                      |
| Subscribe a browser to push notifications (`POST /api/notifications/push/subscriptions`)                  | --                                                                  |
| Delete the account (`DELETE /api/account`)                                                                | `delete_my_account`                                                 |
| Admin: delete a user or sign one out                                                                      | `delete_user`, `revoke_user_sessions`                               |
| Admin: change the server settings (`PATCH /api/admin/settings`) or invite (`POST /api/admin/invitations`) | --                                                                  |
| Admin: cancel the outstanding invitations (`POST /api/admin/invitations/cancel`)                          | --                                                                  |
| Admin: add, change or delete a sign-in provider                                                           | `add_oidc_provider`, `update_oidc_provider`, `delete_oidc_provider` |
| Admin: change the sign-in settings (`PATCH /api/admin/sign-in-settings`)                                  | `update_sign_in_settings`                                           |

The lists are `SESSION_ONLY_OPERATIONS` and `SESSION_ONLY_TOOLS` in `packages/api-spec/src/session-only.ts`;
the OpenAPI document marks each operation. Nothing that sends data in is among them.

## Available Metrics

The following metrics are available for querying and manual entry:

| Metric                     | Unit        | Description                               |
| -------------------------- | ----------- | ----------------------------------------- |
| `heart_rate`               | bpm         | Heart rate in beats per minute            |
| `resting_heart_rate`       | bpm         | Resting heart rate                        |
| `hrv_rmssd`                | ms          | Heart rate variability (RMSSD)            |
| `hrv_sdnn`                 | ms          | Heart rate variability (SDNN)             |
| `weight`                   | kg          | Body weight                               |
| `body_fat`                 | percent     | Body fat percentage                       |
| `bone_mass`                | kg          | Bone mass                                 |
| `lean_body_mass`           | kg          | Lean body mass                            |
| `body_water_mass`          | kg          | Body water mass                           |
| `height`                   | m           | Height in meters                          |
| `steps`                    | count       | Step count                                |
| `distance`                 | m           | Distance traveled                         |
| `floors_climbed`           | count       | Floors climbed                            |
| `calories_active`          | kcal        | Active calories burned                    |
| `calories_total`           | kcal        | Total calories burned                     |
| `calories_basal`           | kcal        | Basal metabolic calories                  |
| `spo2`                     | percent     | Blood oxygen saturation                   |
| `respiratory_rate`         | breaths/min | Respiratory rate                          |
| `body_temperature`         | celsius     | Body temperature                          |
| `basal_body_temperature`   | celsius     | Basal body temperature                    |
| `blood_glucose`            | mmol/L      | Blood glucose level                       |
| `blood_pressure_systolic`  | mmHg        | Systolic blood pressure                   |
| `blood_pressure_diastolic` | mmHg        | Diastolic blood pressure                  |
| `vo2_max`                  | mL/kg/min   | VO2 max                                   |
| `readiness_score`          | score       | Readiness score (0-100)                   |
| `resilience_score`         | score       | Resilience score (0-100)                  |
| `activity_score`           | score       | Activity score (0-100)                    |
| `stress_high_sec`          | sec         | Time in high stress per day               |
| `recovery_high_sec`        | sec         | Time in high recovery per day             |
| `hydration`                | mL          | Water drunk per day                       |
| `fitness_age`              | years       | Garmin fitness age                        |
| `productivity_score`       | score       | Productivity score (0-100)                |
| `weather_code`             | wmo         | WMO weather code (Open-Meteo)             |
| `weather_temperature`      | celsius     | Outdoor temperature at 2 m                |
| `weather_precipitation`    | mm          | Precipitation per hour                    |
| `weather_wind_speed`       | m/s         | Wind speed at 10 m                        |
| `strength_score`           | points      | Strength score (read only)                |
| `strength_score_<group>`   | points      | Strength score of one group               |
| `ffmi`                     | kg/m²       | Fat-free mass index (read only)           |
| `ffmi_normalized`          | kg/m²       | Fat-free mass index, normalized to 1.80 m |
| `fitness_score`            | points      | Fitness scorecard score (read only)       |

The weather metrics are hourly rows with source `open_meteo`, written by the [weather sync](open-meteo.md).

The strength score metrics are calculated by Aurboda and cannot be written or deleted; the groups
are chest, shoulders, back, biceps, triceps, quadriceps, hamstrings and glutes (see
[Strength score](features/strength-score.md#stored-as-daily-metrics)).

The fat-free mass index metrics are calculated by Aurboda from weight, body fat, lean body mass and
height, and cannot be written or deleted either (see [Fat-free mass index](features/fat-free-mass-index.md)).

The fitness score metric is calculated by Aurboda from the user's fitness scorecard, and cannot be
written or deleted either (see [Fitness scorecard](features/fitness-scorecard.md#the-stored-score)).

## Connecting with Claude Desktop

To connect Claude Desktop to your Aurboda MCP server with an [API
token](#bearer-token-for-claude-desktop--api-clients):

1. In Aurboda, go to **Settings → API tokens** and create a token: **Read my data** if it should only read, **Full access**
   if it may also change things
2. Put the MCP server URL and the token in Claude Desktop's configuration

Example Claude Desktop configuration (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "aurboda": {
      "type": "http",
      "url": "http://localhost:3000/mcp",
      "headers": {
        "Authorization": "Bearer aur_pat_…"
      }
    }
  }
}
```

## Example Conversations

Once connected, you can ask Claude questions like:

- "What was my heart rate yesterday?"
- "Show me a summary of my health data for January 15th"
- "How many steps did I take last week?"
- "Log that I just had a coffee"
- "Record my weight as 75.5 kg"
- "I meditated for 30 minutes starting at 2pm - add that as a tag"
- "Note that I felt dizzy around 11:40 this morning"
- "What did I comment on yesterday?"

## Input conventions

String values are trimmed of leading and trailing whitespace before validation, in MCP tool arguments as
well as in REST request bodies and query strings, at any depth (inside `data` records and arrays too).
Whitespace inside a value is kept, and a value that is only whitespace becomes empty, so a required field
still rejects it. Phone keyboards append a space after an autocompleted word: `"yoga "` reaches the tool
as `"yoga"`.

These keys keep their value exactly as sent, wherever they appear: passwords (`password`,
`current_password`, `new_password`), regular expressions and patterns (`pattern`, `regex`, `rule_regex`,
`strip_pattern`, `message_pattern`, `outcome_pattern`), markdown (`content`, `markdown`) and the WebAuthn
`response_json`.

`tz`, the IANA time zone that dates (`YYYY-MM-DD`) are read in and times are answered in, can be left out of every
tool that takes it, and is then the account's own (`tz` in the settings, UTC when there is none). Pass it only for
another zone; one that does not exist is a tool error that says so. In `update_user_settings` it is the setting itself, and leaving it out changes nothing. The REST API
keeps its own defaults, which for some endpoints is UTC.

A time that is passed in does not depend on `tz`: it is UTC and ends in `Z` (`2026-12-29T13:00:00Z`).
`expected_updated_at` of `update_note` also takes an offset, so that the `updated_at` a tool answered can be passed
on as it is.

`add_food_item` and `update_food_item` take the nutrients as one object, `nutrients`, with an amount per name, such
as `{ "calories": 120, "protein": 3.2 }`. A name that is not a nutrient is an error. The nutrients at the top level,
as REST takes them, still work.

## Error Handling

The MCP server returns standard JSON-RPC error responses:

- Invalid metric names will list all valid metrics in the error message
- Invalid date formats will prompt for ISO 8601 format
- Authentication errors return HTTP 401
- Session mismatch errors return HTTP 403

A tool that fails answers with a message written for the caller, such as "Activity not found". An internal
failure (database, network or a bug) answers "Internal server error", or a short text such as "Merge failed",
and the real error is logged on the server only.
