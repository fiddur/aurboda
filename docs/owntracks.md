# OwnTracks Integration

[OwnTracks](https://owntracks.org/) is an open-source location tracking app for iOS and Android. Aurboda can receive location data from OwnTracks in HTTP mode.

Phone positions are the fallback track: where an activity carries its own GPS (Garmin, Strava), that track takes precedence for the activity's span and the phone points are soft-deleted. Re-posting them does not restore them -- see [GPS Precedence](./data-sources.md#gps-precedence).

## Endpoint

```
POST /ownTracks
```

The endpoint accepts OwnTracks JSON payloads and stores location data and waypoints (geofences).

**Note:** In the default deployment, the backend is served at `/api`, so the full URL is `/api/ownTracks`.

## Authentication

The endpoint uses HTTP Basic Authentication: your Aurboda username, and as the password either your Aurboda
password (the one used for the web interface / PostgreSQL database) or an **API token**. The password keeps
working here even when the admin has turned [password sign-in](sso.md#password-sign-in) off
([#2497](https://github.com/fiddur/aurboda/issues/2497)), but a token is the better choice.

An API token is the way in for an account without a password, such as one that signs in with a passkey or a
linked sign-in provider. Create one under **Settings → API tokens**, or with **Create a token for OwnTracks**
on the OwnTracks data source page. The token is shown once; copy it into OwnTracks then. It has full access to
the account's data and can be revoked under Settings → API tokens at any time; a revoked token stops working at once.
A token is only accepted together with the username of the account it belongs to. The username is
matched without regard to case, so a phone keyboard's capital first letter does no harm.

A token can also be limited to OwnTracks: it then opens this endpoint and nothing else, so a lost phone does not
hold a key to all your data. For now such a token is made over the API, with `POST /api/auth/tokens` and
`"scopes": ["source:owntracks"]`, and an existing one is limited with `PATCH /api/auth/tokens/{id}` (see
[API tokens](mcp-server.md#bearer-token-for-claude-desktop--api-clients)). Tokens with full access keep working here.

Wrong passwords here count against the same limit as the web sign-in page's (see
[Rate limits](admin.md#rate-limits)): after 5 for a username each further attempt waits a moment,
up to a minute, and is answered `429` with a `Retry-After` header. The right password clears the count.
An API token has no part in that limit. It is never counted, whether it is wrong, revoked, expired or for
something else, and it is answered as usual while the username waits, so someone guessing at your password does
not stop your locations, and a phone that keeps sending an old token does not keep you from signing in.

A token with full access reads and writes the account's data, but it cannot create or revoke tokens, add or remove a passkey
or a linked sign-in provider, connect an MCP client, set the account's email address, export the whole
database or delete the account. Those [need a signed-in session](mcp-server.md#what-needs-a-signed-in-session),
so nothing a leaked token did to how the account is signed in to can outlast revoking it.

## OwnTracks App Configuration

### iOS / Android Settings

1. Open OwnTracks app
2. Go to Settings (tap the `(i)` button)
3. Set **Mode** to **HTTP**
4. Configure the following:

| Setting  | Value                                  |
| -------- | -------------------------------------- |
| URL      | `https://aurboda.net/api/ownTracks`    |
| Username | Your Aurboda username                  |
| Password | Your Aurboda password, or an API token |

**Note:** No trailing slash is needed on the URL.

### Self-hosted

If self-hosting, adjust the URL based on your deployment. The backend endpoint is `/ownTracks`, but may be behind a prefix like `/api` depending on your reverse proxy configuration.

## Supported Message Types

### Location (`_type: "location"`)

Location updates are stored with:

- Coordinates (latitude, longitude)
- Timestamp
- Accuracy
- Altitude
- Velocity
- Regions (geofences the device is currently in)

Each location push re-evaluates [deduction rules](./features/deduction-rules.md) around that point, so a rule with a `location` condition follows the phone in near real time.

### Waypoint (`_type: "waypoint"`)

Waypoints/geofences are stored as places with:

- Name (description)
- Coordinates
- Radius
- External ID for updates

### Status (`_type: "status"`)

Status messages are accepted but not stored (informational only).

### Other Types

Other message types (transitions, etc.) are accepted with a `200 OK` response but not processed.

## Response

Successful requests return:

```
[]
```

This empty JSON array response is expected by OwnTracks and indicates success.

## Error Responses

| Status | Description                                                                          |
| ------ | ------------------------------------------------------------------------------------ |
| 401    | Missing or invalid credentials, or an API token that has expired (the error says so) |
| 403    | An API token that is limited to something other than OwnTracks                       |
| 429    | Too many failed sign-ins with a password                                             |
| 500    | Server error                                                                         |

## Security

- Always use HTTPS in production
- The endpoint validates credentials before processing any data
- Failed authentication attempts are logged

## Troubleshooting

### "Unauthorized" error

- Verify your username and password (or API token) are correct
- Ensure you're using the same credentials as for the web interface, or a token that has not been revoked,
  has not expired and belongs to that username
- Check that HTTP Basic Auth is being sent (not Bearer token)

### No data appearing

- Verify the URL doesn't have typos
- Check that the app is set to HTTP mode (not MQTT)
- Ensure the app has location permissions
- Check server logs for errors

## Example Request

```bash
curl -X POST https://aurboda.net/api/ownTracks \
  -u "username:password" \
  -H "Content-Type: application/json" \
  -d '{
    "_type": "location",
    "lat": 59.3293,
    "lon": 18.0686,
    "tst": 1705936800,
    "acc": 10,
    "alt": 100,
    "vel": 5
  }'
```
