# Docker Setup

Aurboda is free software (AGPL-3.0), so you can run your own server instead of using a hosted one
such as aurboda.net. Once it has a public address it still federates: people on it can follow and
share with people on any other Aurboda server and on Mastodon, and join challenges hosted on other
Aurboda servers. To bring your data along from another server, export it there and restore it into
yours ([Exporting all your data](data-export.md)). All it needs is a machine with Docker; this guide
covers running Aurboda with Docker Compose.

## Quick Start

### Using Docker Compose (Recommended)

1. Download the compose file and fill in its two secrets:

```bash
curl -o docker-compose.yml https://raw.githubusercontent.com/fiddur/aurboda/main/docker-compose.yml
sed -i.bak "s/REPLACE_DB_PASSWORD/$(openssl rand -hex 16)/" docker-compose.yml
sed -i.bak "s|REPLACE_SESSION_SECRET|$(openssl rand -base64 24)|" docker-compose.yml
rm docker-compose.yml.bak
```

2. Start the services:

```bash
docker compose up -d
```

This starts:

- **aurboda** (web frontend + API) on port 8080
- **postgres** (PostGIS), reachable only from the `aurboda` container

3. Open the web frontend at `http://localhost:8080` and create your account. The first account on a
   fresh server is its admin. To serve it under its own domain, set `WEB_HOST` in the compose file
   to the public URL and `API_BASE_URL` to the same URL with `/api` (see [Production Deployment](#production-deployment)).
   The Android app takes an `http://` server only at an address on your own network, see
   [Server URL and unencrypted servers](android-app.md#server-url-and-unencrypted-servers).

### Development Mode

To run a checkout instead of the released image, with the two secrets of `docker-compose.yml` filled in
as above:

```bash
docker compose -f docker-compose.yml -f docker-compose.dev.yml up --build
```

This builds the image from the checkout and mounts `apps/backend/src`, so the backend restarts when a
TypeScript file there changes. After a change to a file it reads itself, such as the JSON catalogs, run
`docker compose restart aurboda`. A change to the web frontend, `packages/api-spec` or the dependencies
needs the first command again.

## Configuration

### Environment Variables

| Variable                                 | Description                                                                                                                                                                                                                                                                                                                                                                                         | Default                         |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| `PGHOST`                                 | PostgreSQL host                                                                                                                                                                                                                                                                                                                                                                                     | `postgres`                      |
| `PGPORT`                                 | PostgreSQL port                                                                                                                                                                                                                                                                                                                                                                                     | `5432`                          |
| `PGUSER`                                 | PostgreSQL user                                                                                                                                                                                                                                                                                                                                                                                     | `aurboda_service`               |
| `PGPASSWORD`                             | PostgreSQL password                                                                                                                                                                                                                                                                                                                                                                                 | (required)                      |
| `SESSION_SECRET`                         | Secret for session tokens, invitation and export links, exactly 32 bytes ([Generating a Session Secret](#generating-a-session-secret))                                                                                                                                                                                                                                                              | (required)                      |
| `WEB_HOST`                               | Public URL of the web UI: the links the server hands out (share and federation URLs), passkeys and browser push                                                                                                                                                                                                                                                                                     | `http://localhost:8080`         |
| `API_BASE_URL`                           | Public URL of the backend, which the image serves under `/api`. OAuth redirect URIs (Oura, Strava, Garmin, Gravl, SSO) and webhook callbacks are built from it, so it must be set for those to work. The sign-in to a Byggvir collection uses it too, for Aurboda's `client_id`, which the collection reads over https (see [How Aurboda is known](features/recipes.md#signing-in-to-a-collection)) | `http://localhost:3000`         |
| `ALLOW_SIGNUP`                           | Initial signup mode of a fresh install: `true`, `1`, `yes`, `on` or empty = open; `false`, `0`, `no`, `off` = closed (case-insensitive); any other value closes signups and logs a warning. After the first start the admin settings decide and this is ignored                                                                                                                                     | `true`                          |
| `INDEX_INFO_PAGES`                       | Whether search engines may index the site's information pages: `true`, `1`, `yes`, `on` or `false`, `0`, `no`, `off`; any other value counts as `false` and logs a warning ([search-engines.md](search-engines.md))                                                                                                                                                                                 | `true` on aurboda.net only      |
| `WEBAUTHN_RP_ID`                         | Passkey Relying Party ID (must be the public hostname the browser sees)                                                                                                                                                                                                                                                                                                                             | derived from `WEB_HOST`         |
| `WEBAUTHN_RP_NAME`                       | Display name shown by the user's authenticator                                                                                                                                                                                                                                                                                                                                                      | `Aurboda`                       |
| `WEBAUTHN_ORIGINS`                       | Comma-separated list of allowed web origins for assertions; the Android app's origins are added from the `assetlinks.json` keys                                                                                                                                                                                                                                                                     | `WEB_HOST`                      |
| `OIDC_ALLOW_HTTP_ISSUER`                 | Accept plain-`http` OpenID Connect issuers ([sso.md](sso.md)); for a local test provider only, never in production                                                                                                                                                                                                                                                                                  | `false`                         |
| `ANDROID_APP_PACKAGE`                    | Android app package name in `assetlinks.json`                                                                                                                                                                                                                                                                                                                                                       | `net.aurboda`                   |
| `ANDROID_APP_FINGERPRINTS`               | Comma-separated SHA-256 cert fingerprints (32 colon-separated hex bytes) of further Android APKs you trust, listed after the official release key; malformed entries are skipped with a warning ([passkeys.md](passkeys.md))                                                                                                                                                                        | (none — only the official key)  |
| `HOME_ASSISTANT_ALLOW_PRIVATE_ADDRESSES` | `true` lets users' [Home Assistant](./home-assistant.md) URLs point at private/loopback addresses and plain `http` (for a server on the same LAN as Home Assistant)                                                                                                                                                                                                                                 | `false` (public https only)     |
| `CALENDAR_ALLOW_PRIVATE_ADDRESSES`       | `true` lets users' [calendar ICS](./calendars.md) URLs and [Nextcloud](./nextcloud.md) address point at private/loopback addresses (for a server on the same LAN as the calendar server), and their user names and passwords go out over plain http                                                                                                                                                 | `false` (public addresses only) |
| `ACTIVITYWATCH_ALLOW_PRIVATE_ADDRESSES`  | `true` lets the [ActivityWatch category import](./features/screentime-categories.md#import-from-activitywatch) fetch from private/loopback addresses, `http://localhost:5600` included (for a server on the same machine or LAN as ActivityWatch)                                                                                                                                                   | `false` (public addresses only) |
| `FEDERATION_ALLOW_PRIVATE_ADDRESSES`     | `true` lets fediverse deliveries and lookups reach private/loopback addresses; needed when this server's own name leads to a private address from where it runs ([admin.md](admin.md#federation))                                                                                                                                                                                                   | `false` (public addresses only) |
| `TRUST_PROXY`                            | Proxies whose `X-Forwarded-For` the backend trusts, in Express `trust proxy` form ([Behind your own proxy](#behind-your-own-proxy))                                                                                                                                                                                                                                                                 | `loopback` (the bundled nginx)  |
| `USER_DB_CONNECTIONS_MAX`                | Most connections one backend holds to the users' databases together; an integer of at least 5, any other value logs a warning and gives the default ([Database connections and tuning](#database-connections-and-tuning))                                                                                                                                                                           | `30`                            |
| `CSP_REPORT_ONLY`                        | `true` makes the web pages' content security policy report-only, so it blocks nothing ([Architecture](#architecture)); read by the image's entrypoint when the container starts                                                                                                                                                                                                                     | `false` (enforced)              |

### Generating a Session Secret

```bash
# 24 random bytes, which base64 writes as exactly 32 characters
openssl rand -base64 24
```

Store this in your `.env` file:

```bash
SESSION_SECRET=your_generated_secret_here
```

It must be exactly 32 bytes (32 ASCII characters); the backend does not start with any other length.

The secret encrypts session tokens directly, and signup invitation links and data export links through
keys derived from it. The secret parts of the Strava and Garmin webhook addresses are derived from it as
well. Changing it therefore signs everyone out, voids the invitation and export links already handed out,
and changes the Garmin push URL, which must then be pasted again at Garmin
([admin.md](admin.md#garmin-connect-developer-program)). The Strava webhook is registered again by the
server itself ([strava.md](strava.md)).

A new secret does not stop browser push: a browser keeps getting notifications until Aurboda is opened in it. To
stop them for a user at once, use **Sign out everywhere** on the user's page
([admin.md](admin.md#signing-a-user-out)).

## Using Pre-built Images

Docker images are built and pushed to Docker Hub by GitHub Actions: `fiddur/aurboda:latest`
from `main` (releases) and `fiddur/aurboda:develop` from `develop` (every merged PR). Each
release is also tagged with its own version, `fiddur/aurboda:v1.0.<n>`, the same number as the
Android app of that release, which the image carries; see [Versions and rollback](#versions-and-rollback).

### Pull the latest image:

```bash
docker pull fiddur/aurboda:latest
```

### Run with Docker Compose (includes PostgreSQL):

```bash
# Download docker-compose.yml
curl -o docker-compose.yml https://raw.githubusercontent.com/fiddur/aurboda/main/docker-compose.yml

# Generate secure secrets
sed -i.bak "s/REPLACE_DB_PASSWORD/$(openssl rand -hex 16)/" docker-compose.yml
sed -i.bak "s|REPLACE_SESSION_SECRET|$(openssl rand -base64 24)|" docker-compose.yml
rm docker-compose.yml.bak

# Start services
docker compose up -d
```

### Updating

`fiddur/aurboda:latest` only moves when a release merges to `main`. Upgrade with
`docker compose pull && docker compose up -d`. The compose file no longer bundles Watchtower: the
original `containrrr/watchtower` speaks Docker API 1.25, which current Docker daemons reject. For
automatic updates, run the maintained fork, [`nickfedor/watchtower`](https://github.com/nicholas-fedor/watchtower),
which polls for a new `:latest` and restarts `aurboda` on it.

### Versions and rollback

Every release gets one number, `1.0.<n>`, shared by the server image and the Android app. The
[releases page](https://github.com/fiddur/aurboda/releases) lists them; each release's notes hold
the changes it brought and its APK. The number is a release counter (the commit count of the
release on `main`), not semantic versioning: a higher number is a later release, nothing more.

The running server says which version it is on its Help page (`/help`), in `GET /api/status`
(`version`) and in NodeInfo (`/.well-known/nodeinfo`). A `:develop` image reports its commit sha
instead.

To pin a release, name its tag instead of `latest` in `docker-compose.yml`:

```yaml
services:
  aurboda:
    image: fiddur/aurboda:v1.0.3600
```

and upgrade by changing the tag to a newer release and running
`docker compose pull && docker compose up -d`. A pinned tag never moves, so Watchtower leaves it
alone.

To roll back, set the tag to the previous release and run the same command. Schema changes are
expand-only (see [Overlapping deploys](#overlapping-deploys-expand-only-schema-changes)), so the
previous release runs against a database the newer one has migrated: every column it uses is
still there. Migrations are not undone, though, and the older release ignores whatever the newer
one stored only in its new columns, so back up before upgrading (see
[PostgreSQL Data](#postgresql-data)) if you may want to return to exactly where you were.

Rolling back past the release that brought renewable sessions (see
[account-recovery.md](account-recovery.md#how-long-a-session-lasts)) can sign browsers and the Android
app out: an older release reads such a session as one without an issue time, and refuses it for an
account whose sessions were ended once (a password change or reset, or **Sign out everywhere**). Sign
in again; API tokens and data are not affected.

The server carries the Android app built from its own commit, at `/api/android/aurboda.apk`, and the app
updates from the server it is signed in to ([Update channels](android-app.md#update-channels)): upgrading the
server is what brings the next app. A rollback does not take the app back. Android installs no
older version over a newer one, so a phone that already updated keeps the newer app, which is offered nothing until
the server is past that version again.

### Using existing PostgreSQL

If you have PostgreSQL running on your host machine, ensure your service account has `CREATEDB` and `SUPERUSER` privileges (required for creating user databases and enabling PostGIS):

```bash
sudo -u postgres psql -c "ALTER USER aurboda_service WITH CREATEDB SUPERUSER"
```

```yaml
services:
  aurboda:
    image: fiddur/aurboda:latest
    ports:
      - '8080:80'
    extra_hosts:
      - 'host.docker.internal:host-gateway' # Linux needs this
    environment:
      - PGHOST=host.docker.internal
      - PGPORT=5432
      - PGUSER=aurboda_service
      - PGPASSWORD=your_password
      - SESSION_SECRET=your_32_byte_secret
      - WEB_HOST=http://localhost:8080
      - API_BASE_URL=http://localhost:8080/api
    restart: unless-stopped
```

### PostgreSQL must check passwords

Aurboda keeps no passwords of its own. Each account is a PostgreSQL role, and signing in with a password
means connecting as that role. So PostgreSQL has to ask for a password on the connections Aurboda makes.
Where it lets them in without one (`trust`, or a `peer` or `cert` line that fits, in `pg_hba.conf`), Aurboda
refuses password sign-in: the login page says that password sign-in does not work on this server right now, and
the server log names the reason, at startup too. OwnTracks phones that use the account's password are refused as
well. Sessions already signed in, passkeys, sign-in providers and API tokens (also in OwnTracks) keep working.

The bundled `docker-compose.yml` needs no change. The `postgres` and `postgis` images ask for a password on
connections from other containers, but not on the Unix socket, `127.0.0.1` or `::1`. It matters when
Aurboda and PostgreSQL

- share a network, as containers of one Kubernetes pod or with `network_mode: service:postgres`,
- run directly on the same machine, with a cluster made by a plain `initdb`, or
- use `POSTGRES_HOST_AUTH_METHOD=trust`.

To fix it, first set the service account's password to the one in `PGPASSWORD`; a wrong one went unnoticed
while PostgreSQL did not ask:

```bash
docker compose exec postgres psql -U aurboda_service -d postgres -c '\password aurboda_service'
```

Then list the accounts whose password is stored in the old md5 form, as PostgreSQL 13 and older do:

```bash
docker compose exec postgres psql -U aurboda_service -d postgres -c "SELECT rolname FROM pg_authid WHERE rolpassword LIKE 'md5%'"
```

If it lists any, write `md5` in place of the last `scram-sha-256` in the next command. `md5` accepts both forms,
while `scram-sha-256` refuses the listed accounts, and Aurboda cannot connect at all when `aurboda_service` is
one of them.

Now let PostgreSQL ask on every TCP connection. The file is in the data volume, so neither a newer image nor a
changed environment variable changes it:

```bash
docker compose exec postgres sh -c 'sed -i -E "/^host[[:space:]]+(all|replication)[[:space:]]+all[[:space:]]/s/(trust|md5|scram-sha-256)$/scram-sha-256/" "$PGDATA/pg_hba.conf"'
docker compose exec postgres psql -U aurboda_service -d postgres -c 'SELECT pg_reload_conf()'
```

If you chose the wrong one, run both commands again with the other. Last, look at the result:

```bash
docker compose exec postgres psql -U aurboda_service -d postgres -c 'SELECT type, database, user_name, address, auth_method, error FROM pg_hba_file_rules'
```

Every line whose type starts with `host` should now say `scram-sha-256` or `md5`. Change one that still says
`trust` in the file by hand, and reload again. `error` has to be empty in every line: with a mistake in any of
them PostgreSQL keeps the rules it had.

Without Docker Compose, run the same `psql` commands as a superuser, and the `sed` on the file that
`SHOW hba_file` names. The `sed` of macOS needs `-i ''` in place of `-i`.

Password sign-in works again at once, without restarting Aurboda. Each account's password is the one it
last set; one that is forgotten is replaced by a [recovery link](account-recovery.md) or with
`\password <username>` in `psql`.

If others could reach the server while PostgreSQL did not ask, someone may have signed in without knowing a
password, and none of the above ends that. Go through these steps for every account, the admins' first:

1. Use **Sign out everywhere** on the user's [admin page](admin.md#signing-a-user-out). If the user cannot sign
   in with the password they know, someone may have changed it: set one with `\password <username>` as above.
2. The user signs in and checks that the email address under **Settings → Profile** is theirs, since recovery
   links go to it, and that they know every passkey and linked sign-in provider in Settings.
3. The user sets a new password under **Settings → Password**, which signs out everyone else. An account without
   a password uses **Settings → Sessions → Sign out everywhere** instead. If **Settings → Password** offers to
   remove a password the user never set, someone else has set one: replace it with `\password <username>` as
   above, and let the user remove it there, which signs out everyone else too.
4. The user looks through their API tokens and connected apps in Settings, and their Health Bridge devices under
   Data sources, which all keep working after that, and once more at what step 2 names.

An admin's account gives access to more: look through the [sign-in providers](sso.md), the
[mail server](admin.md#email-smtp) and the other admin settings, and cancel outstanding
[invitations](admin.md#invitations).

The `local` line stays as it is, so `psql` and `pg_dump` run inside the container, and the `pg_isready`
health check, need no password. Tools that connect to `127.0.0.1` do (`PGPASSWORD` or `~/.pgpass`). If
`PGHOST` is a socket directory, set it to `127.0.0.1` instead of changing the `local` line.

For a new volume, set `POSTGRES_INITDB_ARGS=--auth-host=scram-sha-256` and leave
`POSTGRES_HOST_AUTH_METHOD` unset. Both are read only when the volume is created.

## Production Deployment

### With Traefik (HTTPS)

```yaml
services:
  aurboda:
    image: fiddur/aurboda:latest
    labels:
      - 'traefik.enable=true'
      - 'traefik.http.routers.aurboda.rule=Host(`health.example.com`)'
      - 'traefik.http.routers.aurboda.tls.certresolver=letsencrypt'
      - 'traefik.http.services.aurboda.loadbalancer.server.port=80'
    environment:
      - PGHOST=postgres
      - PGUSER=${PGUSER}
      - PGPASSWORD=${PGPASSWORD}
      - SESSION_SECRET=${SESSION_SECRET}
      - WEB_HOST=https://health.example.com
      - API_BASE_URL=https://health.example.com/api
      - TRUST_PROXY=loopback,uniquelocal # see "Behind your own proxy"
    networks:
      - traefik
      - default

networks:
  traefik:
    external: true
```

### Behind your own proxy

The backend takes the client's address, which the [rate limits](admin.md#rate-limits) key on, from
`X-Forwarded-For`, but only for the hops it trusts. By default it trusts the bundled nginx alone
(`TRUST_PROXY=loopback`), which is right when clients connect to the container directly: a forged
header from a client cannot move the limit onto someone else's address.

With a reverse proxy in front of the container (Traefik, Caddy, another nginx, a tunnel), every
request reaches nginx from the proxy, so the backend sees the proxy's address for every visitor.
It then leaves the per-IP limits off and logs a warning once. To fix it:

1. Make the proxy send `X-Forwarded-For` with the client's address and drop whatever a client
   sent in that header itself. Traefik and Caddy do both by default for clients they do not
   trust; for nginx use `proxy_set_header X-Forwarded-For $remote_addr;` (not
   `$proxy_add_x_forwarded_for`, which keeps the client's own value).
2. Tell the backend to trust the proxy's address too, with `TRUST_PROXY`. It takes Express's
   [`trust proxy`](https://expressjs.com/en/guide/behind-proxies.html) forms; keep `loopback` in
   the list for the bundled nginx:

   ```yaml
   environment:
     # The proxy reaches the container over a Docker network (private addresses):
     - TRUST_PROXY=loopback,uniquelocal
     # or name the proxy's address or subnet exactly:
     # - TRUST_PROXY=loopback,172.18.0.0/16
   ```

   Trust only addresses that are your proxy. `uniquelocal` trusts every private address
   (10/8, 172.16/12, 192.168/16, fc00::/7), so a client on the same LAN could then pick its own
   address for the limits. Avoid a hop count: a number trusts that many hops whoever sent them.

A proxy that puts its own login in front of Aurboda (forward auth with Authelia, Authentik or
oauth2-proxy) has to let some requests through untouched: public share pages, sign-in, federation,
webhooks, and anything that carries an Aurboda bearer token, which is how the Android app and MCP
clients call it. [API endpoints](api-endpoints.md) lists them by audience, with path patterns and
Traefik and nginx examples. The same lists come as files nginx and Traefik load directly
(`docs/proxy/`), and `scripts/aurboda-proxy-files.sh` fetches the ones that match your version after an
upgrade.

### Health check

The image declares a `HEALTHCHECK` that fetches `/api/status` through nginx
every 10 s (60 s start period, 3 retries). The backend only starts listening
once startup is done, and `/api/status` reads the central database, so the
container turns `healthy` only when nginx, the backend and Postgres all answer.

```bash
docker inspect --format '{{.State.Health.Status}}' aurboda   # starting → healthy
```

A deploy script or proxy can wait for `healthy` before sending traffic to a new
container.

### Graceful shutdown and stop timeout

On `docker stop` (SIGTERM to the entrypoint):

1. The entrypoint forwards SIGTERM to the Node backend and waits for it.
2. The backend stops accepting connections, then in parallel lets in-flight
   requests finish (up to 3 s, after which open streams such as the live
   timeline are cut) and stops pg-boss (running jobs get up to 10 s; unfinished
   ones are failed and retried by the next instance). Then it closes its
   database pools and exits. The whole sequence is bounded at 25 s.
3. nginx quits gracefully, and the container exits with status 0.

Docker's default stop timeout is 10 s, after which it SIGKILLs the container.
Give it room for the 25 s bound:

```bash
docker run --stop-timeout 30 ...
```

or `stop_grace_period: 30s` in Compose (the bundled `docker-compose.yml` sets
it). The backend logs `Shutting down...` and `Shutdown complete in <n> ms`; a
`Process exited unexpectedly` line instead means a process died on its own.
Startup logs how many seconds after process start the central DB, pg-boss and
the HTTP listener became ready.

### Overlapping deploys: expand-only schema changes

A zero-downtime (blue/green) deploy starts the new container before stopping
the old one, so for a short while two versions run against the same databases.
Schema changes must therefore be expand-only: add tables and nullable (or
defaulted) columns, never drop or rename a column in the same release that
stops writing it. Remove the old column in a later release, once no running
version uses it.

The same holds for a new data source. A version that does not know a source
fails on every activity or note stored with it, so add the name to
`dataSourceSchema` in one release and write it from a later one.

## Building Locally

### Build the Docker image:

```bash
docker build -t aurboda .
```

An image built from source carries no Android app: `apk/` in the repository is empty, `android_app` in
`/api/status` is null, the web app links to the latest GitHub release instead, and the app is offered no updates. To carry one, put
`aurboda.apk` and `version.json` from a [release](https://github.com/fiddur/aurboda/releases) in `apk/` before the
build.

### Run locally:

```bash
docker run -d \
  --name aurboda \
  -p 8080:80 \
  -e PGHOST=host.docker.internal \
  -e PGPORT=5432 \
  -e PGUSER=aurboda_service \
  -e PGPASSWORD=your_password \
  -e SESSION_SECRET=your_32_byte_secret \
  --add-host=host.docker.internal:host-gateway \
  aurboda
```

## Volumes and Data

### PostgreSQL Data

The `postgres_data` volume persists your database. To back it up:

```bash
docker run --rm \
  -v aurboda_postgres_data:/data \
  -v $(pwd):/backup \
  alpine tar czf /backup/postgres-backup.tar.gz /data
```

### Restore from backup:

```bash
docker run --rm \
  -v aurboda_postgres_data:/data \
  -v $(pwd):/backup \
  alpine tar xzf /backup/postgres-backup.tar.gz -C /
```

### Per-user export

Each user can download their own database as a gzipped SQL dump from Settings and restore it into
another installation; see [Exporting all your data](data-export.md). The image runs the PostgreSQL 17
`pg_dump` for it, which works against the `postgis/postgis:16` server in `docker-compose.yml` and older
servers too. Its dump sets `transaction_timeout`, which a PostgreSQL 16 target does not know; the
[restore steps](data-export.md#restoring-into-another-aurboda-installation) drop that line. Against a
newer server (18+) the export answers `503` until the image's client is raised to match.

## Database connections and tuning

Each user has their own database, so the backend keeps one pool per user:

| Pool                     | Max connections         | Notes                                                                     |
| ------------------------ | ----------------------- | ------------------------------------------------------------------------- |
| Per-user pools           | 5 per user, 30 in total | Idle connections close after 30 s; the total is `USER_DB_CONNECTIONS_MAX` |
| Live timeline (`LISTEN`) | +1 per user             | Only while that user has a live timeline open                             |
| Central database pool    | 5                       | Users, settings, shared data                                              |
| pg-boss (job queue)      | 3                       |                                                                           |

The scheduled jobs visit every user every five minutes, so the total is what bounds the connections, however
many users there are. At the total, a new connection first closes the least recently used idle one of
another user. That makes 39 per running backend (30 + 5 + 3, and one admin connection), twice that while a
deploy overlaps. Live timelines come on top, and for as long as they take, password checks and
[data exports](data-export.md): 78 leaves room for them within PostgreSQL's default `max_connections=100`, and
the bundled 200 in `docker-compose.yml` leaves room to raise `USER_DB_CONNECTIONS_MAX`.

Set it lower only on a server with few users, and keep it well above how many of them are active at once.
Saving a check-in and recategorizing screen time hold one connection as a lock and do their work on others, so
if every connection is such a lock, all of them wait until one gives up after 30 s.

`connectionTimeoutMillis` (30 s) also bounds the wait for a free connection. When all 5 of a user's
connections are busy for longer than that — a slow query holding them during a large sync, say — further
queries for that user fail instead of queueing indefinitely; when all 30 are busy, any user's can. A query
that waits for one of the 30 first and for its user's pool after that can take twice as long to fail. In the
backend logs that shows up as `timeout exceeded when trying to connect` errors (and 500 responses),
followed by `all 30 user database connections are busy` in the second case.

### Postgres tuning

`docker-compose.yml` sets only `max_connections`; size the rest to the host.
Rough starting points:

- `shared_buffers` ≈ 25 % of the RAM available to Postgres
- `effective_cache_size` ≈ 50–75 % of that RAM
- `work_mem` modest, e.g. 16–32 MB — it is per sort/hash operation per
  connection, and there can be many connections
- `shm_size` on the container large enough for `shared_buffers` and parallel
  queries (Docker's default is 64 MB)

Pass them as `-c` flags on the Postgres command, e.g. for a host giving
Postgres 4 GB:

```yaml
postgres:
  image: postgis/postgis:16-3.4-alpine
  shm_size: 1g
  command: >
    postgres -c max_connections=200 -c shared_buffers=1GB -c effective_cache_size=3GB -c work_mem=16MB
```

## Troubleshooting

### Check logs:

```bash
docker compose logs -f aurboda
docker compose logs -f postgres
```

### Connect to PostgreSQL:

```bash
docker compose exec postgres psql -U aurboda_service
```

### Reset everything:

```bash
docker compose down -v  # Warning: deletes all data!
docker compose up -d
```

### Health check failed:

If the service fails to start, check that:

1. PostgreSQL is healthy: `docker compose ps`
2. Environment variables are set correctly
3. `SESSION_SECRET` is exactly 32 bytes ([Generating a Session Secret](#generating-a-session-secret))

### Process crashes:

The container monitors both nginx and the backend. If either process crashes, the container exits (logging `Process exited unexpectedly`) and will be restarted by Docker's restart policy.

## CI/CD

Docker images are built automatically by GitHub Actions:

- **Trigger**: Push to `develop` (`.github/workflows/docker.yml`) or to `main`, where
  `.github/workflows/release.yml` calls it on every release. It first calls `android.yml`, whose signed APK
  goes into the image
- **Registry**: Docker Hub
- **Image**: `fiddur/aurboda`
- **Tags**:
  - `latest` - from `main`: released state, what production runs
  - `v1.0.<n>` - from `main`: one release, never moved (the same number as the Android app it carries)
  - `develop` - from `develop`: every merged PR, for beta instances
  - `<sha>` - specific commit (both branches)

### Workflow permissions and secrets

Every workflow in `.github/workflows/` sets `permissions:` at the top level, read-only unless it writes,
and a job that writes more asks for it itself. Scripts get secrets through `env:`, never as `${{ }}` in the script
text. Checkouts leave no token behind (`persist-credentials: false`) except in the two jobs that run
`git fetch` afterwards: change detection in `ci.yml` and `release-pr.yml`.
`apps/backend/src/github-workflows.test.ts` checks the action pins, the top-level permissions and
that no script text holds a secret.

The repository secrets each workflow needs, besides the `GITHUB_TOKEN` GitHub provides:

| Workflow                                         | Secrets                                                                                             |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| `docker.yml`                                     | `DOCKERHUB_USERNAME`, `DOCKERHUB_TOKEN`, and those of `android.yml`, which it calls                 |
| `android.yml` (the `sign` job only)              | `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD` |
| `release.yml`                                    | Those of `docker.yml`, which it calls                                                               |
| `release-pr.yml`                                 | `RELEASE_PR_TOKEN`, optional: without it the release PR's checks do not start by themselves         |
| `ci.yml`, `android-emulator.yml` and `audit.yml` | None                                                                                                |

### Dependency updates

Dependabot (`.github/dependabot.yml`) opens pull requests against `develop` every week for the npm,
GitHub Actions, Gradle and Docker dependencies: one per ecosystem collecting the minor and patch
updates, and one for each major. Actions are pinned to a full commit SHA with the version as a trailing
comment (`uses: actions/checkout@<sha> # v7.0.1`), since a tag can be moved to other code; Dependabot moves
the SHA and the comment together. npm and GitHub Actions updates wait until a version is three days old.
The Gradle wrapper checks its download against `distributionSha256Sum` in
`apps/android/gradle/wrapper/gradle-wrapper.properties`, which changes with the Gradle version.
`.github/workflows/audit.yml` runs
`pnpm audit --prod --audit-level high` weekly and on demand; it is separate from `ci.yml`, so a newly
published advisory does not turn open pull requests red. Versions forced on transitive dependencies are
under `overrides` in `pnpm-workspace.yaml`, each with its reason, and the advisories the audit passes
over until their upgrade lands are under `auditConfig.ignoreGhsas` there.

The jobs that run the Android tests keep what Gradle and Robolectric download in a cache of their own,
`android-tests-<hash of the build files>`, because Maven Central refuses runners that ask too much (429).
The Android job of `ci.yml` saves it on `develop`, and every branch reads it. After a change to the build files, the last
one is used and only what is new is downloaded.

The generator behind the Kotlin models is a Java program that Dependabot does not see. Its version and
SHA-256 are in `packages/api-spec/src/openapi-generator.ts`, which downloads it, checks it on every run and
starts it. Another version changes the models.

Some packages are held at an exact version in `package.json`, and Dependabot ignores them
(`.github/dependabot.yml`). Upgrading one is its own pull request:

| Package   | Held at | Why                                                                                               |
| --------- | ------- | ------------------------------------------------------------------------------------------------- |
| `pg`      | 8.17.2  | 8.23 fails sign-in for a password with non-ASCII characters                                       |
| `pg-boss` | 12.6.0  | Later 12.x changes the job types and migrates its own schema, which overlapping deploys must plan |
| `zod`     | 4.3.6   | 4.6 changes what `z.iso.datetime()` accepts and the generated Kotlin models                       |
| `oxfmt`   | 0.41.0  | A newer formatter reformats files across the repository                                           |

### Cutting a release

Releases are `develop → main` pull requests, merged with a **merge commit**. First add the
release's section to `CHANGELOG.md` in a PR to `develop` (`## YYYY-MM-DD`, see
[the changelog](features/changelog.md)); skip it when nothing in the release is user-facing. Then:

```bash
scripts/release-pr.sh        # opens or refreshes the PR, body = What's new + merged PRs since the last release
```

(Also available as the "Release PR" workflow in the Actions tab.) The script labels the PR
`release-tryout`, which makes the release tryout routine (`tryouts/routine.md`) boot the head
image fresh and as an upgrade of the previous release's image, and post a gate review. Merging
it runs `.github/workflows/release.yml`, which gives the release its number, `v1.0.<n>`
(`scripts/release-version.sh`: the commit count of the merge commit on `main`), and on every
release, whatever it touches, builds the Android app, publishes it as the GitHub release `v1.0.<n>`, whose
notes are the release PR's What's new section and change list (`scripts/release-notes.sh`), and
then pushes `fiddur/aurboda:latest` and `fiddur/aurboda:v1.0.<n>` with that app in them. `develop` keeps feeding the
`develop` image, with its own app, and the `beta` Android pre-release.
The previous release is `main`'s tip before the release PR merges, and the upgrade leg starts
from the image that release shipped: the last image-relevant commit on the `develop` tip it
released, which `develop`'s own build already tagged `fiddur/aurboda:<sha7>`. The tryout derives
that from git, not from `:latest` (which only moves when `main` builds) and not from what
production happens to run.

## Architecture

The combined Docker image runs:

- **nginx** on port 80 - serves static web files and proxies `/api` to backend
- **Node.js backend** on port 3000 - API server, reached through nginx. It listens on every interface of the
  container, so other containers on the same Docker network can connect to it; publish only port 80

This architecture:

- Simplifies deployment to a single container
- API is not exposed outside the Docker network, only through nginx proxy
- Static assets benefit from nginx's caching and compression

The backend runs as the unprivileged `node` user (uid 1000) and nginx's workers as `nginx`; only the
entrypoint and nginx's master process are root. The image carries production dependencies only. Its
base image is pinned by digest, which Dependabot moves, and its pnpm is the version `packageManager` in
`package.json` names; `apps/backend/src/dockerfile.test.ts` checks both.

nginx sends `Referrer-Policy: same-origin` on every response, so an address never leaves the site
in a `Referer` header. The Garmin, Oura, Strava and Gravl sign-ins hand a one-time code to the data
source page in its address until the page removes it. A reverse proxy in front of the container
should keep that header (or set the same policy).

The site can be installed as an app from the browser's menu, which needs `https://`; nginx serves the
manifest for it, `/manifest.webmanifest`, as `application/manifest+json`. See
[Installing the web app](features/recipes.md#installing-the-web-app). Opening the site
[without a connection](features/offline.md) needs `https://` as well. A proxy or CDN in front of the container must
not cache `/sw.js`, `/offline-files.json` or `/index.html`, which nginx sends with `no-cache`.

nginx's access log (`/var/log/nginx/access.log` in the container) holds the client address, the time, the
method and the path, the status, the size, the user agent and the `X-Forwarded-For` header; query strings
and referers are left out, because they can carry one-time links such as an invitation or a password reset.
nginx's error log and the log of a reverse proxy in front of the container are not covered by this and
can still hold them.

Every response also carries `Content-Security-Policy: frame-ancestors 'self'` and `X-Frame-Options: SAMEORIGIN`,
so no other site can frame a page and have a click land on a button underneath, such as **Allow** on the
MCP consent page. That includes what the backend answers under `/api/`, some of which is the app's own
pages. Nothing in the app is meant to be embedded on another site. A reverse proxy should pass these
through too.

Every response also carries `X-Content-Type-Options: nosniff`, so a browser never runs or renders a
file as another type than the one it was sent with. The backend sets it as well, for requests that
reach it without this nginx.

The web app's pages (`index.html`, and the welcome, information, `/u/` and `/blog` pages the backend
renders) and `/apispec` also carry a full policy, in a second `Content-Security-Policy` header; a browser
applies both. Scripts, workers and form targets must be the site's own, and inline scripts and JavaScript
`eval` are blocked. WebAssembly is allowed, for reading ZIP archives in the
[archive import](data-import.md), and so are inline styles. Images, audio, video, frames and requests may
also go to other sites over `https`. An image with an `http:` address is not shown. A reverse proxy in front
of the container should pass both headers through.

If the policy breaks something in your browser, set `CSP_REPORT_ONLY=true` in the container's `environment:`
and recreate the container. `docker-compose.yml` passes an explicit list of variables, so a line in `.env`
alone does not reach the container:

```yaml
environment:
  - CSP_REPORT_ONLY=true
```

The full policy is then sent as `Content-Security-Policy-Report-Only`, which blocks nothing and only makes
the browser write what it would have blocked to its console. The framing headers stay enforced. Please
report what broke.
