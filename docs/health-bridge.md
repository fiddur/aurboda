# Health Bridge (iPhone)

[Health Bridge](https://github.com/roian6/apple-health-ai-bridge) is an iPhone app that reads Apple Health
and uploads it, as `health_bridge.batch.v1` JSON, to a _receiver_ it has been paired with. Aurboda is such
a receiver.

Status: Aurboda pairs an iPhone and keeps its credential. Receiving the uploaded data (issue #2314) and the
setup page in the web app (issue #2315) follow; until then the app can pair and check the connection, but
its uploads are not accepted yet.

Health Bridge only reads what Apple Health holds on the phone. For the history already in Apple Health,
the [Apple Health export](./data-import.md#apple-health) can be imported once.

## Endpoints

The bundled nginx serves the backend under `/api`, so on aurboda.net these are
`https://aurboda.net/api/health-bridge/…`.

| Endpoint                                | Called by | Authentication                   | Purpose                     |
| --------------------------------------- | --------- | -------------------------------- | --------------------------- |
| `POST /health-bridge/pairings`          | you       | signed in (session or API token) | Create a pairing invitation |
| `GET /health-bridge/devices`            | you       | signed in                        | List the paired iPhones     |
| `DELETE /health-bridge/devices/:id`     | you       | signed in                        | Revoke a paired iPhone      |
| `POST /health-bridge/v1/pairing/redeem` | the app   | none: the invitation secret      | Redeem an invitation        |
| `GET /health-bridge/v1/capabilities`    | the app   | `Bearer <device credential>`     | What the receiver accepts   |
| `GET /health-bridge/health`             | the app   | none                             | Health probe                |

The three signed-in operations are MCP tools too: `create_health_bridge_pairing`,
`list_health_bridge_devices` and `revoke_health_bridge_device`. The app's three endpoints answer the
app's own protocol shapes (for example `{"error":"pairing_invitation_invalid"}`), not Aurboda's
`{ success, … }` envelope.

## How pairing works

1. You create an invitation (`POST /health-bridge/pairings`, optionally with `device_name`, Aurboda's
   name for the iPhone, and `server_url`, see [below](#on-a-local-network)). The answer holds the
   invitation and a `healthbridge://pair?payload=…` link, which the iPhone opens directly or reads from a
   QR code. The invitation holds a single-use secret, shown only in that answer, and expires after 20
   minutes. Its label, which the app shows for the connection, is `Aurboda (<host>)`.
2. The app generates its own device credential and posts it, with its installation id and the secret, to
   the invitation's `redeem_url`. Aurboda registers the device and answers the label and the receiver URL.
3. From then on the app authenticates to the receiver with `Authorization: Bearer <device credential>`.

An invitation is redeemed once. If the app's answer was lost and it retries with the same installation and
credential, it gets the same answer; any other device using the invitation is refused. Pairing an iPhone
that is already paired again (a new invitation, the same app installation) replaces its credential, and the
old one stops working.

Every refused redeem is answered the same, `400 {"error":"pairing_invitation_invalid"}`, whether the
invitation is unknown, expired or used, so nothing can be learned by trying.

Revoking a device (`DELETE /health-bridge/devices/:id`, or `revoke_health_bridge_device`) deletes it: its
credential stops working at once and cannot be restored. The data it sent is kept. A read-only account
(its plan expired) may still revoke a device, but cannot create a pairing.

## What is stored

In the central database (see [Data storage](./data-storage.md)), and only as SHA-256 hashes: the
invitation secret, the device credential, and the app's installation id. The invitation itself, with its
secret, exists only in the answer you got. Deleting the account deletes its invitations and devices.

## Limits

- An invitation expires after 20 minutes.
- At most 10 open (unexpired, unredeemed) invitations per user.
- At most 20 paired devices per user; pairing a twenty-first installation is refused.
- At most 5 redeem attempts at once per client address, then 5 a minute, answered
  `429 {"error":"pairing_rate_limited"}` with a `Retry-After` header (see [Rate limits](admin.md#rate-limits)).

## No manual codes

The app can also pair by a 15-character code typed in by hand. It sends that code to `/v1/pairing/redeem`
at the root of the server, which is not where Aurboda's API lives (it is under `/api`), so Aurboda issues
no codes and refuses one like any invalid invitation. Use the link or the QR code.

## On a local network

`server_url` is the base URL the iPhone reaches this API at; it defaults to the server's `API_BASE_URL`. A
self-hosted installation is often reached at an address `API_BASE_URL` does not name, such as
`http://192.168.1.10:8080/api`: give that address as `server_url` and the invitation points the app there.
It must be `http` or `https`, with a host and no credentials, query or fragment.

iOS allows plain HTTP only to IP addresses, `.local` names and single-label host names (like
`http://nas:8080/api`). Any other host needs HTTPS.
