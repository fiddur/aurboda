# Signing in with Aurboda (Mastodon API)

An app that lets people sign in with their Mastodon account can take an Aurboda account the same way. The
first is Oratorium, a comment server: a reader signs in with their
fediverse account and comments as themselves. Aurboda answers the part of Mastodon's API such an app needs,
and nothing more: an app never gets at health data, activities or anything else in the account.

An app is not an MCP client. An [MCP client](mcp-server.md#oauth-21-for-claudeai-custom-connectors) such as
Claude gets the whole account, or may only read it; an app gets the scopes it asked for and the user allowed.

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

## Publish and read posts

The bearer token goes in the `Authorization` header. Every error is `{ "error": "<sentence>" }`: `401`
without a token of a connected app, `403` for a token without the scope, `402` when the account is read-only.

| Endpoint                                  | Token                        | Does                                             |
| ----------------------------------------- | ---------------------------- | ------------------------------------------------ |
| `GET /api/v2/instance`                    | none                         | The domain of handles and the longest status     |
| `GET /api/v1/accounts/verify_credentials` | `profile` or `read:accounts` | Who the token belongs to                         |
| `POST /api/v1/statuses`                   | `write:statuses`             | Publishes a post, or a reply to one              |
| `PUT /api/v1/statuses/{id}`               | `write:statuses`             | Replaces its text; the visibility stays          |
| `DELETE /api/v1/statuses/{id}`            | `write:statuses`             | Deletes it, and answers it as it was             |
| `GET /api/v1/statuses/{id}`               | none                         | A public or unlisted post                        |
| `GET /api/v1/statuses/{id}/context`       | none                         | What the post answers, and the replies held here |

**Publishing** takes JSON or a form:

| Field            | Holds                                                                                                                |
| ---------------- | -------------------------------------------------------------------------------------------------------------------- |
| `status`         | Plain text, 1 to 2,000 characters. Addresses, `@user@host` handles and typed `#tags` are linked                      |
| `visibility`     | `public` (the default), `unlisted`, or `private`, which is Aurboda's `followers`. `direct` is refused                |
| `in_reply_to_id` | Optional: the id of a public or unlisted post on this server. Publishes a [reply](features/feed.md#replies-comments) |

A reply to a person on this server is delivered to their inbox at the server's public address, like a reply to
anyone else, so it shows in their timeline and in the answered post's `context` only where the server reaches
that address itself.

Any other field, such as `language`, is ignored. What cannot be published is a `422`. The post federates like
one written in Aurboda, but gets no automatic hashtags. An `Idempotency-Key` header (at most 255 characters)
makes a retry safe: the same key from the same app for the same person answers the first post, and nothing is
published twice.

An app edits and deletes **only the posts it made**: another post of the same person is a `403`, anyone
else's a `404`. The person can still edit and delete all of them in Aurboda. What an app publishes, edits or
deletes is noted in the person's audit log, with the app's client ID; a retry that answers an earlier post is
not noted again.

**Ids** are texts. A post is `<username>.<post id>`, and an account is its username. In a `context`, a reply
from another server is `r.<username>.<entry id>` and its account id is the actor URI; such an id cannot be
fetched on its own.

**A status** carries `id`, `uri` (its ActivityPub id), `url`, `created_at`, `edited_at`, `content` (HTML),
`visibility`, `spoiler_text` (always empty), `in_reply_to_id` and `account` (`id`, `username`, `acct`,
`display_name`, `url`, `avatar`, `avatar_static`). `in_reply_to_id` names the answered status only while that
one can be fetched here, so it never leads to a `404`; otherwise it is `null`. Statuses are answered with
`Cache-Control: no-store`.

**`context`** has `ancestors`, the posts of this server the status answers (at most 20), and `descendants`, the
replies: those the author's own account holds, never fetched from elsewhere, at most 200 (the latest, when a
level has more) and 20 levels deep, each after the one it answers. A reply that is not public or unlisted is left out with everything under it.
So is one that arrived before Aurboda kept who a reply was addressed to.

**`404` means gone for good**, so an app may stop following the post: `Record not found` is answered for an id
that names nothing, a deleted post or user, and a post that is not public or unlisted, or is neither a text post
nor a reply. When Aurboda fails to look, it answers a `5xx`: ask again later. A `502` on a reply means the
answered person's server could not be reached and nothing was published; retry with the same key.

## Connect Oratorium

1. Nothing needs setting up in Aurboda. The site must be reachable by the comment server over HTTPS, and a login
   proxy in front of it must let through the `login`, `public` and `webhook` paths of
   [API endpoints](api-endpoints.md).
2. On a page with Oratorium comments, choose to sign in with a fediverse account and enter your handle,
   `@you@your-aurboda-host`.
3. Sign in to Aurboda if asked, check what the app will be able to do, and choose **Allow**.
4. Your comments are now posts in your feed, and public replies to them from the fediverse show under the comment.
   **Settings → Connected apps → Disconnect** ends it; the posts stay.

## What is not there

Everything else in Mastodon's API: timelines, notifications, follows, search, media, streaming.

All of these endpoints are [rate limited](admin.md#rate-limits) per client address.
