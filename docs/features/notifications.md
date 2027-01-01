# Notifications

One central place for everything the server wants to tell a user: a 🛎 bell with an unread badge,
read state, and per-type switches for whether a type shows under the bell and whether it is pushed
to the phone app and to the browsers the user turned push on in.

## Model

Notifications live in the user's own database, in two tables:

- `notifications`: one row per notification: `type`, `title`, optional `body`, `link` (an in-app
  path such as `/admin/users/alice`) and `data` (type-specific JSON), `actions` (the buttons it
  offers, see [Actions](#actions)), an optional unique `dedupe_key`, the two switches `in_app` and
  `push` as they were when it was raised, and `read_at`.
- `notification_preferences`: one row per type the user has changed. A type without a row has both
  switches on.

`type` is plain text, not an enum, so a type can be added without a schema change. The types and
their labels are the registry `notificationTypes` / `notificationTypeInfo` in
`packages/api-spec/src/schemas/notifications.ts`.

Each type belongs to a **group** (`feed`, `data_sources`, `reminders`, `goals`, `app`, `admin`), which is how Settings →
**Notifications** lays them out: one block per group in that order, and none for a group with no
type this user can receive.

| Type                    | Group        | Raised when                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Who gets it                                                                                           |
| ----------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `feed_follow_request`   | Feed         | A first `Follow` arrives while you approve followers by hand                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | The followed user                                                                                     |
| `feed_new_follower`     | Feed         | A `Follow` is accepted on arrival (a redelivery from an accepted follower raises nothing; approving a request by hand raises nothing either)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | The followed user                                                                                     |
| `feed_follow_accepted`  | Feed         | A person you asked to follow accepts after the follow waited at least five minutes (an instant auto-accept is not news; tag follows and relays never raise it)                                                                                                                                                                                                                                                                                                                                                                                                                                                               | The follower                                                                                          |
| `feed_reply`            | Feed         | A new Note replying to one of your posts arrives on the live inbox (from anyone; a reply that also mentions you is one reply)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | The author of the post replied to                                                                     |
| `feed_mention`          | Feed         | A new Note mentioning you arrives on the live inbox, from anyone                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | The mentioned user                                                                                    |
| `feed_like`             | Feed         | Someone likes one of your posts for the first time (an `Undo` leaves the notification alone)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | The post's author                                                                                     |
| `feed_boost`            | Feed         | Someone boosts one of your posts for the first time (a boost by a hashtag account on the tag actor host is the tag feed listing it and raises nothing)                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | The post's author                                                                                     |
| `feed_post`             | Feed         | A new top-level post, or a boost card, from a person you follow whose bell is on in your Following list, or a new post arriving through a followed tag whose bell is on in your Followed tags list, that your timeline shows (`timeline_show_replies`)                                                                                                                                                                                                                                                                                                                                                                       | The reader                                                                                            |
| `challenge_comment`     | Feed         | Someone posts a top-level comment in the comment thread of a challenge you host or take part in (once per new post; not for edits, shares or the result post); also one that a member's server writes when they [improve](challenges.md#updates-in-the-thread)                                                                                                                                                                                                                                                                                                                                                               | The host and every local member except the author                                                     |
| `challenge_reply`       | Feed         | Someone replies under a top-level post of a challenge thread that you follow: your own post, one you replied under, or one you chose to follow with its bell (see [Challenges](challenges.md#comment-thread)); a post you chose to stop following raises nothing                                                                                                                                                                                                                                                                                                                                                             | The host and local members who follow the post, except the author                                     |
| `challenge_joined`      | Feed         | Someone joins a challenge you host: a user of this server, a member another Aurboda server registers, or a QuantPub join (once per person: a re-registration or a leave and rejoin raises nothing; your own membership never does); see [Challenges](#challenges)                                                                                                                                                                                                                                                                                                                                                            | The host                                                                                              |
| `challenge_finished`    | Feed         | A challenge you host or take part in has ended, with where you placed: on the host's server with the result sweep, 6 hours after the end (up to 24 hours while a member's server cannot be reached), whatever `announce_winner` says; for a challenge hosted on another server, from your own server; once per challenge; see [Challenges](#challenges)                                                                                                                                                                                                                                                                      | The host and every active local member; a member of a challenge hosted elsewhere, on their own server |
| `autoshare_pending`     | Feed         | An [auto-share rule](auto-share-rules.md#pending-share-notification) is about to share a new activity; revised in place to "was shared" or "will not be shared" (also when the share no longer happens)                                                                                                                                                                                                                                                                                                                                                                                                                      | The activity's owner                                                                                  |
| `garmin_key_expiring`   | Data sources | A [Garmin Personal API key](../garmin.md#expiry-reminders) has 14 days left, again at 3 days, once it has expired, and once Garmin refuses it; checked by the five-minute sync tick, each step once per expiry date (the refusal once per refusal; again about every 90 days while a dead key stays connected, once the read reminder is pruned), and marked read when the key is replaced or disconnected                                                                                                                                                                                                                   | The key's owner                                                                                       |
| `garmin_history`        | Data sources | The [history requests](../garmin.md#history-backfill) of a Connect with Garmin connection settle without all of it: historical data not shared (opens the Garmin page), Garmin accepted none, only part, or accepted but nothing older arrived (these open the Garmin export import); once per outcome per connection, checked by the five-minute sync tick, and marked read when Garmin is connected again or disconnected                                                                                                                                                                                                  |
| `sync_auth_failed`      | Data sources | A connected data source's sync is refused: a 401/403, a rejected refresh token, or a dead Garmin login or Connect with Garmin grant (a Garmin Personal API key stays with `garmin_key_expiring`); checked by the hourly [sync alerts](#sync-alerts) job, once per refusal streak (a sync that works again ends the streak; a streak that outlasts a read notification's 90 days notifies again, as for `garmin_key_expiring`); opens the source's page                                                                                                                                                                       | The source's owner                                                                                    |
| `sync_stale`            | Data sources | A connected source that has delivered data sends nothing for the days set on its page (default 3 for pulled sources, 7 for pushed ones; `sync_stale_days`); checked by the hourly [sync alerts](#sync-alerts) job, once per quiet period (new data ends it); also when [one app or type of data](../health-connect.md#when-one-app-or-type-stops) stops arriving through Health Connect while others go on, checked daily; opens the source's page                                                                                                                                                                           | The source's owner                                                                                    |
| `implausible_values`    | Data sources | Health Connect or [Health Bridge](../health-bridge.md) brought a value past the [plausibility limits](../health-connect.md#plausibility-limits) (a night mostly deep sleep, an impossible HRV), which was left out; raised by the Health Connect upload route and the Health Bridge receiver on the first rejection of a kind from a writing app (dedupe key `implausible_values:<health_connect\|health_bridge>:<kind>:<app>`, the app id cut to 200 characters), so it can come again only once the earlier one is pruned, as `garmin_key_expiring`; later ones are only counted in the audit log; opens the source's page | The data's owner                                                                                      |
| `reminder`              | Reminders    | A [reminder](reminders.md) you set up is due (once per occurrence; its earlier unread ones are marked read)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | The reminder's owner                                                                                  |
| `check_in_due`          | Reminders    | A slot of a [check-in](check-ins.md) form you scheduled is due (once per slot, within an hour of its time; marked read when a check-in does or skips the slot); a routine's lists its items and offers Done and Skip                                                                                                                                                                                                                                                                                                                                                                                                         | The form's owner                                                                                      |
| `important_date`        | Reminders    | A [person](people.md)'s birthday or other date with a notice set is that many days away, from 08:00 local time on that day (once per occurrence)                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | The person's owner                                                                                    |
| `scorecard_retest`      | Reminders    | A result a [fitness scorecard](fitness-scorecard.md#reminders) test stands on leaves its window within the test's lead (default 30 days, or a quarter of the window when that is shorter), from 08:00 local time, once per result; see [Fitness scorecard](#fitness-scorecard)                                                                                                                                                                                                                                                                                                                                               | The scorecard's owner                                                                                 |
| `strength_plan_due`     | Reminders    | A [strength workout planned](strength-plans.md#reminder-on-the-planned-day) for today has no session yet, from the time set (default 07:00 local) to the end of the day, once per plan and day; see [Planned workouts](#planned-workouts)                                                                                                                                                                                                                                                                                                                                                                                    | The plan's owner                                                                                      |
| `goal_out_of_range`     | Goals        | A goal with a maximum (metric, measure or trend) goes from in range to over it, checked by the reminder scheduler at most every 15 minutes; once per goal and window (dedupe key `goal_out_of_range:<goal>:<window's first day>`), never for a goal first seen over it; marked read once back in range; see [Goals over their maximum](#goals-over-their-maximum)                                                                                                                                                                                                                                                            | The goal's owner                                                                                      |
| `goal_streak`           | Goals        | A goal's [streak](goals.md#streaks) of at least three finished days is short today, at the morning plan and again at the last call; or a streak reached 7, 14, 30, 60 or 100 days or a new best (the morning after); see [Goal streaks](#goal-streaks)                                                                                                                                                                                                                                                                                                                                                                       | The goal's owner                                                                                      |
| `plan_trial_ending`     | Aurboda      | A free trial ends in 14, 3 or 1 days (once per threshold and end date, so an extended trial starts over), also mailed to a confirmed email address; checked by the hourly [plan reminders](#plan-reminders) job                                                                                                                                                                                                                                                                                                                                                                                                              | The trial account (an admin never has a trial)                                                        |
| `email_unconfirmed`     | Aurboda      | The account's confirmed email address was also confirmed by an older account, which keeps it (once, at the first start of a server that allows [one account per address](../account-recovery.md#verifying-the-address)); links to Settings                                                                                                                                                                                                                                                                                                                                                                                   | The newer account                                                                                     |
| `api_token_expiring`    | Aurboda      | An [API token](../mcp-server.md#bearer-token-for-claude-desktop--api-clients) you used in the last 30 days expires within 3 days (once per token and expiry); checked by the hourly [API token expiry](#api-token-expiry) job, and marked read when you change the expiry or revoke the token                                                                                                                                                                                                                                                                                                                                | The token's owner                                                                                     |
| `confirm_wait`          | Aurboda      | A browser or app that is logged in to the account and cannot confirm asked to [go on without](../account-recovery.md#logged-in-but-unable-to-confirm) after three days (once per wait). Has no switches, and stays unread for the three days                                                                                                                                                                                                                                                                                                                                                                                 | The account itself                                                                                    |
| `release`               | Aurboda      | The server starts with a newer section in its [changelog](changelog.md) than the last one announced (once per section, newest only)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Every user                                                                                            |
| `admin_signup`          | Admin        | An account is created (password, passkey or single sign-on signup), or a single sign-on signup could not be finished nor rolled back                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Every admin except the new account itself                                                             |
| `admin_trial_expired`   | Admin        | An account's free trial ended without a payment, seen by the hourly [plan reminders](#plan-reminders) job within 3 days of the end (once per end date)                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Every admin except the account itself                                                                 |
| `admin_account_deleted` | Admin        | A user deletes their own account (REST `DELETE /account`, MCP `delete_my_account`), once the deletion has gone through; an admin deleting an account raises nothing                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Every admin except the deleted account                                                                |
| `import_finished`       | Admin        | A [shared food library import](../livsmedelsverket.md#how-sync-works) finished or failed (once per job); a job the stale-job reaper marks failed after a restart or stall raises nothing                                                                                                                                                                                                                                                                                                                                                                                                                                     | Every admin, the one who started it too                                                               |

The feed types are raised by the ActivityPub inbox (`apps/backend/src/services/activitypub/federation.ts`)
from pure builders in `apps/backend/src/services/social-notifications.ts`, after the event is stored,
and each carries a `dedupe_key` (the object or activity id) so a redelivery is stored once. Neither
the on-follow backfill of a followee's older posts nor an `Update` of a stored post raises
anything. `feed_post` is narrowed per account by the bell in the Following list and per tag by the bell in
the Followed tags list (`notify_on_post`): the type's switches turn the whole kind on or off, the
bells pick the accounts and the tags. A followed tag boosts every post carrying it, replies
included; only its top-level posts raise `feed_post` (a person's boost of a reply still does). Replies and
mentions ignore the bell, since they are addressed to you. A read-only account stores no new
inbound posts, so it gets no reply, mention or post notifications; follows and reactions still
notify.

## The two switches

Each type has an **In-app** switch (show under the bell) and a **Push** switch (deliver to the
Android app and to subscribed browsers, see [Browser push](#browser-push)), on by default unless the type says
otherwise (`default_in_app`, `default_push` in the registry; `release` starts with push off), set in Settings → **Notifications** or with `PUT
/notifications/types/:type`. They are applied when a notification is raised, and copied onto the
row:

- both on: stored, shown under the bell and listed for push;
- one off: stored with that switch off, so it is left out of that list;
- both off: not stored at all.

A type split off from an older one starts from the older type's switches until it is given its own:
`challenge_reply` follows `challenge_comment`, so someone who turned challenge posts off before replies
became a type of their own is not notified of replies either. Setting one switch of such a type
stores the other as it was being followed, so turning `challenge_reply`'s in-app switch off keeps its
push switch off when `challenge_comment`'s was.

A type marked `always_on` in the registry has no switches: it is always raised with both on, is not listed in Settings,
and `PUT /notifications/types/:type` answers `404` for it. `confirm_wait` is the only one.

Changing a switch affects notifications raised from then on, not the ones already stored.
**Mark all read** stamps every unread row, push-only ones included: a device poller asks for
unread ones only, so it also withdraws whatever has not been pushed yet, which is intended.
The exception is `confirm_wait`, which is about the safety of the account and has to reach every device: it stays unread for
three days, also when it is opened or after **Mark all read**, and can be marked read after that. For those three days it is
also listed before newer ones.
Admin-only types are listed and settable for admins only.

A read-only account (see [plans and billing](../admin.md#plans-and-billing)) can still mark notifications read, since the
reminders about its plan are addressed to exactly that account, and it can still change the switches and manage its
browser push (subscribe, remove a browser, send the test push), since push is how it hears that its plan needs
renewing. Running a notification's [action](#actions) writes data, so that answers `402`.

## Actions

A notification can offer buttons: `actions` is a list of `{ key, label }`, empty for most types.
The client never interprets one: it shows a button per entry and calls `POST
/notifications/:id/actions/:key` (MCP `run_notification_action`). The server owns the meaning: it
maps the notification's type and the key to a handler (registered in `apps/backend/src/api.ts`),
runs it, and revises the notification with the outcome. Running an action marks the notification
read and clears its actions, so it runs at most once; a second call answers 404. When the handler
cannot do it (the activity was already shared, say) the answer is 409 with the reason, and the
notification is still revised to say what happened.

The actions so far:

- `skip` ("Don't share") on `autoshare_pending`,
- `done` ("Done") and `skip` ("Skip") on the `check_in_due` of a [routine](check-ins.md#routines):
  Done saves the routine as preset for the slot and revises the notification to "Done at HH:MM",
  Skip records the slot as skipped and revises it to "Skipped" (see
  [the due notification](check-ins.md#due-notification)). A check-in done or skipped in the page
  clears the actions too.

## Browser push

A browser can receive the push notifications too, as system notifications, with no Aurboda tab
open (Web Push). Settings → **Notifications** has **Push in this browser**: **Enable** asks the
browser for permission and subscribes it, **Disable** unsubscribes it, **Send test** sends "Aurboda
can reach this browser" to every subscribed browser, and the user's other subscribed browsers are
listed with **Remove**. When the browser has blocked notifications the section says so and how to
allow them again. The bell's dropdown and the top of the Notifications page (which the bell opens on a
narrow screen) offer enabling once (dismissing it is remembered in that browser) to a signed-in
user whose browser is not subscribed; while the page is open the dropdown leaves it out. Neither is shown inside the Android
app's embedded pages (the app delivers natively), in a browser without the Push API, or when the
server does not offer push. On an iPhone or iPad, push works only for a web app added to the home
screen, which the text says. Signing out unsubscribes the browser and takes its Aurboda notifications
off the screen; the Android app does the same with the phone's shade ([Notifications in the app](../android-app.md#notifications)).
A browser that could not finish that, being offline for example, unsubscribes the next time
Aurboda opens in it. After signing in again, turn push on again in Settings. Also, a subscription
that the signed-in account does not list (another account used the browser, or it was removed from
elsewhere) is dropped when the app loads and before enabling, so one account's notifications never
show in another's session. When the app loads and the account's own subscription in this browser was
made with another VAPID key than the server's current one (`GET /notifications/push/config`), it is
replaced: unsubscribed and, with permission already granted, subscribed again with the current key
and registered; if that fails it is just dropped, so the offer shows again.

**Keys.** The server has one VAPID key pair, generated on first use and kept in the central
database's `server_settings` (`web_push_vapid_keys`). The VAPID subject is the web address
(`WEB_HOST`). Push is offered only when `WEB_HOST` is HTTPS (or `localhost`, for development),
since browsers refuse it elsewhere; `GET /notifications/push/config` answers `enabled: false`
otherwise.

**Subscriptions** live in the user's database, table `push_subscriptions`: `endpoint` (unique),
the keys `p256dh` and `auth`, `user_agent`, `created_at`, `session_issued_at`, `last_success_at` and
`failure_count`. Subscribing the same endpoint again updates it. The endpoint must be an HTTPS URL on a public
address (the outbound check federation uses), checked when subscribing and again before each send.
A user keeps at most 20; past that one whose session has ended is dropped, else the one that has gone longest
without a push. Answers never include the keys: a subscription is listed with a browser label derived from its
user agent ("Firefox on Android"). Subscribing
[needs a signed-in session](../mcp-server.md#what-needs-a-signed-in-session): an API token is answered `403`, since
a subscription sends the account's notifications out, and revoking the token would not stop it.

**When sessions end.** A subscription counts until the session that made it is ended. When the account's
sessions are ended (a new password, a removed one, **Sign out everywhere**, an admin signing the user out), the
browsers that were signed out get nothing more and leave the list. The browser that stays signed in registers
again by itself. A session that runs out because the browser was not used for 30 days does not stop its pushes;
the browser is unsubscribed when Aurboda is next opened in it. `session_issued_at` holds when the session was
issued (`created_at` stands in for it in older rows) and is compared with `sessions_valid_from`, as the session is
([account-recovery.md](../account-recovery.md#existing-sessions)). A push already handed to the push service
for a browser that is off can still show for up to a day, and one already on the screen stays. A new
`SESSION_SECRET` signs everyone out but does not stop push: a browser gets it until Aurboda is opened there, or
until **Sign out everywhere**. Rows that no longer count stay, so that their browser can register again.

**Sending.** When a notification with its push switch on is stored, the notifier queues a job
(pg-boss queue `web-push`) and returns; the raise never waits for it nor fails because of it.
The job sends `{ id, type, title, body, link }`, encrypted to each browser by the Web Push standard
so the push service cannot read it, with a TTL of one day and, for a notification with a dedupe
key, a `Topic` derived from that key. A revised notification (such as `autoshare_pending` turning
into "was shared") is queued again under the same topic and with the same notification id as its
tag, so it replaces the one shown. A notification already read when the job runs is not sent.
An answer of 404 or 410 deletes the subscription, and so does 403: the push service answers it when
the server's VAPID key no longer matches the one the browser subscribed with; a success stamps `last_success_at` and clears
`failure_count`; any other failure counts up, and the job is retried twice with backoff, to the
failed browsers only. A subscription that fails 20 times in a row is deleted. A notification
marked read elsewhere is not withdrawn from the browser.

**Service worker.** `apps/web/public/sw.js` (served at `/sw.js` with `Cache-Control: no-cache`)
does this, and [opens the app without a connection](offline.md#the-app-itself). On `push` it shows the notification, tagged with its id;
a click focuses an open Aurboda tab and navigates it (or opens one) to the notification's `link`,
or `/notifications` without one, with `?notification_read=<id>`. The page then marks it read, as a
click in the bell does, and drops the parameter from the address.

## Sync alerts

`sync_auth_failed` and `sync_stale` come from an hourly pg-boss job, `sync-alerts` (cron `7 * * * *`,
`apps/backend/src/services/sync-alerts.ts`), which checks every account that is not read-only. Both
use a dedupe key, so the hourly repeat stores nothing new:

- `sync_auth_failed:<source>:<first refusal>`. The first refusal is `oauth_tokens.refused_at` for Oura,
  Strava, the Garmin login and Connect with Garmin, and `sync_state.auth_failed_at` for Gravl, Home
  Assistant, RescueTime, Last.fm, calendars and Nextcloud. Both are kept through later failures and cleared by
  the next successful sync, so the next refusal starts a new streak. `sync_state.auth_failed_at` is
  also cleared when the source's credentials are replaced or removed (its key, username, calendar
  URLs, Home Assistant URL or token, or the Gravl token or OAuth grant), so a refusal of the new ones
  starts a new streak rather than being swallowed by the old one. Renaming a calendar, or reordering
  them, keeps the refusal.
- `sync_stale:<source>:<last data time>`. The quiet period is known by the time of the source's
  newest data, or of its last arrival when that is later, which stays the same until something new arrives.

A daily job, `health-connect-stream-alerts` (cron `37 6 * * *`,
`apps/backend/src/services/health-connect-stream-alerts.ts`), raises `sync_stale` for one app that stopped
writing one or more types of data to Health Connect while other data still arrives. It has a queue of its own
because it reads every Health Connect record of the last months. Its key is
`sync_stale:health_connect:<app>:<day>`: the app's package name (its first 200 characters) and the UTC day
the last of the types it lists went quiet, so a type that stopped no later and passes a longer limit
afterwards raises nothing new. Its `data` holds `source` (`android_app`), `app`, `record_types`, `days` and
`last_day`. The rules are in
[Health Connect → When one app or type stops](../health-connect.md#when-one-app-or-type-stops).

A source whose sync is being refused raises no `sync_stale`, since `sync_auth_failed` already says
why nothing arrives; neither does Garmin while its only connection is a refused or expired Personal
API key, which `garmin_key_expiring` covers. What counts as connected, refused and "last data" per
source is in [Data sources → Sync alerts](../data-sources.md#sync-alerts).

## Goal streaks

`goal_streak` nudges a [goal streak](goals.md#streaks) that is short today, so that it is not lost
by forgetting. The reminder scheduler (every five minutes) raises it at two local times, the user
setting `goal_streak_reminders: { morning, last_call }` (`HH:MM` in five-minute steps, or null for
none; default 07:00 and 18:00; the morning earlier than the last call when both are set), set in
Settings → **Notifications** under **Goals** or through `PATCH /api/user/settings` and
`update_user_settings`. A time is due for three hours after it passes.

- **Morning plan**: the streaks that are open today, each with what it still needs ("Zone 2: 33
  more minutes today for an 11-day streak"; several goals are one notification, "2 streaks to keep
  today", one line each).
- **Last call**: only what is still short then ("Zone 2: 21 more minutes before midnight for day
  11"). It is a notification of its own, not a revision of the morning one, and marks the morning
  one read: the Android app polls for unread push notifications created after the last one it saw,
  so a revised row would never reach the phone again.
- Only a streak with at least **three** finished days is nudged. A goal with only a maximum is never
  open, so it never nudges.
- A nudge **clears itself**: once none of its goals is open any more (checked at most every 15
  minutes while one is unread), and at the latest the next day, it is marked read. Its amounts are
  the ones when it was raised.
- **Milestones**: at 7, 14, 30, 60 and 100 finished days, and the first morning the run is one
  longer than the longest earlier run in two years (when that one was at least three days), a note
  of its own ("Zone 2: 16 days on target in a row, a new best"), once per goal and day. It comes
  with the morning plan, or with the last call when the morning plan is off or was missed (the
  server down through its three hours). A goal never gets two notifications at once: when the goal
  at a milestone is also nudged, the nudge tells it ("Zone 2: 7 days on target in a row", body "11
  more minutes today for an 8-day streak. Best: 15."; in a nudge for several goals, its line starts
  "Zone 2: 7 days in a row."), and the milestone has no notification of its own.

Nothing is stored besides the notifications: which slot was handled lives in memory, as does each
running streak's earlier best (two years of history are read for it on a milestone, for a goal in
the morning plan, and otherwise once per run), and every notification has a dedupe key
(`goal_streak:<day>:<slot>`, `goal_streak:milestone:<goal>:<day>`), so a restart can at worst
recompute, never notify twice. The pure parts are in
`apps/backend/src/services/goal-streak-nudges.ts`, the tick in `goal-streak-notifications.ts`.

## Goals over their maximum

`goal_out_of_range` tells you when a goal with a maximum (a metric, measure or trend goal, your own
or a default one such as Zone 5) goes from in range to **over** its maximum: "Zone 5: 12 min, over
your 10 min" (or "Zone 5: over your 10 min" when the two round to the same text). It links to the
goal's history, `/goals?history=<goal id>`. Exactly the maximum is in range, and so is a value below
the minimum: falling short is what the [streak nudges](#goal-streaks) are for.

- **Once per goal and window.** The dedupe key is `goal_out_of_range:<goal>:<window's first day>`,
  where the window's first day is the first day of the goal's rolling window as of when the progress
  was read, in your timezone, so it moves on a day each day; a trend goal has no window, so its day
  is the day itself. A goal that goes over, back in range and over again while its window's first
  day stays the same notifies once, since both raises have the same dedupe key.
- **Only on the way over.** A goal that is already over its maximum when it is first seen (when this
  type shipped, when the goal is new, or when its maximum changed) does not notify until it has been
  back in range once.
- **It clears itself**: once the goal is back in range, or is removed or loses its maximum, the
  notification is marked read. A goal that stays over keeps its one unread notification, with the
  amounts from when it was raised.
- **Checked every 15 minutes at most.** The reminder scheduler's five-minute tick runs it right after
  the streak check and shares that check's progress read, the one the Goals page shows, at most once
  per 15 minutes per user; history is never read.
- **What is stored**: the `goal_range_state` table holds, per goal with a maximum, the maximum and
  whether it was last seen over it, so a restart or an overlapping deploy neither misses nor repeats
  one.
- With both of the type's switches off the check is skipped altogether: nothing is read or stored.
  Turned back on, a goal that went over meanwhile notifies then.

The pure parts are in `apps/backend/src/services/goal-out-of-range.ts`, the tick in
`goal-streak-notifications.ts`.

## Fitness scorecard

`scorecard_retest` says when a result the [fitness scorecard](fitness-scorecard.md#reminders) stands
on is about to leave its window, so the test is retested before its points drop. Each test sets it
with `remind` (default on) and `remind_days_before` (default 30 days, or a quarter of the window when that is shorter). The reminder scheduler looks once a
day per user, from 08:00 local time: when a test is due, one notification covers it and every test
due within the next 7 days ("VO2 max: time to retest", or "3 tests to retest on your fitness
scorecard"), linking to the test (`/fitness#test-<id>`) or to `/fitness`. A one-test notification
says what the test falls back to afterwards. An unread one is marked read once none of its tests
stands on the result it named any more, which is what a retest does.

Which result each test was reminded about is stored with the scorecard (`reminded`, a row id to the
result's time), so a result is reminded about once; the dedupe key
`scorecard_retest:<first row id>:<its result's time>` keeps a restart from raising it twice, and
which day was handled lives in memory. The service is `apps/backend/src/services/scorecard/reminders.ts`.

## Planned workouts

`strength_plan_due` reminds of a [strength workout planned](strength-plans.md#reminder-on-the-planned-day)
for today that has no session yet. The reminder scheduler (every five minutes) raises it from the
user setting `strength_plan_reminder_time` (`HH:MM` in five-minute steps, local time in the user's
time zone, default 07:00; null resets it), set in Settings → **Notifications** under **Reminders**
or through `PATCH /api/user/settings` and `update_user_settings`. It is due from that time until
the end of the local day, so a plan made for today after the time is reminded at the next tick.
Routines (plans without a day) are never reminded.

- One notification per plan, "Planned today: Push", linking to `/strength/live?plan=<id>` to start
  it.
- A plan with any session is done, so it is not reminded: neither one started earlier in the day nor
  one started early.
- An unread reminder is marked read once a session of its plan exists, once the plan is deleted or
  moved to another day, and the next day.
- The dedupe key `strength_plan_due:<plan id>:<day>` keeps a restart from raising it twice, and which
  plans were handled today lives in memory. A switched-off type is marked handled too, so it is not
  retried all day.

The service is `apps/backend/src/services/strength-plan-reminders.ts`.

## Plan reminders

`plan_trial_ending` and `admin_trial_expired` come from an hourly pg-boss job, `plan-notifications`
(cron `23 * * * *`, `apps/backend/src/services/plan-notifications.ts`), which does nothing while
[billing](../admin.md#plans-and-billing) is off. It visits every account on the `trial` plan that is
not an admin's:

- While the trial runs, the account is reminded at 14, 3 and 1 days before its end. A threshold at
  or past the trial's own length (from the account's creation to the end) is skipped, so a 14-day
  trial is reminded at 3 and 1 only. A missed tick sends only the threshold the trial is in now,
  never the ones it passed. The dedupe key
  `plan_trial_ending:<threshold>d:<end>` stores each reminder once, and a trial an admin extends
  gets new keys.
- A reminder that was stored is also mailed (kind `trial_ending`) when email is set up and the
  account has a confirmed address. The mail goes with the stored notification only: a reminder
  that was not stored (already sent, or both of the type's switches off) sends no mail, and a mail
  that fails is logged and not retried.
- Once the trial has ended without a payment (grace or read-only), every admin gets
  `admin_trial_expired`, keyed `admin_trial_expired:<username>:<end>`. Only an end within the last
  3 days is reported, so the first run after an upgrade does not report old expiries.

## API token expiry

`api_token_expiring` comes from an hourly pg-boss job, `api-token-expiry` (cron `41 * * * *`,
`apps/backend/src/services/api-token-expiry.ts`). It is not mailed.

- A token gets the notice when it expires within 3 days, was used in the last 30 days and was made to
  live longer than 3 days. A request that was refused does not count as use. A token used for the first
  time, or again, inside the 3 days gets the notice at the next run.
- The notice says when the token stops working, as a date and time in UTC.
- The dedupe key `api_token_expiring:<token id>:<expiry>` stores it once. Changing the expiry or
  revoking the token marks the notice read and releases its key, so an expiry moved away and back to
  the same time is told again. Changing an older token's expiry to within 3 days gives a notice within
  the hour. The job reads the token again after it stored the notice, and takes it back when the token was
  changed or revoked in the meantime.
- The same job deletes a token 30 days after it expired. Until then it is listed as expired, and a new
  expiry makes it work again. A token without an expiry never gets the notice and is never deleted by
  the job.

## Challenges

`challenge_joined` goes to the host, on the host's server, for every new member that server
records: a local user joining, an Aurboda server registering a remote member
(`POST /public/:username/:slug/members`), or a QuantPub join
(`POST /public/:username/challenges/:slug/members`). It is keyed on the challenge and the
member's identity (`challenge_joined:<challenge id>:<identity base URL>`), so a re-registration
raises nothing and neither does a leave and rejoin, which makes a new member row.
It is not raised for the host's own membership, nor for a challenge hosted on another server: that
server is the one that learns of the join, and Aurboda does not tell members about other members
joining.

`challenge_finished` is keyed on the challenge's canonical URL (`challenge_finished:<url>`):

- **On the host's server**, the [result sweep](challenges.md#completion--winner-announcement) tells
  the host and every active local member, each with their placing in the final standings ("You
  placed 2nd of 7 with 42.5 km."), whatever `announce_winner` says. It comes 6 hours after the end,
  or up to 24 hours later while a member's server cannot be reached
  (`challenges.finish_notified_at`).
- **On a member's own server**, for a challenge hosted elsewhere, the same sweep goes through the
  member's joined challenges by their own end time and grace period
  (`challenge_participations.finish_notified_at`). The placing is read from the host's public
  standings when the host is an Aurboda server. A QuantPub host that is not Aurboda serves no
  Aurboda public page, so there the notice comes 24 hours after the end, without a placing. A host
  that moved the end is followed: the stored end is updated and the notice waits for the new one.
- No server notifies members who live on other servers. Neither protocol has an "ended" message,
  and the winners' tagged result post stays as it is.
- Challenges that ended more than 3 days before this shipped raise nothing.

## Not raised yet: `export_ready`

There is no notification for a finished data export. Every export (`GET /export/dump`,
`export_data_dump`, the article Markdown export) answers within its own request, so there is no
export running in the background to tell anyone about. The type comes with a background export.

## API

| Route                                          | MCP tool                                   | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| ---------------------------------------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /notifications`                           | `list_notifications`                       | Newest first, `limit` (1–100, default 20), keyset `cursor` from `next_cursor`. The first page (no `cursor` or `ids`) starts with every `confirm_wait` of the last three days, on top of `limit`. By default the in-app ones; `push_only=true` lists those meant for push whatever their in-app switch. `unread_only` and `after` (ISO time, strictly after) narrow it, which is what a device poller uses with its high-water mark. `ids` (comma-separated, at most 100) lists only those notifications, read or not unless `unread_only` is set, so a device can update or withdraw the ones it shows; an id missing from the answer was deleted. `unread_count` always counts every unread in-app notification |
| `POST /notifications/:id/read`                 | `mark_notifications_read` with `id`        | Mark one read; an already read one keeps its first `read_at`, and a `confirm_wait` stays unread for three days                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `POST /notifications/:id/actions/:key`         | `run_notification_action`                  | Run one of the notification's `actions`; answers the revised notification, 404 when it offers no such action (any more), 409 with the reason when it cannot be done                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `POST /notifications/read-all`                 | `mark_notifications_read` with `all: true` | Mark every unread one read, except a `confirm_wait` younger than three days; returns how many                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `GET /notifications/types`                     | `list_notification_types`                  | The types this user can switch, with label, description, group and both switches                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `PUT /notifications/types/:type`               | `set_notification_preference`              | Body `{ in_app?, push? }` (at least one); 404 for an unknown type, one without switches, or an admin-only one for a non-admin                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `GET /notifications/push/config`               | —                                          | `{ enabled, public_key }`: whether the server offers browser push, and the VAPID key to subscribe with                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `GET /notifications/push/subscriptions`        | `list_push_subscriptions`                  | The subscribed browsers, without those whose session has ended; `endpoint_hash` (SHA-256 of its endpoint) marks this browser's own one `current` and lists it also when its session has ended, with `session_ended`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `POST /notifications/push/subscriptions`       | —                                          | Subscribe a browser with its `PushSubscription` JSON (needs a browser, so no MCP tool); 400 for an endpoint that is not HTTPS on a public address, 401 when the session has ended meanwhile, 409 when push is off                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `DELETE /notifications/push/subscriptions/:id` | `delete_push_subscription`                 | Remove a subscribed browser                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `POST /notifications/push/test`                | `send_test_push`                           | Send a test push to every subscribed browser (not stored); answers `reached` and `total`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `GET /events/stream`                           | —                                          | Server-Sent Events: an empty `event: notification` whenever the user's notifications change (and `event: timeline` for the [home timeline](feed.md#live-updates)); a stream, so no MCP tool                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

## The bell

On a wide screen the bell sits in the sidebar header (also when the sidebar is collapsed) and
opens a dropdown with the latest 20, **Mark all read**, and links to the full list and the
settings. On a narrow screen it sits in the top bar and links to `/notifications`, the full list
with **Load more**. The Android app opens the same page from **More → Notifications**. The badge
shows the unread count (`9+` above nine) and is live: raising, revising or reading a notification,
in this tab, another tab or through the API or MCP, pings the user's
[live stream](feed.md#live-updates) (`event: notification`, no content), and every open tab refetches
the bell within a second. The ping goes out after the row is stored, never delays or fails the
raise, and a raise that stores nothing sends none. The minute's refresh and the one when the
window regains focus stay as the fallback. Activating a notification marks it read and opens its
link.

## Pruning

Each time a notification is stored, read ones older than 90 days and any older than 365 days are
deleted.

## Adding a notification type

1. Add the type to `notificationTypes` and `notificationTypeInfo` in
   `packages/api-spec/src/schemas/notifications.ts` with its `group` (`admin_only` if only admins
   should get it).
2. Rebuild and regenerate: `pnpm --filter @aurboda/api-spec build`, then
   `cd packages/api-spec && pnpm generate`.
3. Raise it where the event happens:

   ```ts
   import { notifier } from '../services/notifications.ts'

   await notifier.raiseBestEffort(user, {
     type: 'my_type',
     title: 'Short headline',
     body: 'Optional details',
     link: '/in-app/path',
     dedupe_key: 'my_type:<something unique>',
   })
   ```

   `raiseBestEffort` logs and swallows any error, so it is safe on a hot path; `raise` throws and
   returns the stored row. Give a `dedupe_key` to anything a recurring job raises, so the same
   event is stored once however often the job sees it.

4. To change a notification once the event moves on, revise it by its dedupe key rather than
   raising a second one:

   ```ts
   await notifier.reviseBestEffort(user, 'my_type:<something unique>', {
     title: 'What happened',
     link: '/new/path',
     actions: [],
   })
   ```

   Only the fields given change; `created_at` stays, so a device poller does not deliver it again.

5. For buttons, give `actions: [{ key, label }]` when raising, and register a handler for
   `(type, key)` in the `runNotificationAction` handlers in `apps/backend/src/api.ts`.
