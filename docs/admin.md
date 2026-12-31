# Server administration

The first user to sign up becomes an admin. Admins manage server-wide settings (signup mode,
integration credentials, email (SMTP), the Garmin Connect Developer Program, Garmin Personal API keys, Sentry, plans and billing, support contacts, federation) from the web app's Admin Settings page. Those
settings, the admin list and the records below live in the central database (`CENTRAL_DB`, default
`aurboda`), not in any user's own database.

## User accounts

Every account has a row in the central `user_accounts` table, written at signup (password or
passkey) with the signup time. Accounts that existed before the table did get a row at the next
server start with no signup date and `pre_existing` set, since their signup date is unknown.

The row also holds the account's optional **email** address, given at signup or later in Settings
(**Profile**), over REST (`GET`/`PUT /account/email`, body `{ "email": "…" }`, `null` or an empty
string clears it) or over MCP (`get_my_email`, and `set_my_email` with a session token only, not an
API token or a connected MCP client). It is private: only the user and
the server's admins see it, it is never shown publicly and never federated. When the server sends
email (see [Email (SMTP)](#email-smtp)), a new address gets a verification link and, once verified,
lets the user reset a password or recover a passkey-only account (see
[account-recovery.md](account-recovery.md)); `email_verified_at` on the row records when. Changing a
verified address tells the previous one and holds recovery by email for three days
(`email_recovery_from`). Setting it never creates the
row: for an account without one (its signup could not write it; the next server start does) the
`PUT` answers `409` and `set_my_email` a tool error, and a signup's email is dropped with a logged
error, so a missing row still gets its trial from the backfill. The optional **display name**
given at signup is not on this row but a user setting (`display_name`), since it is part of the
public profile.

### Signup notification

Every admin gets an `admin_signup` [notification](features/notifications.md) when an account is
created, by password, passkey or single sign-on: "New signup: alice", linking to the account on
the Users page. A single sign-on sign-up notifies only once the identity is linked, so one that is
rolled back notifies nobody; if rolling it back fails, the admins instead get "Sign-up of alice needs
attention", since the kept account has no way to sign in. Either way every admin's own
audit log (**Audit log** in the menu) gets an entry naming the user and the provider, a warning for a
rolled-back sign-up and an error for a kept one, since the account's own audit log goes with it.
The very first account, which becomes the admin, notifies nobody. An admin can turn it off under the
bell or as a push in Settings → **Notifications**.

### Account deletion notification

When a user deletes their own account, every admin gets an `admin_account_deleted`
[notification](features/notifications.md) once the deletion has gone through, linking to the Users
page. An admin deleting an account raises nothing.

## Rate limits

The backend limits the request rate of the endpoints anyone can reach without an account, and of
uploads, in memory (the state starts empty after a restart). A limited request is answered `429`
with a `Retry-After` header in seconds and the usual error body,
`{ "error": "Too many requests. Try again in N seconds.", "success": false }`. The limits are
constants in `apps/backend/src/services/rate-limit.ts`, set well above what a person or the Android
app does; there is no admin setting for them.

| What                                                                                                                                                                                                                                               | Keyed by     | Limit                                |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ | ------------------------------------ |
| `POST /login`, the passkey sign-in and passkey signup options (`/webauthn/auth/*`, `/webauthn/signup/options`), OAuth `/token`, `/register`, `/v1/apps`, `/oauth/token`, `/oauth/revoke`                                                           | client IP    | 30 at once, then one every 2 s       |
| Registering an OAuth client or an app (`POST /register`, `POST /v1/apps`), on top of the limit above                                                                                                                                               | client IP    | 20 at once, then one a minute        |
| Single sign-on: `POST /auth/login/next`, `POST /auth/oidc/:provider/start`, `POST /auth/oidc/discover`, `GET /auth/oidc/callback`, `POST /auth/oidc/exchange`, `GET /auth/oidc/signup-info`, `POST /account/oidc/link/complete` ([sso.md](sso.md)) | client IP    | shared with `POST /login` above      |
| Finding the sign-in provider for an email (`POST /auth/oidc/discover`, or an email typed into `POST /auth/login/next`), the lookups that go out to the email's domain ([sso.md](sso.md#providers-found-from-the-email-dynamic-registration))       | client IP    | 10 at once, then one a minute        |
| The same lookups, per email domain; when spent, the domain's own origin is still tried, without WebFinger                                                                                                                                          | email domain | 20 at once, then one every 30 s      |
| `POST /signup`, `POST /webauthn/signup/verify`, `POST /auth/oidc/signup` (new accounts)                                                                                                                                                            | client IP    | 5 at once, then one every 10 min     |
| Accounts created by the same three; a refused or failed signup does not count. Refused as "Signups are temporarily limited"                                                                                                                        | everyone     | 30 at once, then one every 2 min     |
| Everything under `/public`, `/u` and `/oembed`: public posts, articles and their images, OG images, avatars, banners, dashboards, tag pages, the structured feed payload                                                                           | client IP    | 300 at once, then three a second     |
| A participant's challenge data (`GET /challenge-data/:username/:token`), which other instances poll                                                                                                                                                | client IP    | shared with `/public` above          |
| Statuses a connected app reads without a token (`GET /v1/statuses/:id`, `/v1/statuses/:id/context`, `/v2/instance`, [mastodon-api.md](mastodon-api.md))                                                                                            | client IP    | shared with `/public` above          |
| What a connected app does with its tokens (`POST`, `PUT` and `DELETE` under `/v1/statuses`, `GET /v1/accounts/verify_credentials`); a comment server does it for all its people from one address                                                   | client IP    | 120 at once, then two a second       |
| Custom icons (`GET /icons/:user/:id`)                                                                                                                                                                                                              | client IP    | 1000 at once, then 20 a second       |
| Uploads to an upload URL (`PUT` and `POST /uploads/:user/:token`)                                                                                                                                                                                  | client IP    | shared with `/public` above          |
| Avatar, challenge banner, custom icon, feed picture and journal attachment uploads, and minting upload URLs (`POST /uploads`), REST and MCP (`add_feed_image`, `add_note_attachment`, `create_upload_url`) together                                | account      | 30 at once, then one every 6 s       |
| `POST /account/email/verify`, `/account/recovery/request`, `/account/recovery/complete` (the emailed links)                                                                                                                                        | client IP    | shared with `POST /login` above      |
| Email verification links (`POST /account/email/verification`, a changed address, `send_email_verification`)                                                                                                                                        | account      | 3 an hour, then `429`                |
| Password reset and recovery links                                                                                                                                                                                                                  | account      | 3 an hour, the rest dropped silently |
| Waits of a session that cannot confirm (`POST /auth/confirmation/wait`, [account-recovery.md](account-recovery.md#logged-in-but-unable-to-confirm)); asking about one that runs does not count                                                     | account      | 3 an hour, then `429`                |
| Admin test mails (`POST /admin/email/test`)                                                                                                                                                                                                        | admin        | 10 an hour                           |
| Health Bridge pairing redeems (`POST /health-bridge/v1/pairing/redeem`, [health-bridge.md](health-bridge.md)); refused as `{ "error": "pairing_rate_limited" }`, the app's own shape                                                               | client IP    | 5 at once, then 5 a minute           |

A client IP is an IPv4 address or, for IPv6, the whole /64 network, which is usually one customer
line. The ceiling on accounts created by all clients together, about 700 a day, is there because
each one creates a database; an instance that expects more should raise it in the code
(`signups_total` in `apps/backend/src/services/rate-limit.ts`). An admin who sees "Signups are
temporarily limited" is looking at that ceiling: about six addresses each creating their five
accounts use it up, after which one account can be created every two minutes.

**Failed password logins** (`POST /login`, which connecting an MCP client also signs in through, and
the Basic auth of [`POST /ownTracks`](owntracks.md#authentication)) are
counted per username and per client IP, the two endpoints together. An API token sent as the password to
`/ownTracks` has no part in it: it is neither counted nor made to wait. After 5 failures for a username (20 from an IP) each further attempt waits 1 s,
doubling with every failure up to one minute; the counts are forgotten 15 minutes after the last
failure, and a correct password, or a password reset by an emailed link, clears the username's. The wait never grows past a minute, so
nobody can lock someone else out, and while it lasts even the right password is answered `429`
(the web sign-in page shows the wait). Passkey sign-in is not slowed by failed passwords.
A name that is not an account, the database's service user (`PGUSER`) included, is answered and counted
like a wrong password, without asking the database about the password.

Authenticated API traffic other than uploads and connected apps' (the Android app's sync and notification polling,
MCP) is not limited, and neither are the federation inboxes, which signatures already gate.

The per-IP limits need the client's real address. Behind the image's own nginx alone that works
out of the box; behind another reverse proxy set `TRUST_PROXY` (see
[Behind your own proxy](docker.md#behind-your-own-proxy)). Until then the backend cannot tell
visitors apart, so it leaves the per-IP limits off rather than put everyone in one bucket, and logs
a warning saying so once; the per-username and per-account limits and the ceiling on
new accounts still apply.

## Email (SMTP)

The server sends a little account mail: the link that verifies a user's email address, password
reset and passkey recovery links, notices about the safety of the account (after a recovery, a changed
or removed password or address, an added passkey or linked sign-in provider, and when a session
[waits](account-recovery.md#logged-in-but-unable-to-confirm) instead of confirming), and reminders before a trial ends (see
[account-recovery.md](account-recovery.md) and [plans and billing](#plans-and-billing)). It is **off by default**: until the admin sets an SMTP
host and a From address under Admin Settings → **Email (SMTP)**, nothing is sent, addresses stay
unverified, and no recovery link is offered anywhere (the public `/status` answers
`email_enabled: false`).

| Field     | What                                                                                                  |
| --------- | ----------------------------------------------------------------------------------------------------- |
| SMTP host | The provider's SMTP server. Empty turns email off.                                                    |
| Port      | Default 587.                                                                                          |
| Security  | `STARTTLS` (usually 587, the default), `TLS` from the start (usually 465), or `None` (a local relay). |
| User name | The SMTP login; empty when the server needs none.                                                     |
| Password  | Stored like the other server secrets and never returned: the settings only say that one is set.       |
| From      | The sender, `no-reply@example.org` or `Aurboda <no-reply@example.org>`. Empty turns email off.        |

Common providers:

| Provider                         | Host                                | Port / security | Login                                    |
| -------------------------------- | ----------------------------------- | --------------- | ---------------------------------------- |
| Amazon SES                       | `email-smtp.<region>.amazonaws.com` | 587 / STARTTLS  | SES SMTP credentials                     |
| Postmark                         | `smtp.postmarkapp.com`              | 587 / STARTTLS  | server API token as user and password    |
| Mailgun                          | `smtp.mailgun.org`                  | 587 / STARTTLS  | the domain's SMTP user and password      |
| Fastmail, Gmail, other mailboxes | the provider's SMTP host            | 465 / TLS       | the address and an app-specific password |

The From address must be one the provider lets you send as. **Send test mail** sends a fixed test
message to the address typed next to it, or else to the admin's own account email, and shows the
SMTP error (connection refused, authentication failed, …) when it fails, so the settings can be
fixed right there. Over REST that is `POST /admin/email/test` `{ to? }`; like the other server
settings it has no MCP tool. Settings are read at every send, so a change applies at once; a
connection gives up after a few seconds. The backend logs only "Sent <kind> mail" or the SMTP error
class, never a recipient, a link or a token.

A password reset or change, or **Sign out everywhere**, ends the account's other session tokens; passkeys, linked
sign-in providers, API tokens, MCP sign-ins and
Health Bridge devices keep working (see [account-recovery.md](account-recovery.md#existing-sessions)).

## Sign-in

**Admin settings → Sign-in** holds how people get in. Its switches are also
`GET`/`PATCH /admin/sign-in-settings` and the MCP tools `get_sign_in_settings` and
`update_sign_in_settings`, and every change is written to the admin's audit log. Changing them, the
[sign-in providers](sso.md) or any other server setting (`PATCH /admin/settings`), and creating or
cancelling [invitations](#invitations) (`POST /admin/invitations`, `POST /admin/invitations/cancel`),
needs a signed-in session: an API token is answered `403`, and a connected MCP client a tool error.

- **Allow password sign-in**, on by default. Off, there is no password signup, change or reset; an
  account with only a password keeps signing in with it and is asked to add a passkey or link a
  provider, and every other account signs in with its passkey or provider. Passkeys are always
  allowed. The section shows how many accounts have only a password, and turning the switch off is
  refused unless the admin has a passkey or a linked provider. OwnTracks' Basic auth, API tokens and
  MCP sign-ins are not affected. See [sso.md](sso.md#password-sign-in).
- **Allow sign-in through providers found from the email (dynamic registration)**, on by default.
  On, Aurboda finds the provider for an email a user types and registers with it by itself; off, it
  registers nothing new and makes no new account or link through such a provider, while accounts
  already linked keep signing in. See
  [sso.md](sso.md#providers-found-from-the-email-dynamic-registration).
- **Sign-in providers (OpenID Connect)** adds the providers users can log in, link and optionally
  sign up with: Google, Microsoft Entra ID, GitLab, Keycloak, Authentik or any other OpenID Connect
  issuer. A provider found from an email can be shown on the login page, which keeps it for good and
  lets it sign up and link whatever the dynamic-registration switch says. Setup per provider, the
  redirect URI and the rules are in [sso.md](sso.md).

## Invitations

With the signup mode on **Invite Only**, Admin Settings → **Invitations** creates the links people sign
up with. A link lasts 7 days; over REST (`POST /admin/invitations`) `expiry_hours` sets another life, at
most 720 hours (30 days). It is not used up by a signup: anyone who has it can create an account until it
expires.

**Cancel outstanding invitations** (`POST /admin/invitations/cancel`) stops every invitation created
before that moment, for example after a link leaked; a signup with one is answered "This invitation has
been cancelled", also when it was started before the cancellation. Invitations created afterwards work.
The page shows when it was last done (`invitations_cancelled_at` in the settings). A single invitation
cannot be cancelled on its own.

Creating an invitation and cancelling the outstanding ones are both written to the admin's audit log.

## Usage counters

So an admin can see who uses the server and how, the backend counts, per user and per UTC day:

| Kind      | What is counted                                                                                                                                                                    | Channel                                                                |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `read`    | Successful authenticated REST `GET`/`HEAD` requests, and MCP calls of read-only tools                                                                                              | `web`, `android`, `api` (REST) or `mcp`                                |
| `write`   | Successful authenticated REST `POST`/`PUT`/`PATCH`/`DELETE` requests, and MCP calls of tools that change data                                                                      | as for `read`                                                          |
| `retired` | MCP calls by an [old tool name](mcp-server.md#old-tool-names), refused ones too; one that the token's scopes allow also counts as the `read` or `write` of the tool that took over | The old tool name                                                      |
| `ingest`  | Each write of raw records or GPS points, with how many were stored                                                                                                                 | The data source (`garmin`, `oura`, `health_connect`, `owntracks`, ...) |

Each row in the central `user_usage_daily` table holds a count, the number of items and the time of
the last event. For `ingest`, items are raw records written (a re-sync that overwrites records
already stored counts again) or GPS points newly stored (duplicates are skipped). Nothing else is stored: no paths, no request
content, no IP addresses. The REST channel comes from the `X-Aurboda-Client` header the web app and
Android app send, falling back to the `User-Agent`; anything else is `api`. MCP tools count as
writes when their name starts with a mutating verb (`add_`, `update_`, `delete_`, `sync_`, ... — see
`MUTATING_MCP_TOOL_PREFIXES` in `apps/backend/src/services/usage-channel.ts`). MCP calls are counted
when they arrive, so a failing tool call still counts, whereas REST counts only successful requests.
The Android app's screens that embed web pages send the web app's header, so that use counts as
`web`; `android` is the app's native sync.

Counts are aggregated in memory and written about once a minute and at shutdown, so a crash can lose
up to a minute of counts. Rows older than 400 days are deleted by the daily prune job (03:17 server
time, alongside the audit-log prune and the cleanup of expired
[OAuth sign-ins](mcp-server.md#oauth-21-for-claudeai-custom-connectors)).

## Audit log

Each account's audit log (the Audit Log page, `GET /user/audit-log`, the `query_audit_log` MCP tool) also
records every authenticated write request: the method and the route template, such as
`PUT /notes/:id` (never the path, which carries ids and names), and the request body's shape only
(`{ "type": "object", "fields": 3 }`, `{ "type": "array", "items": 12 }`, or a scalar's type), never
its values or keys. A failed request adds its `status` and a coarse `error_type` (`validation`,
`unauthorized`, `forbidden`, `not_found`, `conflict`, `too_large`, `rate_limited`, `client_error`,
`server_error`); an error that reaches the server's error handler adds the error's class name
(`error_name`), while its message goes to the server console only. Routes that answer their own
failures (sync, `/auth/<provider>/...`, the OAuth token endpoint, food items, FIT upload and others) and
every MCP tool send a message written for the user, such as "User has no Oura OAuth token", while the
message of a database, network or programming error is replaced by a generic one and the real error goes
to the server console, for a tool as `MCP tool <name> failed:` (to the user's audit log for the Garmin
login, its MFA step and connecting a Garmin Personal API key). Entries written before this change
are left as they were.

## Users page

The web app's Admin Settings page links to **Users** (`/admin/users`), a table of every user on the
installation — every user with a per-user database, whether or not they have a `user_accounts` row.
Click a column header to sort by it; the default is last UI use, most recent first.

| Column           | Meaning                                                                                                                                                                                                                               |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| User             | The username, marked _admin_ for admins, and the user's email when set.                                                                                                                                                               |
| Signed up        | The signup date, or _before tracking_ for an account that existed before signup dates were recorded.                                                                                                                                  |
| Plan             | The plan and its end (see [Plans and billing](#plans-and-billing)); grace and read-only are highlighted.                                                                                                                              |
| Storage          | Size of the user's database (`pg_database_size`), refreshed at most every five minutes.                                                                                                                                               |
| Data in          | Ingest events per day over the last 7 and 30 days (today included, UTC days), when data last came in, and the sources that sent data in the last 30 days. An event is one write of raw records or GPS points, however many it stored. |
| Last UI use      | When the user last read or wrote through the web app, and on how many of the last 30 days they did.                                                                                                                                   |
| Last MCP/API use | The latest use over MCP or the plain API (anything that is neither the web app nor the Android app), and how many reads those channels made in the last 30 days.                                                                      |

"Last" times look back over the whole usage retention (400 days); _never_ means no use in that time.
Clicking a row opens the user's page (`/admin/users/<username>`): signup date, email and storage, a 90-day
daily chart of ingest events by source, another of reads and writes by channel (`web`, `android`,
`mcp`, `api`), and the user database's ten largest tables (indexes included; tables an extension
owns, such as PostGIS's `spatial_ref_sys`, are left out).

The same data is available to admins over REST, `GET /admin/users` and
`GET /admin/users/:username?days=90` (1–400 days), and over MCP, `list_users` and `get_user_usage`.
It also has `retired_tools_30d`, the [old MCP tool names](mcp-server.md#old-tool-names) the user's assistants called in the last 30 days,
which the page does not show.

## Signing a user out

**Sign out everywhere** on a user's page (`/admin/users/<username>`) ends every session of that user:
each browser and the Android app must sign in again. Their browsers also stop getting push notifications.
Their API tokens, MCP sign-ins and Health Bridge devices keep working. It is written to the user's audit
log, and to the admin's with the username.
REST: `POST /admin/users/:username/sessions/revoke-all` (`404` for an unknown user, `409` for one
without a `user_accounts` row yet); MCP: `revoke_user_sessions`. Both need a signed-in session, not an
API token or a connected MCP client. Used on the admin's own account it ends the calling session too;
**Settings → Sessions** keeps it (see [account-recovery.md](account-recovery.md#sign-out-everywhere)).

## Deleting accounts

A user deletes their own account at the bottom of Settings; an admin deletes any other user from
that user's page (`/admin/users/<username>`). Either way the username has to be typed again to
confirm, and the deletion cannot be undone. REST: `DELETE /account` and
`DELETE /admin/users/:username`, each with `{ "confirm_username": "<username>" }`; MCP:
`delete_my_account` and the admin-only `delete_user`. All need a signed-in session, not an API token or a
connected MCP client. Point the user at
[the data export](data-export.md) first if they want to keep their data.

Deleting an account, in order:

1. Sends a `Delete` of the actor to the user's followers on other servers, so they drop the follow
   and the cached profile. Then leaves the challenges the user joined, so their hosts' standings drop them.
2. Revokes the Oura, Strava, Gravl, Dropbox and Wahoo grants upstream, and those at Byggvir collections, cancels
   the Withings notification subscriptions, deregisters Connect with Garmin, and removes the Oura, Strava, Garmin,
   Withings and Wahoo user mappings.
3. Reserves the username in the central `deleted_usernames` table (with who deleted it and when).
   Signup refuses a reserved name as taken, for good: other ActivityPub servers cache an actor and
   its key by URL, so a new account under the old name would inherit its followers and trust. Until
   this step the user's role and database keep signup from taking the name.
4. Drops the user's database and Postgres role: every metric, activity, location, setting,
   integration token, passkey, feed post, follower and key pair.
5. Removes every central row that names the user (admin entry, OAuth codes and tokens, API tokens, session
   confirmations, passkey user handle, single sign-on links, flows and codes, Oura and Strava mappings, the
   `user_accounts` row and the usage counters) and clears their name from the shared import jobs they started.

Steps 1 and 2 are best effort: a server or provider that cannot be reached is logged and skipped.
Dropping the database must succeed; if it fails the request answers 500 and can be retried (the
reservation stays). Nothing else of the user is kept; the server log gets one line naming the
account and who deleted it.

If a deletion fails part-way, run it again from the admin users page or `delete_user`: it finishes
the job. Once the database is gone the user no longer appears on the admin users page (it lists
databases), so finish it with MCP `delete_user` or `DELETE /admin/users/:username`: for a reserved
name without a database they drop the role if it is still there and remove the remaining central
rows. A failure of step 5 is only logged and the deletion still reports success, so the server log
is where it shows.

A deleted user's login tokens stop working at once, on every instance (each refreshes the list of
deleted names every two minutes). The actor URL and WebFinger answer `410 Gone` with a `Tombstone`.

The last admin cannot be deleted (the request answers 409): make another user admin first.

## Plans and billing

An installation can charge for accounts after a free trial. It is off by default and, while off,
changes nothing for anyone. Payments are recorded by hand: Aurboda takes no payments itself and
links to wherever the admin collects them (a Patreon page, say).

### Settings

Under **Plans and billing** on the Admin Settings page (REST `GET`/`PATCH /admin/settings`):

| Setting           | Default | Meaning                                                                                          |
| ----------------- | ------- | ------------------------------------------------------------------------------------------------ |
| `billing_enabled` | off     | Whether accounts are billed at all.                                                              |
| `trial_days`      | 90      | Length of the free trial a new account starts on (0–3650).                                       |
| `grace_days`      | 14      | Days after a trial or paid period ends before the account turns read-only (0–365).               |
| `price_text`      | empty   | The price as users should read it, e.g. "3 € / month"; shown on the signup page and to the user. |
| `payment_url`     | empty   | Where users pay, an `https` URL.                                                                 |

The signup page says "Free for N days, then &lt;price&gt;." while billing is on (the public
`GET /status` carries `billing_enabled`, `trial_days` and `price_text`).

### Who is billed

- **Enabling billing marks every account that exists then as exempt.** Only accounts created after
  that start on a trial. Disabling billing lifts every restriction at once and does not undo the
  exempt marks, so enabling it again does not bill those accounts either.
- **Admins are never restricted**, whatever their plan says, and `GET /account/plan` reports them as
  `exempt`.
- An account signed up while billing is on starts on the `trial` plan, ending `trial_days` later.
  If its `user_accounts` row could not be written at signup, the backfill at the next server start
  creates the row and, while billing is on, starts the trial then.

Each account's plan is kept on its `user_accounts` row: `plan` (`exempt`, `trial` or `paid`; empty
for an account billing has never applied to, which is treated as exempt), `trial_ends_at`,
`paid_until` and a free-text `plan_note`.

### States

The account runs until the later of `trial_ends_at` and `paid_until`:

| State       | When                                                  | Effect                             |
| ----------- | ----------------------------------------------------- | ---------------------------------- |
| `active`    | Exempt, admin, billing off, or paid and not yet ended | None.                              |
| `trial`     | On the trial, not yet ended                           | None.                              |
| `grace`     | Ended, within `grace_days`                            | A warning banner; nothing blocked. |
| `read_only` | Ended more than `grace_days` ago                      | No new data is stored (see below). |

From 14 days before the end, the web app shows a dismissable notice with the payment link; in grace
and read-only it shows a warning that stays. A trial account is also reminded at 14, 3 and 1 days before its end
(a threshold at or past the trial's own length is skipped) with a `plan_trial_ending` notification (in-app, push and, to a confirmed address, mail), and every
admin gets an `admin_trial_expired` notification when a trial ends without a payment (see
[Notifications → Plan reminders](features/notifications.md#plan-reminders)). Settings has a **Plan** section with the plan, its end
date, the price and the payment link. Users can read their own plan at `GET /account/plan` or with
the MCP tool `get_my_plan`.

### What read-only blocks and allows

A read-only user can still log in, browse everything, [export](data-export.md) their data and delete
their account. No new data is stored until the plan is renewed:

- Authenticated REST writes (`POST`, `PUT`, `PATCH`, `DELETE`) answer `402` with
  `{ "success": false, "error": "This account is read-only until the plan is renewed", "payment_url": … }`
  (the `AccountReadOnlyResponse` schema in the OpenAPI document).
  Allowed anyway: `/export/*`, `DELETE /account`, `PUT /account/email` and its verification, changing the password,
  passkey management (`/webauthn/*`), linked sign-in providers (`/account/oidc/*`), API tokens (`/auth/tokens`), renewing
  the session, signing out everywhere and the wait of a session that cannot confirm (`/auth/confirmation/wait`),
  connecting an MCP client and disconnecting an app or a Health Bridge device, marking notifications read,
  the notification switches (`PUT /notifications/types/:type`), browser push
  (`POST /notifications/push/subscriptions`, `DELETE /notifications/push/subscriptions/:id`,
  `POST /notifications/push/test`: push is how the account hears that its plan needs renewing) and what
  is a `POST` but stores nothing of the account's: correlations, previews and looking up a barcode, a recipe or its
  ingredients.
  `packages/api-spec/src/read-only.ts` has the list.
- MCP tools that change data (the same verbs the usage counters treat as writes) return a tool error
  with the same message and the payment link, without running; `export_data_dump`,
  `delete_my_account`, `set_my_email`, `send_email_verification`, `mark_notifications_read`,
  `set_notification_preference`, `delete_push_subscription`,
  `send_test_push`, `disconnect_app` and `revoke_health_bridge_device` still work
  (`run_notification_action` does not).
- OwnTracks posts answer `402` with the same body.
- Oura, Strava, Withings and Wahoo webhooks are acknowledged but not processed, and the background and on-demand
  pulls (Oura, Garmin, Gravl, Dropbox, Withings, Wahoo, RescueTime, Last.fm, calendars) skip the user. Strava jobs queued
  before the account turned read-only are checked again when they run and complete without fetching.
- For other accounts, reading locations (`GET /locations`, `query_locations`) also stores the visits to places that make
  activities (`location_visit`). For a read-only account it stores nothing.
- Inbound ActivityPub posts and replies (`Create`/`Update` of a Note, boosts of other people's
  posts) are acknowledged but not stored. Follows, unfollows, accepts, deletes, profile updates,
  likes or boosts of the user's own posts and quote requests (`QuoteRequest`) for them are still
  processed.
- The Android app's sync stops its run at the first `402` without retrying, keeps the queued data
  for when the plan is renewed, and shows the server's message in its sync status. A `402` never
  logs the app out (a `401` does).

Data is never deleted automatically. A status is cached for up to 30 seconds per server process; an
admin's change takes effect at once on the process that handled it.

### Recording a payment

Open the user's page (`/admin/users/<username>`) and use the **Plan** form: set _Paid until_ when the
user has paid (a future date on a trial account switches it to `paid`), change the plan or trial
end, or leave a note. The Users table has a **Plan** column (exempt, trial until …, paid until …,
grace, read-only) to sort by end date. REST: `PATCH /admin/users/:username/plan` with any of `plan`,
`paid_until`, `trial_ends_at` and `plan_note` (`null` clears a date or the note); MCP: the admin-only
`set_user_plan`.

## Garmin Connect Developer Program

Users can connect Garmin by signing in at Garmin ("Connect with Garmin", see
[Garmin](./garmin.md#connect-with-garmin)) when the server has an app in the
[Garmin Connect Developer Program](https://developerportal.garmin.com). Register the redirect URL
shown under **Garmin Connect Developer Program** on the Admin Settings page
(`<API_BASE_URL>/auth/garmincb`, also `garmin_redirect_uri` in `GET /admin/settings`) with the app,
and enter its client ID and secret there (`garmin_client_id` / `garmin_client_secret` in `PATCH
/admin/settings`, `null` clears; `GET` answers only `garmin_client_id_set` and
`garmin_client_secret_set`). Without both, the Garmin page does not offer Connect with Garmin; the Garmin
Connect login and Personal API keys work either way.

Garmin then pushes each user's data to the server, so the app also needs the **push URL**: copy it from
the same block (**Copy**; `garmin_push_url` in `GET /admin/settings`,
`<API_BASE_URL>/webhooks/garmin/<token>`) into every endpoint at
[apis.garmin.com/tools/endpoints](https://apis.garmin.com/tools/endpoints) and choose "push". The token is
derived from `SESSION_SECRET`, so the URL changes with it and must be pasted again. It is a secret: only
this admin response carries it, and the bundled nginx does not log the path. The endpoint answers `404`
until a client ID is set, and accepts bodies up to 50 MB. A push carrying a `garmin-client-id` header
that differs from the configured client ID is refused, but one without the header is accepted: the URL's
token is the gate. What arrives is described under
[Data pushed by Garmin](./garmin.md#data-pushed-by-garmin).

## Garmin Personal API keys

Users can connect Garmin with a key from Garmin's official Personal API next to, or instead of, the
Garmin Connect login (see [Garmin](./garmin.md#the-two-pull-connections)). **Garmin Personal API keys**
under **Integrations** on the Admin Settings page (`garmin_personal_key_enabled`, REST `GET`/`PATCH
/admin/settings`) turns that on or off; it is on until an admin turns it off. Garmin's terms restrict
a Personal API key to tools its owner operates for their own use, so a server run for other people
may want it off. When off, connecting a key answers `403` and the Garmin page hides the key form;
keys already connected keep syncing until their users disconnect them.

## Support contacts

How users reach the person who runs the server outside GitHub, set under **Support contacts** on
the Admin Settings page (REST `GET`/`PATCH /admin/settings`). Both are empty by default; an empty
value hides it.

| Setting             | Accepted input                                                                       | Stored as                                  |
| ------------------- | ------------------------------------------------------------------------------------ | ------------------------------------------ |
| `contact_fediverse` | `@name@host` or `name@host`                                                          | `name@host`                                |
| `contact_reddit`    | `name`, `u/name`, `/u/name` or a `reddit.com/user/name` URL (`www.`, `old.` or none) | `name` (3–20 of letters, digits, `_`, `-`) |

Anything else is refused with `400`. When either is set, the Help page gets a **Contact the
server's admin** section, and the Contact sections of the Privacy Policy and Terms of Service name
them next to the Aurboda project on GitHub (without them, those say to contact the administrator of
the server). A fediverse handle on this server links to the local public profile at `/u/<name>`,
one elsewhere to `https://<host>/@<name>`; the Reddit username links to a new private message. The
public `GET /status` carries both as `contact_fediverse` and `contact_reddit` (null when unset).

## Browser push

Notifications can be pushed to browsers ([browser push](features/notifications.md#browser-push))
with no setup: the server generates its VAPID key pair on first use and keeps it in the central
database's `server_settings` (`web_push_vapid_keys`), so every instance of a deployment uses the
same pair. Keep it: a new pair makes every browser's subscription stop working until the user
enables push again. Browsers offer push only on a secure origin, so it is on only when `WEB_HOST`
is HTTPS (`localhost` also works, for development); otherwise Settings shows nothing about it.
The server sends pushes to the browser vendors' push services (`fcm.googleapis.com`,
`updates.push.services.mozilla.com`, `web.push.apple.com` and the like), so it needs outbound
HTTPS to them.

## Live updates

The bell and the home timeline update live over one Server-Sent Events stream per tab,
`GET /api/events/stream`, which stays open. A reverse proxy in front of the container must not
buffer it: the response sets `X-Accel-Buffering: no`, which nginx honours, and other proxies need
response buffering (and compression of `text/event-stream`) off for that path. A buffered stream
is not broken, only late: the web app polls while it cannot hold the stream, so the bell then
updates within a minute and the timeline within 30 seconds.

## Federation

**Tag actor host** (`tag_actor_host`, Admin Settings → **Federation**, `PATCH /admin/settings`):
the host whose actors users follow to follow a hashtag. Following `#running` follows
`running@<host>`; the default, used when it is unset or empty, is `tags.pub`, the public tag relay
run by the Social Web Foundation. The value is a bare hostname (trimmed and lowercased; a scheme,
path, port, `@` or whitespace is refused with `400`). Changing it affects new tag follows only:
existing ones keep following the actor they followed. See
[Following a hashtag](features/feed.md#hashtags).

**Outgoing requests.** What Aurboda fetches from an address that a user or another server supplied
(challenges on other servers, replies and older posts of followed accounts, calendars, the
ActivityWatch category import, the pages posts link to, read for their
[link previews](features/feed.md#link-previews)) or from Open Food Facts and Open-Meteo goes only to **public**
addresses. The address is checked before the request and again when the connection is made, so a
host name that changes to an internal address in between is refused. These requests therefore
connect directly, never through an egress proxy set in `HTTP_PROXY` / `HTTPS_PROXY`: a server that
reaches the internet only through such a proxy cannot make them. For calendars and ActivityWatch,
`CALENDAR_ALLOW_PRIVATE_ADDRESSES` and `ACTIVITYWATCH_ALLOW_PRIVATE_ADDRESSES`
([docker.md](docker.md)) drop both the check and the direct connection.

**Fediverse deliveries and lookups** go to public addresses only too, each redirect included, and
connect directly. `FEDERATION_ALLOW_PRIVATE_ADDRESSES=true` ([docker.md](docker.md)) allows private
ones, for both: anyone who can make this server look up or deliver to an address can then reach your
internal network through it. Adding a relay still requires a public address. Two log warnings name
the switch:

- `Follows and posts between accounts on this server are delivered over its own address …`, once at
  startup: the host in `WEB_HOST` leads to a private address from where the server runs. That is so
  for `localhost` and LAN installations, and with split-horizon DNS (or a hosts entry), where the
  public name resolves to an internal address inside your network. Accounts on the server then cannot
  follow each other until you set the switch, or make the name resolve to its public address there.
- `Delivery to <host> refused …`, at most once an hour per host: a follower's inbox, or a redirect
  from it, is at a private address. Nothing is sent, and the host is not listed under _Servers that
  could not be reached_, so it is neither paused nor loses its followers for it.

**Relays** (Admin Settings → **Federation** → Relays; REST `GET/POST /admin/relays`,
`DELETE /admin/relays/:id`; MCP `list_relays`, `add_relay`, `remove_relay`, all admin-only). A
relay is a fediverse service that redistributes the public posts it receives, so servers whose
users never followed anyone here still see them. The server subscribes through its **instance
actor**, an `Application` at `<origin>/actor` (WebFinger `acct:<host>@<host>`), with its own key
pair in the central `instance_actor` table. Two styles:

- **Mastodon** (tags.pub, FediBuzz, pub-relay, Activity-Relay): enter the relay's **inbox URL**.
  The instance actor sends it a `Follow` of the Public collection.
- **LitePub** (Pleroma/Akkoma relays): enter the relay's **actor URL**. It is resolved for its
  inbox and followed directly; the relay follows the instance actor back, which is accepted only
  for an added relay's actor.

A relay starts **Pending** and becomes **Accepted** (or **Rejected**) when it answers. A Follow that
could not be delivered keeps the relay pending with the error shown on its badge. Every startup
sends the Follow again, once, to each relay that is pending with an error, whether it was added by
default or by hand (bounded by a 30 s timeout per relay): a delivery clears the error, a failure
stores the new one. Removing it and adding it again retries at once. Removing a relay sends it an `Undo` of the Follow. Only https URLs that
resolve to public addresses are taken (`400`); an already added relay is `409`; a LitePub actor
that cannot be resolved is `422`.

Once a relay is accepted, every **public** post of every user on this server (its `Create`,
`Update` and `Delete`) is also delivered to the relay's inbox, signed by the post's author.
Unlisted and followers-only posts, replies, likes and boosts are never pushed. Whatever a relay
sends back (LitePub relays forward other servers' posts as `Announce`s) is dropped: nothing reaches
anyone's timeline through a relay. The tags.pub relay is
`https://tags.pub/user/_____relay_____/inbox` (Mastodon style); it is one-way, taking posts and
sending none, and lets [hashtag](features/feed.md#hashtags) followers anywhere see posts from here.
Every server subscribes to it **by default**, once: on the first startup on a public https origin
(`WEB_HOST` not http, `localhost`, `*.localhost` or a loopback address), upgrades included, the
server adds it as if an admin had, and records that in the internal `default_relays_seeded` server
setting. A server that already has it counts as done; a failed add is tried again on the next
startup, and a Follow that was added but not delivered is retried as above. To opt out, remove it under Relays: a removed relay stays removed.
When a post stops being public, or is deleted, the relays get a `Delete` of it; deleting an
account sends its actor `Delete` to the relays as well as to its followers. A one-way relay like
tags.pub is cheap; a full (two-way) relay forwards its whole firehose to `/inbox`, where each
activity is signature-verified and dropped.

**Re-send post Updates** (REST `POST /admin/federation/resend-post-updates`; MCP
`resend_post_updates`, both admin-only) re-sends the `Update` of every public and unlisted post of
every user on this server to the same audience an edit reaches, so remote servers refresh their
copy. Run it once after upgrading to a release with quote posts: Mastodon cached "nobody may quote"
for posts federated before their Notes declared a quote policy, and the `Update` carries the policy.
Like an edit, the `Update` reaches only the servers of the author's followers (and the relays, for
a public post): a server that cached a post without anyone there following its author, say through a
boost or a search, keeps the old policy.
Only `Update`s are sent, so running it again is harmless. It answers `202` with the number of posts
(`posts`) at once and hands them to delivery one after another in the background; with the delivery
queue each is queued and a failed inbox retried, without it each is delivered in turn and a post whose
delivery takes over a minute counts as failed. The server log has a line when the run starts (posts)
and when it ends (posts, failed). A second request while one is still running is `409`.

**Servers that could not be reached** (Admin Settings → **Federation**; REST
`GET /admin/federation/delivery-failures`; MCP `list_federation_delivery_failures`, both
admin-only). Outgoing activities are queued and retried with backoff (see
[Delivery queue](features/feed.md#delivery-queue)); every failed attempt is recorded per inbox host
in the central `federation_delivery_failures` table: the latest inbox, HTTP status (none when no
answer came, e.g. a refused connection) and a short status line (status code and reason or the
network error, never a response body), the number of failed attempts since the host last accepted a
delivery, and when the run of failures started. The list shows hosts whose latest attempts failed,
most recent first; a host leaves it once it accepts a delivery again. A `404` or `410` is given up on
at once. A host whose failures span a week (`last_failed_at` at least 7 days after `first_failed_at`)
is paused: it gets one attempt a day, and the other deliveries to it are dropped. Once they span 30
days, the nightly `federation-dead-server-sweep` (03:29) removes its followers from every account,
with an audit entry in each (category `data`) naming the host, the count and the actor URIs. The host
stays in the list until it accepts a delivery; `last_probe_at` and `followers_removed_at` in the table
show the day's attempt and the removal. See [Delivery queue](features/feed.md#delivery-queue). A
server without a job queue delivers synchronously and records nothing here.

**Public tag pages** (`public_tag_pages`, `public_tag_retention_days`, Admin Settings → **Public
tag pages**, `PATCH /admin/settings`): up to 20 hashtags, each with a public page at
`/tags/<tag>` listing the public posts carrying it from every server the tag actor host sees, plus
this server's own. Saving the list makes the instance actor follow `<tag>@<tag actor host>` (e.g.
`aurboda@tags.pub`) for every added tag, as it follows a relay, and unfollow (`Undo{Follow}`) every
removed one; the follow is pending until the tag actor accepts, and only an accepted tag actor's
`Announce`s are kept. A tag whose actor cannot be resolved still stays in the setting, with no
follow, and is tried again on the next save that lists it; a pending follow is re-sent on every
save, and changing the tag actor host moves every follow to the new host. The section shows a
badge per tag (`public_tag_follows`): **accepted**, **pending**, or **unresolved**. Posts can be
hidden and authors or domains blocked, see [Tag page moderation](#tag-page-moderation). Posts are kept for
`public_tag_retention_days` (1–365, default 30) by publication time; a nightly job (`23 3 * * *`)
re-applies the follows, then drops older ones (but the official feed's remote posts) and the ones
that carry no followed tag any more. The instance actor also follows the
[official feed](features/feed.md#official-feed)'s tags while it lists authors on other servers;
those tags get no page. This server's own public
posts are added as they are published from then on: posts published before a tag was configured
are not backfilled. `GET /status` lists the tags (`public_tag_pages`) so the front page, `/blog`
and the logged-out web can link the pages. See
[Public tag pages](features/feed.md#public-tag-pages).

### Tag page moderation

Anyone on the fediverse can put a post on a public tag page, so an admin can take posts off it,
and off the [official feed](features/feed.md#official-feed)'s posts from other servers, which
come from the same store:

- **Hide a post**: on `/tags/<tag>` (or `/blog`) a logged-in admin sees **Hide post**,
  **Block &lt;author&gt;** and **Block &lt;host&gt;** under each post from the tag pages, each asking
  for confirmation and then removing the affected posts from the page. Hiding removes the post and
  remembers its Note id (central `public_tag_hidden`), so a later `Announce` or edit of it is not
  stored again. REST `DELETE /admin/public-tag-posts/:id` (the post's `id` as the listing gives
  it), MCP `set_public_tag_post_hidden` with `hidden: true`.
- **Block an author or a domain**: REST `POST /admin/public-tag-blocks` `{ kind, value }`, MCP
  `add_public_tag_block` (central `public_tag_blocks`). `kind: "actor"` takes the author's
  `http(s)` actor URI and matches it exactly; `kind: "domain"` takes a host and matches it and
  every subdomain (`example.org` also blocks `social.example.org`), compared lowercased and
  without port. A domain is normalised first: trimmed, lowercased, a scheme, path, port, leading
  `@`/`*.` (or a whole `@user@host` handle) reduced to the host. Every stored post the block
  matches is removed at once and the answer says how many (`removed_posts`); new posts by a
  blocked author are not stored. A domain block of this server's own host, or of a parent domain
  of it, is refused (`400`), as is an actor block that is not an `http(s)` URL; the same block
  twice is `409`.
- **Both are checked on ingest**, for posts arriving through the tag actors and for this server's
  own posts alike. A hidden or blocked local post is only kept off the tag pages: the author's own
  feed, profile and federation are untouched.
- **Undo**: `GET /admin/public-tag-hidden` (newest first, at most 200) and
  `DELETE /admin/public-tag-hidden/:id` (MCP `list_hidden_public_tag_posts`,
  `set_public_tag_post_hidden` with `hidden: false` and the `id` of the hide); `GET /admin/public-tag-blocks` and
  `DELETE /admin/public-tag-blocks/:id` (MCP `list_public_tag_blocks`, `remove_public_tag_block`).
  Unhiding and unblocking only stop the rule; nothing is fetched back, and a post returns when it
  is announced or edited again.

Admin Settings → **Tag page moderation** lists the blocks (kind, value, when added, **Remove**)
with a form to add one, and the hidden posts (link to the post, author, when hidden, **Unhide**).
Every route and tool is admin-only.
