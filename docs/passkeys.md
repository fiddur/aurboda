# Passkeys (WebAuthn)

Aurboda supports passkey login alongside the existing username + password
flow. Passkeys are public-key credentials managed by the user's
authenticator (browser, password manager, OS keystore, hardware key) and
never leave that device — the server only stores the public key.

## What works

- **Web**: Sign in with passkey directly from the login page; manage
  registered passkeys from `/settings`. As the login page opens, the
  browser also offers its saved passkeys in the **Username or email**
  field's autofill (WebAuthn conditional mediation), never as a pop-up.
  The offer is renewed with a fresh challenge every four minutes (a
  challenge lives five), is set aside while the **Sign in with passkey**
  button's own prompt runs, and comes back when that prompt is cancelled
  or fails. A browser without autofill support just shows the button.
- **Android**: The login screen offers a "Sign in with passkey" button
  that uses the system Credential Manager (Google Password Manager,
  1Password, Samsung Pass, etc.). Signing up with a passkey and
  **Add a passkey** in Settings work in the app too, through the same
  Credential Manager (see
  [Creating passkeys in the Android app](#creating-passkeys-in-the-android-app)). So does **Use a
  passkey** when a page asks to "Confirm it's you".
- **Cross-platform**: A passkey registered from the web on the same
  domain is also offered to the Android app via Digital Asset Links.
- **Where something wants a password**: OwnTracks, for one, signs in with
  HTTP Basic auth. A passkey-only account creates an **API token** under
  Settings → API tokens (or on the OwnTracks page) and uses it as the
  password. An API token is not a login method: the login page does not
  take it, and it cannot add or remove a passkey, a linked provider or
  another token. See [OwnTracks](owntracks.md#authentication).
- **MCP clients**: connecting an MCP client such as Claude.ai signs in
  through the web login (see [MCP server](mcp-server.md#oauth-21-for-claudeai-custom-connectors)),
  so a passkey works there too.

## How users sign up

There are two paths:

### Passkey-only signup (recommended)

From the **Sign Up** page, give your email or **Continue without email**
(see [sso.md](sso.md#identifier-first-sign-in)), then enter a username (and, optionally, a display
name and an email address) and click **Sign up with passkey**. The authenticator (Touch ID, Windows Hello, 1Password, etc.)
prompts you to create a credential, and on success you're logged in.
No password is involved at any point.

Behind the scenes, the backend creates the Postgres role with a random
internal password the user never sees, and marks the password as not a way
in (`password_login = false`). Login is always passkey-only for these users,
so deleting the account's last passkey is refused while it has no link to a
provider that is turned on (see
[the last login method](sso.md#the-last-login-method)) and no password set
through the emailed [password reset](account-recovery.md).
Accounts that signed up with a passkey before this was recorded still count
the unknown password as a way in: that cannot be told apart from a real
password after the fact, so they are not backfilled.

### Password signup (fallback)

If a user prefers a password, the **Use a password instead** link on
the signup page reveals the existing password+confirm fields. Any
password is accepted: a weak one (short, much used, or the username) only
gets a warning, and a passkey is suggested beside it. They can
later add a passkey from **Settings → Passkeys**, and then remove the
password (see [Removing your password](account-recovery.md#removing-your-password)).
A server whose admin has turned [password sign-in](sso.md#password-sign-in)
off has no password signup; passkeys are always allowed.

Both paths take the same two optional fields under the username: a
**display name**, shown in the feed and to followers on other servers, and
an **email** address, private to the user and the server's admins (see
[admin.md](admin.md#user-accounts)). Both can be changed later in
**Settings → Profile**. A malformed email is refused before the account is
created; failing to store either field afterwards is logged and never
fails the signup.

## Adding more passkeys to an existing account

Sign in, go to **Settings → Passkeys**, optionally type a nickname (e.g.
"Work laptop"), and click **Add a passkey**. The passkey is stored
against the server's domain (its **Relying Party ID**).

A user can register multiple passkeys (e.g. one in 1Password and one
device-bound on Android), and we recommend doing so for resilience —
see Recovery below.

Each time a passkey is added this way, a mail about it goes to the account's
verified email address, and the audit log records "Passkey added" with its
nickname. Deleting one is recorded there too, without a mail. A passkey keeps
working after the password is changed or reset, so delete one you do not
recognise, and then choose **Sign out everywhere**: deleting it does not end a
session made with it.

### Creating passkeys in the Android app

The app's signup and Settings are the web pages, embedded, and an embedded
page has no WebAuthn of its own. So **Sign up with passkey** and **Add a
passkey** there ask the app: the page fetches the creation options from the
server, the app creates the passkey with Credential Manager, and the page
sends the answer to the server, as in a browser (the bridge is described in
[the embed contract](android-app.md#the-embed-contract-web--native)). The app
creates a passkey only for its own server, by the rule below, and the
passkey's origin is the app's (`android:apk-key-hash:…`), so as for signing
in the app's key must be in the server's `assetlinks.json` (see
[Linking the Android app to your domain](#linking-the-android-app-to-your-domain)):
without it the password manager refuses, and the app's error links here.

It needs a passkey provider the app can use: Android 14 or newer with a
password manager that supports passkeys (Google Password Manager, Bitwarden,
1Password, …). The app ships no Play Services bridge (it would keep it out of
F-Droid), so a phone without such a provider gets "This device has no
passkey provider the app can use". An app too old for this keeps passkeys
out of its signup page and disables **Add a passkey**; a passkey added from a
browser works in it all the same.

## How users sign in

- **Web**: Click **Sign in with passkey**. The browser/password manager
  presents matching passkeys for the current domain. No username typed.
- **Android**: Open the app, leave the default Server URL (or set your
  self-hosted domain), tap **Sign in with passkey**. The system shows
  passkeys that match the same RP ID via Digital Asset Links.

## Self-hosting

A self-hosted instance is its own Relying Party — passkeys are bound to
its domain. Configuration is via env vars (see `docs/docker.md` for the
full table).

### Minimal setup

If you serve Aurboda from `https://aurboda.example.com`:

```env
WEBAUTHN_RP_ID=aurboda.example.com
WEBAUTHN_ORIGINS=https://aurboda.example.com
```

Both default to values derived from `WEB_HOST`, so in many cases you
don't need to set them explicitly. The Relying Party ID _must_ match the
hostname the user's browser sees — if your API and web frontend live on
different subdomains, set `WEBAUTHN_RP_ID` to the web one.

The Android app holds a server to the same rule a browser does: it only answers a passkey request
whose Relying Party ID is the host in the app's **Server URL** or a parent domain of it
(`health.example.org` may ask for `health.example.org` or `example.org`). Anything else is refused
with "This server asked for a passkey of …", because the app is linked to every server it talks to
and a server could otherwise ask for a passkey of another one and relay the answer there. So where
the API and the web live on sibling subdomains, point the app at an address under the RP ID. A
parent domain needs at least two labels (`example.org`, never `org`), and a server addressed by IP
address only matches that address. The app bundles no public-suffix list: Credential Manager's
asset-links check on the RP ID is what stops a multi-label public suffix such as `github.io`. The
same rule holds for a passkey the app creates.

A passkey used from the Android app arrives with the origin
`android:apk-key-hash:<base64url SHA-256 of the signing key>` rather than
the web origin. The backend adds one such origin for every Android key it
lists in `assetlinks.json` (below), so `WEBAUTHN_ORIGINS` only needs the
web origins.

### Linking the Android app to your domain

For passkeys to be shared between the website and the Aurboda Android
app, the server must publish a `/.well-known/assetlinks.json` file that
declares which APK signing keys are trusted. The backend serves this
endpoint automatically — you just need to tell it which fingerprints to
list.

#### Using the official APK from GitHub releases

Nothing to set. While `ANDROID_APP_PACKAGE` is the default `net.aurboda`,
the backend always lists the official release key, whose SHA-256
fingerprint is:

```
80:EA:56:64:44:9D:8D:28:BC:8E:D0:EC:ED:AA:6A:4D:91:BD:B9:82:E2:AA:68:5C:4E:4C:D2:F9:8A:10:49:56
```

Verify with:

```bash
curl https://aurboda.example.com/.well-known/assetlinks.json
```

Without this file an Android passkey provider refuses the app, for
example Bitwarden's "Passkeys not supported for this app".

#### Using your own custom-built APK

If you build the APK yourself, extract your release key's SHA-256
fingerprint:

```bash
keytool -list -v -keystore release.keystore -alias <alias> | grep SHA256
```

Set it in the backend env:

```env
ANDROID_APP_FINGERPRINTS=YOUR:SHA:256:FINGERPRINT
ANDROID_APP_PACKAGE=net.aurboda          # if you renamed the package
```

Multiple fingerprints can be listed comma-separated. They are added after
the official release key, which stays listed unless the package is renamed.
An entry that is not 32 colon-separated hex bytes is skipped, and the
server logs a warning naming it at startup.

#### Sanity check

Android password managers (Bitwarden, and Play Services for security keys
such as a YubiKey) ask Google's Digital Asset Links service whether the
domain vouches for the app, and Google fetches
`https://<rp-id>/.well-known/assetlinks.json` from the public internet. A
server only reachable on a LAN or VPN, a certificate that is not publicly
trusted, or a redirect on that path makes the check fail, and the app then
shows the provider's refusal (Bitwarden: "Passkeys not supported for this
app") with a pointer to this section. Check the official app against your
domain:

```
https://digitalassetlinks.googleapis.com/v1/assetlinks:check?source.web.site=https://aurboda.example.com&relation=delegate_permission/common.handle_all_urls&target.android_app.package_name=net.aurboda&target.android_app.certificate.sha256_fingerprint=80:EA:56:64:44:9D:8D:28:BC:8E:D0:EC:ED:AA:6A:4D:91:BD:B9:82:E2:AA:68:5C:4E:4C:D2:F9:8A:10:49:56
```

It must answer `"linked": true`. To list every statement Google sees:

```
https://digitalassetlinks.googleapis.com/v1/statements:list?source.web.site=https://aurboda.example.com&relation=delegate_permission/common.get_login_creds
```

### Reverse proxy notes

If you front the backend with nginx, Caddy or Traefik, make sure the
proxy passes `/.well-known/*` requests through to the backend. The
default `nginx.conf` shipped in the official Docker image already does
this.

## Recovery

A passkey is bound to the device or password manager that holds it.
Losing access (broken phone, deleted credential) means losing that
passkey.

- **If you linked a sign-in provider** ([single sign-on](sso.md)), it
  signs you in too; register a new passkey from Settings.
- **If you signed up with a password**, password login is the
  fallback. Sign in with the password, register a new passkey,
  optionally delete the old one. A server with
  [password sign-in](sso.md#password-sign-in) off takes the password only
  while it is the account's one way in.
- **If the server sends email and your account has a verified email
  address**, a lost passkey (or a forgotten password) is recovered by an
  emailed link: **Forgot your password or lost your passkey?** on the login
  page, then **Sign in and add a new passkey**. See
  [Account recovery](account-recovery.md).
- **Otherwise**, a passkey-only account that loses every registered
  passkey is unrecoverable without admin intervention. **Register at least
  two passkeys** (e.g. one in your password manager that syncs across
  devices, and one device-bound on Android), and verify an email address
  in **Settings → Profile** if the server sends email.

Self-hosters: there's no built-in admin tool to reset a user's
passkeys. Set up email (Admin Settings → **Email (SMTP)**, see
[admin.md](admin.md#email-smtp)) so users can recover their accounts
themselves.

## Privacy & security notes

- The server only stores public keys, credential IDs and counter values
  — never private keys or biometric data.
- Authentication challenges are kept in memory with a 5-minute TTL.
  This is appropriate for single-instance deploys; if you horizontally
  scale Aurboda you'll need a shared challenge store (not currently
  supported).
- Passkeys are never sent to any third party — they're verified locally
  by your backend.
