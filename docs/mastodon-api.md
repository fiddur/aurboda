# Signing in with Aurboda (Mastodon API)

An app that lets people sign in with their Mastodon account can take an Aurboda account the same way. The
first is Oratorium, a comment server: a reader signs in with their
fediverse account and comments as themselves. Aurboda answers the part of Mastodon's API such an app needs,
and nothing more: an app never gets at health data, activities or anything else in the account.

An app is not an MCP client. An [MCP client](mcp-server.md#oauth-21-for-claudeai-custom-connectors) such as
Claude gets the whole account; an app gets the scopes it asked for and the user allowed.

## Register the app

`POST /api/v1/apps`, as JSON or a form. No authentication.

| Field           | Holds                                                                                                              |
| --------------- | ------------------------------------------------------------------------------------------------------------------ |
| `client_name`   | The name people see when asked to connect, at most 255 characters                                                  |
| `redirect_uris` | Where a sign-in may return to: a list, or one text separated by whitespace. 1 to 10, at most 2,000 characters each |
| `scopes`        | The scopes the app will ask for, space separated; `profile` when left out                                          |
| `website`       | Optional, an `http(s)` address; anything else is dropped                                                           |

```json
{
  "id": "aur_exampleclient",
  "name": "Example comments",
  "website": "https://comments.example",
  "scopes": ["profile", "write:statuses"],
  "redirect_uris": ["https://comments.example/callback"],
  "redirect_uri": "https://comments.example/callback",
  "client_id": "aur_exampleclient",
  "client_secret": "shown-once",
  "client_secret_expires_at": 0
}
```

The secret is in this answer only; Aurboda stores its SHA-256. A refusal is `422 { "error": "…" }`. The
out-of-band redirect URI `urn:ietf:wg:oauth:2.0:oob` is not supported.
Registering is [rate limited](admin.md#rate-limits), and an app nobody has signed in with is removed after 7 days.

## Scopes

| Scope            | The user is told                      | Opens                                  |
| ---------------- | ------------------------------------- | -------------------------------------- |
| `profile`        | See your name and picture             | Who the user is: name, handle, picture |
| `read:accounts`  | See your name and picture             | The same                               |
| `write:statuses` | Publish, edit and delete posts as you | Text posts in the user's name          |

Mastodon's wide scopes (`read`, `write`, `follow`, `push`) are not offered: registering with one is refused.

## Sign a user in

1. Send the browser to `/authorize` with `client_id`, `redirect_uri` (one the app registered),
   `code_challenge`, `code_challenge_method=S256`, and optionally `state` and `scope`. The scope must be
   within what the app registered; left out, it is all of it. PKCE is required.
2. The user signs in the way they normally do, sees the app's name, its website and what it will be able to
   do, and allows or cancels. The browser returns to `redirect_uri` with `code` and `state`, or with
   `error=access_denied`.
3. `POST /oauth/token` (form or JSON) with `grant_type=authorization_code`, `client_id`, `client_secret`,
   `code`, `redirect_uri` and `code_verifier`. The code is valid 10 minutes, once.

```json
{
  "access_token": "aur_at_…",
  "token_type": "Bearer",
  "scope": "profile write:statuses",
  "created_at": 1798200000
}
```

| Answer                       | When                                                                      |
| ---------------------------- | ------------------------------------------------------------------------- |
| `400 invalid_request`        | A parameter is missing                                                    |
| `401 invalid_client`         | No such app, or a wrong secret; the code is not used up                   |
| `400 invalid_grant`          | A bad, expired or used code, another redirect URI, or a failed PKCE check |
| `400 unsupported_grant_type` | Any other grant type                                                      |

`grant_type=client_credentials` issues no token, but tells whether the app is still registered: a right
secret answers `400 unsupported_grant_type`, anything else `401 invalid_client`.

`/.well-known/oauth-authorization-server` lists the scopes (`scopes_supported`) and the revocation endpoint.

## The token

- It **does not expire** and has no refresh token: it works until it is revoked.
- It opens only the endpoints its scopes name. `/mcp` and the rest of the REST API answer it `401`.
- An app never holds a token for the whole account: one without a scope under an app's client ID is not
  accepted, wherever it came from.
- Only its SHA-256 is stored.
- **The app** revokes it, as when the user signs out, with `POST /oauth/revoke` (`client_id`,
  `client_secret`, `token`): `200 {}`, also for a token that was not the app's, which is left alone.
- **The user** revokes it under **Settings → Connected apps**, which lists each app with what they allowed
  it, with **Disconnect**. That ends every token the app holds for them at once, and a code it has not
  exchanged yet. See [MCP server](mcp-server.md#oauth-21-for-claudeai-custom-connectors) for the
  endpoints and tools behind it.
- A password change or **Sign out everywhere** does not end it.

## What is not there

Everything else in Mastodon's API: timelines, follows, search, media, streaming. Coming: the status and
account endpoints these scopes open (`/api/v1/statuses`, `/api/v1/accounts/verify_credentials`),
and `/oauth/token` and `/oauth/revoke` at the site root: until then they are at `/api/oauth/token` and
`/api/oauth/revoke`.

All of these endpoints are [rate limited](admin.md#rate-limits) per client address.
