# Email verification and account recovery

When the server's admin has set up email (Admin Settings → **Email (SMTP)**, see
[admin.md](admin.md#email-smtp)), the account's private email address is used for two things:
confirming that the address is really yours, and recovering the account when you forget the password
or lose your passkeys. While the server sends no email, none of this is offered: the address is
only stored, and the login page shows no recovery link.

## Verifying the address

Set the address at signup or in **Settings → Profile**. A new or changed address is **not
verified**, and a link (valid 24 hours) is mailed to it; opening the link (`/verify-email?token=…`)
confirms it. Settings shows **Verified**, or **Not verified** with **Send the link again** (at most
three verification mails an hour). A link confirms the address only while the account still has
the address it was sent to, and a newer link replaces the older one. Clearing or changing the address
clears the verification; saving the same address again keeps it.

**One account per address.** Several accounts may have the same address, but only one can have it
verified, compared without case. The link of the others answers that another account on the server
has already confirmed it. A unique index (`user_accounts_verified_email`) holds this, so the check
cannot be passed by two links opened at once. On a server from before the index, the first start
that creates it lets the oldest account keep a shared address; the others keep it unverified and get
a notification to set another one (see [notifications](features/notifications.md)). They sign in as
before, but have no recovery by email until then.

Only a verified address is ever used for account mail, except the change notice below: an unverified
one never gets a recovery link.

Replacing or clearing a **verified** address sends a notice to that previous address (it does not
name the new one), adds an entry to the account's audit log, and holds recovery by email for **three
days**, so the owner has time to react. The new address can be verified during the hold, but no
recovery link is sent, and one issued before the change is refused. Settings shows from when the
address can be used. Replacing an address that was never verified starts no hold and does not end a
running one. `user_accounts.email_recovery_from` holds the time.

Over the API: `GET /account/email` answers `{ email, verified, email_enabled, recovery_available_at }`
(the last is when the hold ends, or null without one), `PUT /account/email`
sets the address and sends the link, `POST /account/email/verification` sends it again (`200` with
`status` `sent` or `already_verified`; `400` without an address, `409` when the server sends no
email, `429` past three an hour). The MCP twins are `get_my_email`, `set_my_email` and
`send_email_verification`; `set_my_email` needs a session token, so an API token or a connected MCP
client gets a tool error (see [mcp-server.md](mcp-server.md)). `POST /account/email/verify` `{ token }`, the link's target, is public
and REST only, like `/login`; it answers `400` for a link that no longer works and `409` when another
account has the address.

## Resetting a password or recovering a passkey-only account

1. On the login page, choose **Forgot your password or lost your passkey?** (the Android app's login
   screen has the same link; it opens the web page) and enter your **username** or your **email
   address**.
2. The answer is always the same, "If an account with a verified email matches, a link is on its
   way.", so it tells nobody which accounts exist. A username gets a link at that account's verified
   address; an email address gets one for the account that verified it. Each account gets at most
   three recovery links an hour.
3. The mail names the account and links to `/recover?token=…`. The link works **once**, within **30
   minutes**, and only while the address it went to is still the account's verified email. Asking
   again replaces the earlier link. A new password that fails to save leaves the link unused, so it
   can be tried again. Using the link, reading the account and marking its password a way in run in
   one transaction on one central database connection, so concurrent resets cannot exhaust the
   central pool.
4. On that page, either
   - **Set a new password** (typed twice), which also clears the account's failed sign-in count and
     makes the password a way in again for an account created through a
     [sign-in provider](sso.md). A weak password gets a warning but is accepted, and a passkey is
     suggested; or
   - **Sign in and add a new passkey**, which changes nothing about the password and takes you to
     **Settings → Passkeys** to register a new one (and delete the lost ones).

   Either way you are signed in. A read-only account (an expired plan) can recover too.

5. A short notice goes to the address afterwards: "Your Aurboda password was reset", which also says
   that every other device and browser was signed out and that passkeys, linked sign-in providers,
   API tokens and MCP connections were kept, or "Your Aurboda account was signed in to with a
   recovery link". It carries no link. The account's audit log records "Password reset by email;
   other sessions signed out" or "Recovery sign-in", and is trimmed to its retention as on any
   sign-in.

Over the API, both steps are public and REST only, like `/login`, and limited per client IP like it
(see [admin.md](admin.md#rate-limits)): `POST /account/recovery/request` `{ identifier }` and
`POST /account/recovery/complete` `{ token, new_password? }`, which answers like `/login`
(`{ token, is_admin }`) plus the `username`.

### With password sign-in off

When the admin has turned [password sign-in](sso.md#password-sign-in) off, the recovery page offers
only **Sign in and add a passkey or link a sign-in provider**, which signs in and opens **Settings**
with the notice to add one. A `new_password` sent anyway answers `409` and leaves the link unused,
so it can still be used to sign in.

## Changing the password in Settings

**Settings → Password** changes the password of the signed-in account: the current password, the new
one, and the new one again. A weak new password gets a warning but is accepted, and an account
without a passkey is pointed to **Settings → Passkeys**. A wrong current password counts as a failed sign-in, against the same
limits as the login page. An account with no password sign-in (created through a
[sign-in provider](sso.md), or with passkeys only) is refused there; it sets its first password with a
recovery link instead, so a stolen session cannot add a password to it. Like a reset, a change ends
the account's other sessions (below), records "Password changed in Settings; other sessions signed
out" in the audit log and mails "Your Aurboda password was changed" to a verified address.

Over the API it is `POST /account/password` `{ current_password, new_password }`, which answers
`{ success, token }`: `401` for a wrong current password, or when the session was ended while the
request ran (the error says whether the password was changed by then), `409` for an account without a
password sign-in or when the admin has turned [password sign-in](sso.md#password-sign-in) off (the section
then only says so), `429` after too many failed sign-ins, `503` when
[another change](#one-change-at-a-time) is still being saved. It needs a signed-in session: an API token
is refused with `403`, and there is no MCP tool. A read-only account can change its password.

## Removing your password

**Settings → Password → Remove my password** shows once the account has another way in: a passkey
or a link to an enabled [sign-in provider](sso.md). It takes the current password (a wrong one counts
as a failed sign-in, as above) and asks first. The password is replaced by a random one nobody
knows and stops being a way in; from then on the account signs in with its passkeys and providers,
and a recovery link can set a password again. Like a change, it ends the account's other sessions
(the page, and the app when it is the app's own Settings page, get a new token), records "Password
removed; other sessions signed out" in the audit log and mails "Your Aurboda password was removed"
to a verified address.

Over the API it is `DELETE /account/password` `{ current_password }`, which answers
`{ success, token }`: `401` for a wrong current password or a session ended meanwhile, as above, `409` for an account without a password
sign-in and for one whose password is its only way in, `429` after too many failed sign-ins, `503` when
[another change](#one-change-at-a-time) is still being saved. Like a change it needs a signed-in session
and has no MCP tool.

## One change at a time

Changes to how an account signs in run one after the other for each account: setting, changing or removing
the password, deleting a passkey, and unlinking a provider. So the check that another way in is left always
sees the result of the change before it.

A change waits up to 10 seconds for its turn, then it answers `503` and changes nothing: try again. One whose
session was ended while it waited answers `401` and changes nothing either. A reset by email goes before the
changes that wait in Settings; when it has to give up, its link stays unused. Signing in, adding a passkey or a
provider, **Sign out everywhere** and what an admin does (signing a user out, turning a provider off) never wait.

The order is kept in the backend process, so it is not shared between the two versions that run during a
deploy. A change that hangs keeps the others out for a minute at most; after that they can go ahead.

## How long a session lasts

A browser signed in to the web app stays signed in for **30 days from its last renewal**, and the web
app renews its session once a day while it is used, so only a browser left alone for 30 days has to
sign in again. The **Android app** works the same way: it renews its session once a day, when it is
opened and in the background while the phone is on and has a network, so only a phone that has been
off or offline for 30 days signs in again. An **API token** expires only if you gave it an expiry.

How: a session token is either _fixed_ or _renewable_, a mark authenticated by its encryption like
its issue time. Every sign-in answers a fixed token, which has no maximum age, so a client that
cannot store a new one (an older Android app, a script holding a session token) keeps working.
`POST /auth/session/renew` swaps a valid session token for a renewable one, which is refused 30 days
after it was issued; the web app and the Android app call it right after a sign-in and then daily
(see [android-app.md](android-app.md#the-apps-session)). Swapping does not end the old token.

For 30 minutes after a sign-in the server also remembers that the session came from one, as the hash of its token;
`GET /auth/confirmation` tells until when (see
[data-storage.md](data-storage.md#session_confirmations-central-database---confirmed-sessions)).

## Logged in, but unable to confirm

Some steps matter for the safety of an account, and the "Confirm it's you" prompt asks for a password, a passkey or a
sign-in provider once more. The server does not ask for that yet. For someone who is still logged in and has lost the
passkey or forgotten the password, the prompt offers two more ways under **Can't do any of these?**:

- **Email me a link** sends the recovery link described [above](#resetting-a-password-or-recovering-a-passkey-only-account)
  to the account's verified address. Using it is a sign-in, so the browser it opens in counts as confirmed for 30 minutes.
  The prompt shows this only for an account that a recovery link can reach.
- **Start the wait** lets this one browser or app go on without confirming, three days later and then for three days. Stay
  logged in there meanwhile.

The account is told of every wait: with a [notification](features/notifications.md) in the app and as push, and by email at a
verified address. The notification cannot be switched off, and for the three days it stays unread and on top of the list.
It is stored before the wait, so there is no wait without it. The audit log records "Asked to go on without confirming". A verified email address is the surest way to
hear of it, also when you are logged in nowhere else.

**Signing in to the account ends every wait**, with a password, a passkey, a provider or a recovery link, and so does
changing the password, or removing it unless the admin has password sign-in off. **Sign out everywhere** on another device
ends it with the session that waits; the device that asks keeps a wait of its own. Renewing the session keeps the wait too.

Both ways work for a read-only account (an expired plan), which can still be exported and deleted.

Over the API it is `POST /auth/confirmation/wait`, for the session that asks. It answers like `GET /auth/confirmation`, whose
`wait_until` says when the wait ends. Asking again while one runs, or with a session that is confirmed, changes nothing and
tells nobody. An account can start three an hour, then it answers `429`. It needs a signed-in session: an API token is
refused with `403`, and there is no MCP tool.

## Sign out everywhere

**Settings → Sessions → Sign out everywhere** ends every other session of the account without
changing how it signs in, so it also works for an account that has only a passkey or a sign-in
provider. It ends what a password change ends (below), keeps the browser that asked signed in, and
records "Signed out everywhere; other sessions ended" in the audit log. On the Android app's own
Settings page it keeps the app signed in: the page hands the new token to the app
(see [android-app.md](android-app.md#the-embed-contract-web--native)). An app whose WebView cannot take
one does not show the button there: use a browser. The handed-over token is a renewable one, so an app
from before it renewed its session (v1.0.5202 and older) has to be updated within 30 days or signs in
again.

Over the API it is `POST /auth/sessions/revoke-all`, which answers `{ success, token }` with a
renewable token, or `409` for an account without an account record yet. It needs a signed-in session
and has no MCP tool. An admin can do the same for a user
(see [admin.md](admin.md#signing-a-user-out)).

## Existing sessions

Setting a new password, by a reset link or in Settings, removing it, or **Sign out everywhere** ends every **other session token** of the
account: other browsers, the Android app, and tokens from the deprecated `GET /api/auth/token`. The
page that set it stays signed in: the answer carries a new session token. When another tab of the browser
has signed out or in to another account since, the page follows the browser instead: it goes to the login
page, or loads again as that account. **Passkeys**, linked
**sign-in providers**, **API tokens**, **MCP sign-ins** and **Health Bridge devices** keep working; remove any
you do not recognise under **Settings**, where the MCP sign-ins are under **Settings → Connected apps**. Then choose
**Sign out everywhere**: removing a passkey or a provider does not end a session made with it. A recovery sign-in without a new password (to add a passkey) ends nothing.
The browsers that are signed out also stop getting push notifications ([how](features/notifications.md#browser-push)).

A browser whose session was ended goes to the login page with "You were signed out", which says to try the
new password first if you were just setting one. All its tabs go there as soon as one of them notices, and signing in
once brings each back to its own page. A page that visitors can see, such as someone else's shared
dashboard, stays open instead, signed out. The page of an emailed link stays as it is until you go on from it. The
Android app goes to its login screen (see [android-app.md](android-app.md#refused-tokens-and-read-only-accounts)).
Changing the password from the Android app's own Settings page keeps the app signed in: the page
hands the new token to the app (see [android-app.md](android-app.md#the-embed-contract-web--native)).
Recovery itself stays in the browser: the app's login screen opens `/recover-request` there.

**Log out** in the menu ends nothing on the server; it signs this browser out, in all its tabs: it removes the session stored
in the browser and stops its push notifications. The page loads again: the login page, the welcome page from Home, or the same page signed out when it
is a public one, such as someone else's shared dashboard. A page opened from an emailed link, or by a sign-in
provider, stays as it is, signed out, so that its link still works. When the Back button brings up a page of
an account that is not signed in any more, it loads again, for whoever is signed in by then. Unsaved journal and strength drafts stay in the browser, for the account that wrote them.

**The browser's other tabs** follow by themselves, also in the background. They sign out with the tab you log out in, and
load again when someone signs in to another account in one of them. Only the tab you log out in asks about unsaved
changes: in the others, text without a draft is lost and an import that is still sending files stops (choose
the file again to go on). A page opened from an emailed link, or by a sign-in provider, does not load again: it goes on
as whoever is signed in now, or signed out. A tab where nobody is signed in stays as it is when someone signs in elsewhere,
except the login page, which goes on as that account. A new session of the same account changes nothing in them: the daily renewal, "Confirm it's you",
a new password or **Sign out everywhere**. Pages inside the Android app follow the app's session instead.

How: each session token carries the time it was issued, authenticated by its encryption, and
`user_accounts.sessions_valid_from` holds when the account's sessions start being valid; a token
issued at or before it is refused. The process making the change takes the time and starts
refusing older tokens in the same step, before it writes the time, so in that process a token an
old session mints after that step is refused. Tokens from before this release carry no issue time
and keep working until the account's first reset or change, which refuses them. Each backend
process keeps the times in memory, read at startup (a process that cannot read them does not
start): the one that sets the password knows at once, another learns within two minutes. During
a deploy, an older version still running does not check the time until it stops, and a sign-in made
on it right after a reset is refused by the new version, so sign in once more.

A sign-in counts from just before its password, passkey or emailed link was checked, not from when it is answered; one
with a provider counts from when the provider sent the person back. So a sign-in that is under way when the sessions
are ended ends with them.

What it does not cover:

- Until another process learns of the change, an old session can still mint a token there, and
  that token, issued after the change, survives it.
- Clock skew between two instances can refuse a sign-in made in the instant after a change (sign in once more), or let
  one through that was checked in the instant before it.
- If storing the time fails after the new password is set, the answer is an error and the other
  sessions end only in the process that served it. Change the password again.

## What is never sent or kept

Links are single-use random tokens; the server keeps only their SHA-256 hash, and nothing about a
mail's recipient, content or link is logged beyond the kind of mail sent. The mails carry no images
or tracking. Deleting the account deletes its tokens. A new password reaches the database as a SCRAM-SHA-256 verifier
computed by the server, never in the statement text, so a statement log does not show it.
