# Single sign-on (OpenID Connect)

Users can log in to Aurboda with an account they already have elsewhere: Google, Microsoft, GitLab,
a company Keycloak or Authentik, or any other OpenID Connect provider the admin configures, or one
Aurboda [finds from the email](#providers-found-from-the-email-dynamic-registration) the user types. A
provider is one more way into an account, next to the password and [passkeys](passkeys.md); with
the admin's permission it can also create the account.

What it does:

- **Log in**: the login page shows one button per enabled provider ("Continue with …"; Google's
  follows Google's own button design), and its one **Username or email** field leads to the
  providers linked to that account or found for that email
  ([identifier-first sign-in](#identifier-first-sign-in)). An identity that is linked to an account
  signs in to it.
- **Link**: a signed-in user links a provider under **Settings → Linked sign-in providers**, and
  can unlink it there.
- **Sign up**: when the admin allows it for a provider, someone without an account picks a
  username and gets an account linked to that identity, within the server's signup mode.

An identity is the provider's issuer and subject (`iss`, `sub`), never the email: an email that
matches an existing account does not sign in to it. Such a login answers "No account here is
linked to that sign-in" and the user logs in another way and links the provider in Settings.

The web does all of it, and so does the [Android app](#in-the-android-app): it signs in, signs up
and links through a browser tab and finishes each itself.

## Admin setup

**Admin settings → Sign-in** holds everything about how people get in: the
[password switch](#password-sign-in), the [switch](#the-admin-switch) for providers found from the
email, and **Sign-in providers (OpenID Connect)**, which lists the providers and shows the
**redirect URI**, the one URL to register with every provider (the form for adding or editing one shows it
too):

```
<API_BASE_URL>/auth/oidc/callback      e.g. https://aurboda.example.com/api/auth/oidc/callback
```

**Add Google** prefills Google's issuer and name; **Add other provider** takes any issuer. Each
provider has:

| Field                 | What it is                                                                                                                                              |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Id                    | A short name used in URLs (`google`, `work`); lowercase letters, digits, `-` and `_`. It cannot change later.                                           |
| Display name          | On the buttons.                                                                                                                                         |
| Issuer URL            | The OpenID Connect issuer. Must be `https`. Saving fetches its `/.well-known/openid-configuration` and refuses an issuer that does not answer.          |
| Client id and secret  | From the provider's app registration. The secret is write-only: it is never shown again, and leaving it empty on an edit keeps it.                      |
| Allowed email domains | Empty allows anyone. Otherwise only an ID token with `email_verified: true` and an email in one of the domains may log in, link or sign up.             |
| Allow new accounts    | Whether someone without an account may sign up through this provider. The server's signup mode still applies: closed refuses, invite-only needs a link. |
| Enabled               | A disabled provider is not offered and its links do not sign in.                                                                                        |

Links are keyed on the issuer, so changing a provider's issuer is refused (409, with the number of
linked accounts) while any account is linked to it: those accounts would lose their sign-in through
it. Unlink them, or delete the provider and add a new one.

Deleting a provider deletes every link to it. When a linked user would be left with no way to log
in (no usable password, no passkey, no link to another provider that is turned on), the delete is
refused with the count, and the admin can delete anyway.

The same is available over REST (`/admin/oidc-providers`) and MCP (`list_oidc_providers`,
`add_oidc_provider`, `update_oidc_provider`, `delete_oidc_provider`), admin-only. All but the list need a
signed-in session, not an API token or a connected MCP client.

The list also shows the providers Aurboda [found from an email](#providers-found-from-the-email-dynamic-registration),
marked **Found from an email**; those can only be enabled, disabled,
[shown on the login page](#what-the-admin-can-do-with-one) or deleted.

### Google

1. In the [Google Cloud console](https://console.cloud.google.com/), pick or create a project.
2. **APIs & Services → OAuth consent screen**: set it up (app name, support email, the
   `openid`, `email` and `profile` scopes; publish it when you want anyone with a Google account
   to be able to log in, not just test users).
3. **APIs & Services → Credentials → Create credentials → OAuth client ID**, type **Web
   application**. Under **Authorized redirect URIs** add the redirect URI that **Add Google** shows.
4. Copy the client id and secret into **Add Google** and save.

To limit it to a Google Workspace, list the Workspace's domain under allowed email domains.

### Microsoft Entra ID

Register an app under **Microsoft Entra ID → App registrations**, platform **Web**, with the
redirect URI. Create a client secret under **Certificates & secrets**. The issuer is
`https://login.microsoftonline.com/<tenant id>/v2.0` for one tenant (the `common` endpoint's issuer
varies per tenant and does not validate).

### GitLab

**User settings (or Admin area) → Applications**: add one with the redirect URI and the `openid`,
`email` and `profile` scopes. The issuer is `https://gitlab.com` or your own GitLab's URL.

### Keycloak and Authentik

- **Keycloak**: create an OpenID Connect client with client authentication on and the redirect URI
  as a valid redirect URI. The issuer is `https://<host>/realms/<realm>`.
- **Authentik**: create an OAuth2/OpenID provider and an application for it, with the redirect URI.
  The issuer is `https://<host>/application/o/<application slug>/`, trailing slash included.

### Testing against a local provider

The issuer must be `https`. For a local Keycloak or a test issuer on plain `http`, start the
backend with `OIDC_ALLOW_HTTP_ISSUER=true`. Never set it in production.

## Providers found from the email (dynamic registration)

Besides the providers the admin adds, Aurboda can find the provider for an email the user types and
register with it by itself. It asks the email's domain over
[WebFinger](https://openid.net/specs/openid-connect-discovery-1_0.html#IssuerDiscovery)
(`https://<domain>/.well-known/webfinger?resource=acct:<email>&rel=http://openid.net/specs/connect/1.0/issuer`,
following at most three https redirects); without an answer that names an issuer it tries the domain
itself as the issuer (`https://<domain>`). It then registers as a client with that issuer through
[OpenID Connect Dynamic Client Registration](https://openid.net/specs/openid-connect-registration-1_0.html)
(RFC 7591), asking for the one redirect URI, the authorization code grant and `public` subject
identifiers. From there it is the same flow as for any provider, with the typed email passed on as
`login_hint`.

- **Where it shows.** An email typed into the login page's one field
  ([identifier-first sign-in](#identifier-first-sign-in)) or into the signup page's first step, and
  **Settings → Linked sign-in providers → Find the provider for your email**, which starts linking
  the provider found (in the app too).
- **A configured provider wins.** When the issuer found is one an enabled provider of the admin's
  has (the same issuer URL), that provider is used and nothing is registered; a disabled one with
  that issuer means "not found".
- **Big hosted providers do not allow it.** Google, Microsoft and most hosted services do not offer
  open dynamic registration, so an email there finds nothing unless the admin added the provider.
  It is for Keycloak, Authentik and other self-hosted providers that allow it.

### The admin switch

**Admin settings → Sign-in → Allow sign-in through providers found from the email (dynamic
registration)**, on by default; also `GET`/`PATCH /admin/sign-in-settings` and the MCP tools
`get_sign_in_settings` and `update_sign_in_settings`. A change is written to the admin's audit log.
Off:

- `POST /auth/oidc/discover` answers 403 and nothing new is registered;
- no new account and no new link is made through a provider found this way: an unlinked identity
  ends as `not_linked`, a link start answers 404, and a signup or link code from before is refused
  as expired;
- accounts already linked through such a provider **keep signing in** with it, which is why a
  registration that has expired is still renewed with its issuer while the switch is off;
- a provider the admin has [shown on the login page](#what-the-admin-can-do-with-one) is not
  affected: it signs up, links and signs in as one of the admin's own.

`GET /status` says whether it is on (`oidc_dynamic_registration`).

### What the admin can do with one

A provider found from an email is a row among the others, with an id `dyn-` and 24 hex characters
(from the issuer), its issuer's host as the name, signup allowed and no domain list. The admin can
only enable, disable, show on the login page or delete it (any other change is refused, 400). A
disabled one stays (the clean-up of unused ones never removes it), so an email that leads to its
issuer finds nothing and it is not registered again. An admin cannot add a
provider whose id starts with `dyn-`.

**Show on the login page** (`show_on_login`, through `PUT /admin/oidc-providers/{id}` or the MCP
tool `update_oidc_provider`) adopts a found provider: "Everyone who opens the login page sees this
button." While it is on and the provider enabled, the provider is listed on the open login page
(`GET /auth/oidc/providers`) like the admin's own, the clean-up never removes it, and the
[dynamic-registration switch](#the-admin-switch) no longer blocks it. Its email still counts as
verified only by [the rule below](#the-rules-that-keep-it-safe). The admin's own providers are
always shown, so the field is only for found ones (on another provider it is refused, 400), and it
is `false` for those in every answer.

### The rules that keep it safe

- **Identity is still issuer and subject.** An account is never found by email. The ID token's
  issuer must be the provider's own issuer.
- **An email counts as verified only for an address whose own discovery leads to the issuer.** Any
  domain can run an issuer and claim any address is verified, and on a domain whose WebFinger lets
  each user set their own links one user could point at their own issuer. So at the callback the
  ID token's email is looked up again (the five-minute cache first, then WebFinger with the domain
  fallback, taking the per-domain limit), and `email_verified: true` counts only when that exact
  address leads to this issuer. A failed or rate-limited lookup counts as no. Anything else is
  handled as unverified: a signup then sends the confirmation link. The provider's
  `discovered_domains` still lists the domains that pointed at it, for the admin, but no longer
  decides trust.
- **`login_hint` is only what the visitor typed**, never an address stored on an account or a link.
- **Every request to such an issuer goes through a guarded fetch**: WebFinger, the discovery
  document, the registration, the keys and the token endpoint. `https` only (never
  `OIDC_ALLOW_HTTP_ISSUER`), no credentials in the URL, no private, loopback, link-local or reserved
  address (checked on the address actually connected to), no redirect followed, five seconds and
  512 kB per response. The issuer itself must be an `https` URL without query, fragment or
  credentials, on a host name rather than an IP address. A provider the admin added keeps the plain
  fetch, so it may live on a private network.
- **The authorization URL must be http(s)** before a browser is sent to it, checked on the server,
  in the web and in the app: the discovery document is untrusted.
- **Limits.** One registration per issuer (registrations for the same issuer at the same time are
  made once). Lookups that go out are limited per client IP and per email domain (see
  [admin.md](admin.md#rate-limits)); a repeated lookup for the same email within five minutes
  answers from memory, and a failed registration is not tried again for five minutes. When a
  domain's lookups are spent (someone cycling addresses at it can spend them), a new address there
  skips WebFinger and tries the domain's own origin as the issuer, which no single user of a shared
  domain controls, and that answer is not cached; the per-client limit still answers 429.
- **Pruning.** A provider found this way that no account is linked to is deleted a day after its last
  use, and beyond the newest 200 such, but never while a sign-in through it is under way (a flow
  row, itself gone after ten minutes), and never once it is shown on the login page.
- **Expiry.** A registration whose secret has expired is renewed (same row, new client) before it is
  used. When the token endpoint refuses the client (`invalid_client`), that sign-in fails and the
  next one registers again.

## Password sign-in

**Admin settings → Sign-in → Allow password sign-in**, on by default; also the `password_sign_in`
field of `GET`/`PATCH /admin/sign-in-settings` and of the MCP tools `get_sign_in_settings` and
`update_sign_in_settings`. `GET /status` says whether it is on (`password_sign_in`; an older server
leaves it out, which reads as on). A change is written to the admin's audit log with the number of
password-only accounts. [Passkeys](passkeys.md) are always allowed.

A **password-only account** is one with a usable password, no passkey and no link to an enabled
provider. The section shows how many there are ("3 accounts have only a password.",
`password_only_accounts`), and turning the switch off asks first with that number. Each account's
passkeys are counted in the background after the server starts; an account whose passkeys could not
be read counts as password-only until they can be.

Off:

- **No password signup.** `POST /signup` answers 403. The signup page offers only
  **Sign up with passkey** and the providers; a browser without passkeys and a server without
  providers say "Signing up on this server needs a passkey or a sign-in provider. …".
- **No password change or reset.** `POST /account/password` answers 409, and so does a
  [recovery link](account-recovery.md#with-password-sign-in-off) used with a new password, which
  then stays unused. A recovery link still signs the user in, to add a passkey or link a provider.
- **The password still signs in a password-only account**, so nobody is locked out by the switch:
  `POST /login` answers as before, plus `add_login_method: true`, and the web and the app take the
  user to Settings, where "This server is turning off password sign-in. Add a passkey or link a
  sign-in provider now. …" stands above the passkeys and the providers. Once the account has
  another way in, its password stops working.
- **Every other account is turned away** after its password has been checked: a right password
  answers 403, "Password sign-in is turned off on this server. Sign in with your passkey or your
  sign-in provider." A wrong one answers 401 as before, and the 403 does not count towards the login
  rate limit.

**The admin cannot lock themself out.** Turning the switch off is refused (409) unless the admin
asking has a passkey or a link to an enabled provider.

**Not affected**: OwnTracks' Basic auth with the account password, API tokens and MCP clients sign
in as before ([#2497](https://github.com/fiddur/aurboda/issues/2497) tracks them). For OwnTracks an
API token is the better choice anyway.

## Identifier-first sign-in

The login page starts with one **Username or email** field and **Continue**, under **Sign in with
passkey** and the buttons of the admin's own providers. **Continue** posts what was typed to
`POST /auth/login/next`, and the next step depends on it:

| Typed                                                                | Answer                                                    | The page                                                   |
| -------------------------------------------------------------------- | --------------------------------------------------------- | ---------------------------------------------------------- |
| An email, and discovery finds a provider                             | `provider`, that provider, `login_hint` = the typed email | starts it at once ("Taking you to …")                      |
| An email, and nothing is found (also: switch off, limited, failure)  | `no_provider`                                             | stays, "No sign-in provider was found for that address. …" |
| A username whose account has a password                              | `password`, the enabled providers linked to it            | password step, with a button per linked provider           |
| A username whose account has no password but a linked provider       | `provider`, those providers, no `login_hint`              | starts the one at once, or a button each                   |
| Anything else: an unknown username, a passkey-only account, nonsense | `password`, no providers                                  | password step                                              |

The password step shows "Signing in as …" with **Change**, and keeps the username in a field
password managers see, so they fill and save the pair. **Sign in with passkey** stays on both steps,
and a passkey is also offered in the field's autofill as the page opens (see
[passkeys.md](passkeys.md)).

With [password sign-in](#password-sign-in) off, emails are answered as above, and a username:

| Typed                                                               | Answer                                       | The page                                                                  |
| ------------------------------------------------------------------- | -------------------------------------------- | ------------------------------------------------------------------------- |
| A username with enabled providers linked                            | `provider`, those providers, no `login_hint` | starts the one at once, or a button each                                  |
| Anything else, while any password-only account exists on the server | `password`, no providers                     | password step                                                             |
| Anything else, when none does                                       | `no_password`                                | stays, "This server has no password sign-in. Use Sign in with passkey, …" |

The second row is the same for every username, so it tells nothing about any one account; what it
gives away is whether the server has any password-only account at all. That answer is kept for a
minute, and dropped when a passkey is added or removed.

**An email never finds an account.** A value with `@` is only looked up for a provider on its domain;
`POST /login` stays username and password. **What a visitor can learn**: typing a username tells
whether that account has providers linked, and which (the accepted trade for showing them only after
the username), and whether it has a password. It does not tell whether an account exists: an
unknown username and an account with only a password get the same answer after the same queries.
The open login page lists only the admin's own providers; a provider linked to an account, or found
from an email, shows only after the identifier that leads to it. `login_hint` is only ever what the
visitor typed.

**Signing up starts with the email**, and it stays optional: the first step asks for it, with
**Continue without email**. When the server has the [switch](#the-admin-switch) on and a provider
found for the email allows signup, that provider takes over with the email as `login_hint` (in the
app, through `AurbodaOidc`); otherwise, any failure included, the second step is the usual form with
the email filled in.

**No second account on a verified email.** When a provider sign-in would create an account, its
email counts as verified (for a provider found from the email, after the check
[above](#the-rules-that-keep-it-safe)), and an account here has that same email verified, the
sign-up is refused with `email_in_use`: "An account here already has that email address. Log in to
it, then link this sign-in under Settings → Linked sign-in providers." Only verified against
verified: an unverified email on either side does not trigger it, since anyone could claim an
address to probe or block it. It never signs anyone in to the existing account, and an identity
linked already still logs in.

## For users

- **Link**: Settings → **Linked sign-in providers** → **Link …** (or **Link with Google**). After the
  provider's sign-in you are back in Settings with the provider listed. Finish it in the browser you
  started it in. In the app the same button opens the provider in a browser tab, and the app
  finishes the link and shows Settings again.
- **Find the provider for your email**: under the link buttons, when the server allows it. Type your
  address and **Find provider**; when a provider is found its sign-in opens with your address filled
  in, otherwise "No sign-in provider was found for that address."
- **Unlink**: the **Unlink** button. It is disabled for the last way into the account.
- **Notice**: linking a provider to an account sends a mail to its verified email address, and the
  audit log records "Sign-in provider linked" with the provider's name. Unlinking is recorded there
  too, without a mail. A link keeps working after the password is changed or reset.
- **Remove your password**: Settings → **Password** → **Remove my password**, with the current
  password, once a passkey or a provider link is another way in (see
  [account-recovery.md](account-recovery.md#removing-your-password)).
- **Sign up**: on the signup page, type your email (a provider found for it takes over), or
  **Sign up with Google** or **Continue with …**, then pick a username (prefilled from the email when it is free). The provider's email becomes the account's
  email, verified when the provider says it is; otherwise a confirmation link is sent. In the app, a
  provider button on the login screen (or on **Create an account**, which carries an invitation)
  leads to the same username step when no account is linked yet.
- **Connect an MCP client**: connecting one such as Claude.ai signs in through the web login, so
  **Sign in with Google** or **Continue with …** works there too, and lands back on the consent
  page.

If the identity cannot be linked once the account exists (it was linked to another account in the
meantime), the new account is removed again and the sign-up answers "Could not finish the sign-up;
try again". Every admin's own audit log records it, naming the user and the provider, since the
account's audit log is removed with it. Should that removal fail, the account is kept for the admin,
the admins' entry says so, and the failure is also written to the account's own audit log.

An account created through a provider has a password nobody knows. Setting one through the emailed
[password reset](account-recovery.md) makes the password a way in again.

## The last login method

The ways into an account are its password (unless the account was created through a provider and
no password was set since), each passkey and each link to a provider that is turned on. Unlinking a
provider and deleting a passkey are refused while it is the last one, and so is removing the password.
A link to a provider that is turned off can be removed as long as one way in is left; Settings shows
it as "turned off on this server", and tells an account with no way in left to add one before logging out. Two of these at once run
[one after the other](account-recovery.md#one-change-at-a-time), so the second counts what the first left.
`GET /account/oidc/links` returns the count as `login_methods`, and with each link whether its provider
is on (`provider_enabled`).

## How it works

Authorization Code with PKCE, a `state` and a `nonce`, all kept on the server (the central
`oidc_flows` table, for ten minutes; only a hash of the state is stored). The ID token's signature
is checked against the provider's published keys, with its issuer, audience, expiry and nonce, by
[`openid-client`](https://github.com/panva/openid-client). A provider's discovery document is
cached for an hour.

`POST /auth/login/next` with `{ "identifier" }` answers `{ "step", "providers", "login_hint" }`
([identifier-first sign-in](#identifier-first-sign-in)); it has no MCP twin, like `/login`.

`POST /auth/oidc/discover` with `{ "email" }` answers `{ "found": true, "provider": { … } }` (the
provider in the login page's shape) or `{ "found": false }`, 403 when the
[switch](#the-admin-switch) is off and 429 over the lookup limits. Both starts take an optional
`login_hint`, the email the visitor typed, which goes to the provider unchanged. The start of a login
takes an optional `confirm`, for someone who is signed in already
([Confirming it's you](#confirming-its-you)).

The provider redirects to `GET /auth/oidc/callback`, which always answers with a redirect to the
web, never with a session:

| Outcome                           | Goes to                                             |
| --------------------------------- | --------------------------------------------------- |
| A linked identity logs in         | `/login/oidc#code=…` (the code lasts 60 s)          |
| A new identity may sign up        | `/signup/oidc#code=…` (the code lasts 5 min)        |
| A link flow got its identity      | `/settings/oidc-link#code=…` (the code lasts 5 min) |
| Anything failed (login or signup) | `/login?oidc_error=<code>`                          |
| Anything failed (link)            | `/settings?oidc_error=<code>#sign-in-providers`     |
| A linked identity confirms        | `/confirm/oidc#code=…` (the code lasts 60 s)        |
| Anything failed (confirming)      | `/confirm/oidc?oidc_error=<code>`                   |

A flow the Android app started goes back to the app instead, to
`net.aurboda.oidc://callback?code=…`, `?signup_code=…`, `?link_code=…` or `?error=<code>` (see
[In the Android app](#in-the-android-app)).

The page trades the one-time code, with the verifier (below), for what it stands for:
`POST /auth/oidc/exchange` for the session token (so the token never appears in a URL),
`POST /auth/oidc/signup` with the username for a new account, and `POST /account/oidc/link/complete`
from the signed-in account for a link, which then lands on `/settings?oidc=linked#sign-in-providers`.
Error codes: `failed`, `expired`, `domain_not_allowed`, `not_linked`, `signup_closed`,
`already_linked`, `email_in_use`. `POST /auth/oidc/signup` answers 409 with the `email_in_use`
sentence when an account verified the email after the code was issued.

### Confirming it's you

When the web asks to "Confirm it's you", someone with a linked provider can sign in there once more.
**Continue with …** opens the provider in a new tab, which closes when it is done, and the page that
asked goes on by itself. **Continue in this tab** does the same without a new tab and comes back to
that page. In the Android app the button opens the provider in a browser tab, and the page goes on when
the app has signed you in again ([In the Android app](#in-the-android-app)).

Each prompt goes on by itself only after its own sign-in. If you confirm in another tab, an open prompt
offers **Go on** instead, and nothing is sent until you press it. Logging out in another tab closes the prompt
with its page.

- The start carries `{"confirm": true}`, and the provider is sent `max_age=60`: check again who it is
  unless you signed in there within the last minute. The server does not check that the provider did, so
  one that ignores `max_age` may let you through without asking.
- An identity that is not linked here ends as `not_linked`. It never leads to a new account, also when
  the provider allows sign-up.
- The new session takes the place of the one in the browser only when both are of the same account.

### How a sign-in is tied to your browser

Without a tie, someone could start a sign-in, log in at the provider as themselves and send the
redirect link to somebody else, whose browser would then sign up an account the sender can log in
to, or be signed in to the sender's account. So the start (`POST /auth/oidc/:provider/start` or
`POST /account/oidc/:provider/link/start`) answers with a random **verifier** besides the provider's
URL. The web keeps it in the browser's local storage (not a cookie: the API may live on another
origin). The server keeps only its hash, on the flow and then on the one-time code, and the
exchange, the signup and the link completion each need it: a code with any other verifier, or none,
is refused like an expired one and is used up. A page that finds no verifier says the sign-in was
not started in this browser.

A link is completed by the signed-in page, not at the callback, for the same reason: the callback
cannot tell whose browser it is talking to, so a provider's authorization URL sent to someone else
would otherwise link their identity to the sender's account. Only the account that started the link
can complete it.

The login next step, start, discover, exchange, callback and link completion endpoints share the per-IP limit of `POST /login`,
and the signup the limit of `POST /signup` (see [admin.md](admin.md#rate-limits)). Deleting an
account removes its links.

## In the Android app

The app's login screen has the web's two steps. The first: the server URL, **Sign in with
passkey**, one button per provider of the server's, the **Username or email** field and
**Continue**, which asks `POST /auth/login/next` and goes on as the
[web does](#identifier-first-sign-in): the password step ("Signing in as …" with **Change**, the
password, **Login** and a button per linked provider), a provider started at once with the typed
email as `login_hint`, a choice of providers, or the no-provider sentence. A server without the route
(404) gets the password step, as its old login screen had. Changing the server URL goes back to the
first step. The provider buttons read "Continue with …", or Google's **Sign in with Google**
with the "G" mark. A tap starts the sign-in with `{"client": "app"}`, keeps the verifier the start
answered with in memory, and opens the provider's page in a browser tab (a Custom Tab, or the
default browser; Google refuses OAuth inside an app's WebView). No Google sign-in SDK or Play
services are involved, so it works the same in every build. A provider list that failed to load
(offline, or the server failing) is tried again whenever the app comes back to the front; a server
without the route shows no buttons.

The callback sends an app flow to `net.aurboda.oidc://callback` rather than to the web:

| Outcome                                                                         | Goes to                                             |
| ------------------------------------------------------------------------------- | --------------------------------------------------- |
| A linked identity logs in                                                       | `net.aurboda.oidc://callback?code=…` (60 s)         |
| No account is linked, the provider allows signup and the signup mode lets it in | `net.aurboda.oidc://callback?signup_code=…` (5 min) |
| No account is linked and the provider does not allow signup                     | `net.aurboda.oidc://callback?error=not_linked`      |
| No account is linked and the signup mode refuses (closed, or no invitation)     | `net.aurboda.oidc://callback?error=signup_closed`   |
| A link the app started got its identity                                         | `net.aurboda.oidc://callback?link_code=…` (5 min)   |
| A sign-in with `confirm` whose identity is not linked                           | `net.aurboda.oidc://callback?error=not_linked`      |
| Anything else failed                                                            | `net.aurboda.oidc://callback?error=<code>`          |
| The flow expired or is unknown (nothing says it is the app's)                   | the web's `/login?oidc_error=expired`               |

The app trades a login code, with its verifier, at `POST /auth/oidc/exchange` and is signed in. The
target is a fixed constant on the server, never taken from the request.

A custom scheme rather than a verified App Link, because a self-hosted server can have any host and
the app cannot declare them all. Any app can claim the same scheme and so may see the code, but a
code is useless without the verifier, which only the app that called start has
([How a sign-in is tied to your browser](#how-a-sign-in-is-tied-to-your-browser)). If Android
stopped the app while the browser was open, the verifier is gone with it and the app says "The
sign-in could not be completed. Try again."

The pending flow remembers what it was started for, a sign-in, a link or a confirmation, and
`OidcLogin.deliver` routes each callback by it: signed out, a login code, a signup code and a failure go
to the login screen and a link code is dropped; signed in, a link code (or a failure while a link is
pending) goes to the main screen, a login code, a signup code or a failure while a confirmation is pending
goes to the request that waits for it, and anything else is dropped rather than kept for the next login
screen, with the pending flow unless that is a link in progress (`dropsPendingFlow`), so a stray login
answer cannot cancel a link. It can end a confirmation, with an error, and pressing the button again starts
over.

- **Signing up with a provider.** A signup code opens a username step on the login screen, as the
  web's `/signup/oidc` page has it: it shows the provider and email from `GET /auth/oidc/signup-info`,
  a username prefilled from the email and an optional display name, and **Create account** posts
  them with the code and the verifier to `POST /auth/oidc/signup`. A refused username keeps the step
  open (the server keeps the code for another try). The embedded **Create an account** page offers
  the provider buttons too, through the `AurbodaOidc` object
  ([android-app.md](android-app.md#the-embed-contract-web--native)), so an invitation on that page is carried to
  the start; the app opens the provider and goes back to the login screen, which takes the answer.
  An app from before this flow does not know `signup_code` and says "The sign-in did not succeed".
- **Linking.** In the embedded Settings page, **Link …** asks the app, through `AurbodaOidc`, to
  start the link with its own session (`POST /account/oidc/:provider/link/start` with
  `{"client": "app"}`). The provider opens in a browser tab; the link code that comes back is
  completed with the app's token and the verifier it kept (`POST /account/oidc/link/complete`), and
  the app opens `/settings?oidc=linked#sign-in-providers` (or `?oidc_error=<code>`) in the More tab.
  **Find provider** does the same with the provider found for the email, passing the email on as
  `login_hint`. An app without the object gets "To link a sign-in provider, open Aurboda in a
  browser and go to Settings." instead of the buttons. A page signed in to another account than the
  app, after a recovery link for example, shows no buttons either, since the app would link the
  provider to its own account: it says which account to sign in to instead. The app refuses an
  authorization URL that is not http(s) like a failed start.
- **Confirming it's you.** A page that asks to "Confirm it's you" asks the app through the
  `AurbodaConfirm` object. The app starts the sign-in with `{"client": "app", "confirm": true}`, keeps the
  new session if it is for the same account, and lets the page go on. In an app without the object the
  prompt offers only the password.

## REST and MCP

| Endpoint                                  | Auth   | MCP twin                         |
| ----------------------------------------- | ------ | -------------------------------- |
| `GET /auth/oidc/providers`                | public | —                                |
| `POST /auth/login/next`                   | public | —                                |
| `POST /auth/oidc/discover`                | public | —                                |
| `POST /auth/oidc/:provider/start`         | public | —                                |
| `GET /auth/oidc/callback`                 | public | —                                |
| `POST /auth/oidc/exchange`                | public | —                                |
| `GET /auth/oidc/signup-info`              | public | —                                |
| `POST /auth/oidc/signup`                  | public | —                                |
| `POST /account/oidc/:provider/link/start` | user   | —                                |
| `POST /account/oidc/link/complete`        | user   | —                                |
| `GET /account/oidc/links`                 | user   | —                                |
| `DELETE /account/oidc/links/:id`          | user   | —                                |
| `GET`/`POST /admin/oidc-providers`        | admin  | `list_`/`add_oidc_provider`      |
| `PUT`/`DELETE /admin/oidc-providers/:id`  | admin  | `update_`/`delete_oidc_provider` |
| `GET`/`PATCH /admin/sign-in-settings`     | admin  | `get_`/`update_sign_in_settings` |

The admin operations that change something need a signed-in session, not an API token or a connected MCP
client; so does linking and unlinking.

Signing in, signing up, linking and unlinking have no MCP tool: they run through the browser, from
the web or the app, like `/login` and the passkey ceremonies, and so has finding the provider for
an email, which only leads to one, and the login next step, which only leads to those or to `/login`. Link start takes an optional `{"client": "app"}` body, and both
starts an optional `login_hint`.
