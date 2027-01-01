<p align="center">
  <img src="apps/web/public/logo.svg" alt="Aurboda" width="200" />
</p>

<h1 align="center">Aurboda</h1>
<h3 align="center">Self-Hosted Self-Quantification Aggregator</h3>

**A self-hosted personal data warehouse for quantified self.** Aurboda unifies your health, fitness, productivity, location, and nutrition data -- from Oura, Garmin, Strava, Android Health Connect, screen-time trackers, calendars, and more -- into a single timeline and database that lives on your own server.

Think of it as **Home Assistant, but for your personal data instead of your smart home.**

Once everything is in one place, you can:

- **Explore** it visually -- a unified timeline, customizable dashboards, and maps
- **Analyze** it -- trends, correlations, and statistics across every source
- **Own** it -- standard PostgreSQL on your machine, no cloud account, no subscription
- **Ask** it anything -- connect Claude or any MCP client and query your whole life in plain language

That last part is the point: instead of "my data is scattered across ten apps," you can finally ask _"is there a link between my coffee, HRV, sleep, and headaches?"_ -- and get an answer.

> No public signup. It began as a hand-coded personal hobby project and has since grown with AI-assisted coding; self-host your own instance and take it or leave it.

### Data Sources

Aurboda's reach is the point, so here's what it ingests today:

<!-- BEGIN:data-sources -->

| Source                                                    | What it provides                                                                                                                                                                                                                                         | How                                                                                               |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| [**Android Health Connect**](docs/health-connect.md)      | Heart rate, HRV, sleep, exercise (60+ types), mindfulness/meditation sessions, menstruation, sexual activity, steps, weight, SpO2, VO2 max, calories, and more                                                                                           | Push from Android app                                                                             |
| **BLE Sensors**                                           | Real-time heart rate, HRV (Polar H10, etc.) and steps (Zwift RunPod, etc.)                                                                                                                                                                               | Live via Android app                                                                              |
| [**Phone sensors**](docs/phone-sensors.md)                | Ambient light, air pressure, temperature, humidity and sound level from the phone's own sensors                                                                                                                                                          | Recorded in the background by the Android app                                                     |
| [**Oura Ring**](docs/oura.md)                             | Sleep stages/scores, readiness, resilience, cardiovascular age, HRV, heart rate through the day, steps, activity score, SpO2, stress, workouts, meditation, tags                                                                                         | Pull (API) + Push (webhooks); export import                                                       |
| [**Garmin Connect**](docs/garmin.md)                      | Daily summary, HR, HRV, sleep, stress, body battery, activities, strength sets, SpO2, respiration, training readiness; with a Personal API key also weight and body composition, hydration, fitness age, heart rate zones, nutrition and menstrual cycle | Pull (login session and/or Personal API key); Connect with Garmin (OAuth) for push; export import |
| [**Strava**](docs/strava.md)                              | Activities with per-second heart rate, GPS routes, cadence, and power                                                                                                                                                                                    | Pull (API) + Push (webhooks); archive import                                                      |
| [**Google (Fit and Health)**](docs/data-import.md#google) | Fitbit history (heart rate, steps, sleep, exercises, GPS) and Google Fit sessions, heart rate and locations                                                                                                                                              | Archive import (Google Takeout)                                                                   |
| [**Polar Flow**](docs/data-import.md#polar-flow)          | Training sessions (heart rate, speed, cadence, elevation, GPS routes), daily steps, sleep, weight and fitness-test VO2max                                                                                                                                | Archive import (Polar Flow data export)                                                           |
| [**Apple Health**](docs/data-import.md#apple-health)      | iPhone and Apple Watch history: heart rate, HRV, steps, distance, body measurements, blood pressure, SpO2, sleep stages, workouts with routes, mindful sessions                                                                                          | Archive import (the Health app export)                                                            |
| [**Health Bridge**](docs/health-bridge.md)                | iPhone and Apple Watch data, continuously: heart rate, HRV, SpO2, steps, distance, body measurements, blood pressure, wrist temperature, walking metrics, sound exposure, stand and exercise time, sleep stages, workouts                                | Push (the Health Bridge iPhone app)                                                               |
| [**Withings**](docs/withings.md)                          | Weight and body composition, blood pressure, heart rate, SpO2, temperature, VO2 max; from the export also sleep with stage durations, daily steps and distance                                                                                           | Pull (API) + Push (notifications); export import                                                  |
| [**Zero**](docs/data-import.md#zero)                      | Fasts with exact start and end, and the fasting goal                                                                                                                                                                                                     | Archive import (Zero data export)                                                                 |
| [**Activity files**](docs/data-import.md#activity-files)  | Workouts from any device or app (Suunto, Coros, Wahoo, Zwift, bike computers): heart rate, cadence, power, speed, elevation, GPS routes                                                                                                                  | Archive import of FIT, GPX and TCX files (gzipped or in ZIPs)                                     |
| [**Dropbox (activity files)**](docs/dropbox.md)           | Workouts from the FIT, GPX and TCX files apps save to Dropbox (Wahoo, among others): heart rate, cadence, power, speed, elevation, GPS routes                                                                                                            | Pull (Dropbox API, one chosen folder)                                                             |
| [**Wahoo**](docs/wahoo.md)                                | Workouts recorded with Wahoo devices and apps, from their FIT files: heart rate, cadence, power, speed, elevation, GPS routes                                                                                                                            | Pull (Wahoo Cloud API) + Push (webhooks)                                                          |
| [**Gravl**](docs/gravl.md)                                | Strength workouts with per-set exercise, weight, reps, RPE and set type                                                                                                                                                                                  | Pull (API) + on Health Connect arrival                                                            |
| [**OwnTracks**](docs/owntracks.md)                        | GPS locations, geofences, place visits                                                                                                                                                                                                                   | Push (HTTP mode)                                                                                  |
| [**Home Assistant**](docs/home-assistant.md)              | GPS locations and zones from the Home Assistant companion app, place visits                                                                                                                                                                              | Pull (API)                                                                                        |
| [**Weather (Open-Meteo)**](docs/open-meteo.md)            | Hourly weather (condition, temperature, precipitation, wind) where you were                                                                                                                                                                              | Pull (API), from your rounded location history                                                    |
| [**RescueTime**](docs/rescuetime.md)                      | App/website usage, productivity scores, categories                                                                                                                                                                                                       | Pull (API)                                                                                        |
| [**ActivityWatch**](docs/activitywatch.md)                | App/window usage per device (desktop and Android)                                                                                                                                                                                                        | Push (agent script)                                                                               |
| [**Last.fm**](docs/lastfm.md)                             | Music scrobbles with auto-generated tags from configurable rules                                                                                                                                                                                         | Push from scrobbler apps (ListenBrainz or Last.fm protocol); Pull (API)                           |
| [**Media players (MPRIS)**](docs/media.md)                | Video, music and podcast plays with URL, played time and track length (Linux desktop)                                                                                                                                                                    | Push (logger script)                                                                              |
| [**Calendars (ICS)**](docs/calendars.md)                  | Calendar events imported as tags (Google Calendar, Outlook, iCloud, Nextcloud, etc.)                                                                                                                                                                     | Pull (ICS fetch)                                                                                  |
| [**Nextcloud**](docs/nextcloud.md)                        | Calendar events imported as tags, from the calendars you choose; birthdays and anniversaries of the contacts you choose; workouts from the FIT, GPX and TCX files in a folder you choose                                                                 | Pull (CalDAV, CardDAV, WebDAV)                                                                    |
| [**Cronometer**](docs/features/meals.md#cronometer)       | Meals with their macros and ~50 micronutrients, and the days logged completely                                                                                                                                                                           | CSV import (Import history tab, REST or MCP)                                                      |
| [**Livsmedelsverket**](docs/livsmedelsverket.md)          | Canonical food library: 2,500+ Swedish foods with macros + micros (per 100 g)                                                                                                                                                                            | One-shot bulk import (UI button)                                                                  |
| [**Open Food Facts**](docs/openfoodfacts.md)              | Branded products by barcode (EAN/UPC): name, brand and nutrients per 100 g                                                                                                                                                                               | On demand per barcode, cached 90 days                                                             |
| [**Check-ins**](docs/features/check-ins.md)               | Answers to your own check-in forms (scales, numbers, yes/no, choices) logged as metrics or activities (e.g. medication, supplements)                                                                                                                     | Web UI, REST API, or MCP; scheduled forms notify when due                                         |
| [**Tests**](docs/features/tests.md)                       | Reaction time (median, lapses, false starts) and memory span from Aurboda’s own built-in tests                                                                                                                                                           | Web UI (also in the Android app)                                                                  |
| **Manual Entry**                                          | Any metric, tag, activity, meal, or note                                                                                                                                                                                                                 | Web UI, REST API, or MCP                                                                          |

<!-- END:data-sources -->

See [docs/data-sources.md](docs/data-sources.md) for setup overview.

### What you can do

Everything above feeds a common data model, so every feature works across every source:

- **Explore** -- [timeline](docs/features/timeline.md), [dashboards](docs/features/dashboard.md), [maps of where you've been](docs/features/places.md), and full-resolution [activity tracks, routes and segments](docs/features/routes-and-segments.md)
- **Analyze** -- [trends with EMA smoothing](docs/features/trends.md), [correlations](docs/features/correlations.md) (Pearson, chi-squared, relative risk), and [goals](docs/features/goals.md)
- **Track health** -- [sleep](docs/features/sleep.md), [HR zones](docs/features/hr-zones.md), [training load](docs/features/training-load.md), [lab results](docs/features/lab-reports.md) (with a [metric catalogue](docs/features/metric-catalog.md) of lab values and body measurements, converting units), and [active-calorie computation](docs/features/calories.md)
- **Organize life** -- [activities](docs/features/activity-types.md) (with [timers](docs/features/activity-timers.md) to start and stop, [strength session logging](docs/features/strength-logging.md), [strength plans](docs/features/strength-plans.md), a [strength score](docs/features/strength-score.md) and [muscle recovery](docs/features/muscle-recovery.md)), [meals & nutrition](docs/features/meals.md), places, [every kind of measurement](docs/features/metric-types.md), [screen time](docs/features/screentime-categories.md), [people](docs/features/people.md) in your life with their important dates, and [comments](docs/features/comments.md) on anything, which make up a [journal](docs/features/journal.md)
- **Automate** -- [deduction rules](docs/features/deduction-rules.md) that create activities from your data, plus custom activity types
- **Share** -- read-only [public dashboards and federated challenges](docs/features/sharing.md) across Aurboda instances, plus a [federated activity feed](docs/features/feed.md) followable from Mastodon
- **Stay informed** -- [notifications](docs/features/notifications.md) under a 🛎 bell, with per-type in-app and push switches, and your own recurring [reminders](docs/features/reminders.md)
- **Check in** -- your own [check-in forms](docs/features/check-ins.md), answers logged as metrics, with schedules that notify when due
- **Test yourself** -- built-in [reaction time and memory span tests](docs/features/tests.md) whose results become metrics
- **Make it yours** -- [choose which pages show in the menu](docs/features/menu.md), so the menu holds only what you use
- **Without a connection** -- the app opens and [shows what it loaded before](docs/features/offline.md) when the server cannot be reached
- **AI access** -- full query access from Claude or any [MCP](docs/mcp-server.md) client (60+ tools)

Each links to detailed docs, and the sections below walk through the highlights with screenshots.

### Your data, your server

For the self-hosting crowd, the appeal is ownership:

- Your data stays on your machine -- no cloud account, no third party.
- No subscription, ever.
- Stored in **standard PostgreSQL** you can query directly.
- [Export all your data](docs/data-export.md) as a PostgreSQL dump you can restore into your own install.
- **Docker deployment** in minutes (see [Quick Start](#quick-start-docker)).
- Open **REST API** and **MCP** -- nothing is locked in.
- [Passkey / WebAuthn login](docs/passkeys.md) for web and Android.
- [Single sign-on](docs/sso.md) with Google, Microsoft, GitLab, Keycloak, Authentik or any OpenID Connect provider the admin adds (web).
- [Email verification and account recovery](docs/account-recovery.md): reset a password or recover a lost passkey by an emailed link, once the admin sets up SMTP.
- [Server administration](docs/admin.md): admins, signup mode, per-user usage counters and account deletion.
- [Kept out of search engines](docs/search-engines.md): a `robots.txt` allow list and `noindex` on everything but the project site's own information pages.

---

## Timeline

See your entire day at a glance. The timeline overlays activities, tags, metrics, screen time, music, and location on a single interactive view. Hover over any item for details -- exercise sets and reps, sleep scores and stages, what music was playing, where you were.

<p align="center">
  <img src="apps/web/public/screenshots/timeline-detail.jpg" alt="Timeline with strength training details, heart rate, and location" width="800" />
</p>

<p align="center">
  <img src="apps/web/public/screenshots/timeline-sleep.jpg" alt="Timeline showing sleep details with Oura scores, efficiency, and multi-day view" width="800" />
</p>

The timeline is fully responsive and works on mobile browsers too:

<p align="center">
  <img src="apps/web/public/screenshots/timeline-mobile.jpg" alt="Timeline on mobile" width="300" />
</p>

More in the [Timeline docs](docs/features/timeline.md).

## Dashboard

Your home page is a customizable grid of widgets -- metric cards, sparklines, trend arrows, goal progress, and charts -- organized into sections you can rearrange, add to, or remove. Dashboards can also be published read-only under your public profile (see [Sharing & Challenges](#sharing--challenges)); the one below is a public example.

<p align="center">
  <img src="apps/web/public/screenshots/dashboard.png" alt="A dashboard with strength-training, running, VO2 max, and weekly sleep-score charts" width="800" />
</p>

More in the [Dashboard docs](docs/features/dashboard.md).

## HR Zones & Fitness Tracking

Track time spent in each heart rate zone across all your exercises. Set weekly goals for Zone 2 cardio and Zone 5 high-intensity work based on exercise science recommendations (Huberman/Galpin protocols).

<p align="center">
  <img src="apps/web/public/screenshots/hr-zones.jpg" alt="HR zone minutes breakdown" width="350" />
  &nbsp;&nbsp;&nbsp;&nbsp;
  <img src="apps/web/public/screenshots/widget-zones.jpg" alt="Android home screen widget for HR zones" width="350" />
</p>

The Android app includes a home screen widget so you can see your weekly zone progress without opening the app.

More in the [HR Zones docs](docs/features/hr-zones.md).

## Trends (EMA)

Track any metric or tag frequency over time with Exponential Moving Average smoothing. Configurable half-life (7/15/30 days) and display periods (daily, weekly, monthly).

<p align="center">
  <img src="apps/web/public/screenshots/trends.jpg" alt="Trend cards showing painkillers, coffee, weight, and custom metrics over time" width="800" />
</p>

More in the [Trends docs](docs/features/trends.md).

## Meals & Nutrition

Log food fast and see how your intake stacks up over time. The day view gives you configurable meal slots (Breakfast, Lunch, Snack, Dinner) with one-tap quick-log chips for your frequent foods, per-item sensitivity/allergen flags, and a running day total for calories and every micronutrient.

<p align="center">
  <img src="apps/web/public/screenshots/meals-day.png" alt="Meals day view with meal slots, quick-log food chips, and per-day nutrient totals" width="800" />
</p>

The **Overview** tab turns your log into a nutrient report. Average intake over **1, 7, 30, and 90 days** is shown side by side, each value plotted against its recommended min/max range (NNR2023 defaults, with per-user overrides). An energy-balance row compares average calories eaten against calories burned (from Garmin / Health Connect), so surplus or deficit is visible at a glance. Averaging ignores days with no meal data, so a sparse log isn't dragged toward zero.

<p align="center">
  <img src="apps/web/public/screenshots/meals-overview.png" alt="Nutrient overview report with 1/7/30/90-day average columns, reference-range bars, and energy balance" width="800" />
</p>

Import full macros and ~50 micronutrients from a Cronometer CSV export, pull meals from Oura, or build your own food library with composite recipes and custom portion units.

More in the [Meals & Nutrition docs](docs/features/meals.md).

## Places & Location History

Visualize your daily movements on a map. Aurboda detects frequently visited locations, lets you name them, and tracks visit durations. Powered by OwnTracks and PostGIS.

<p align="center">
  <img src="apps/web/public/screenshots/places.jpg" alt="Places view with location timeline and map" width="800" />
</p>

More in the [Places docs](docs/features/places.md).

## AI-Ready via MCP

Connect Claude or other MCP-compatible AI assistants to your self-hosted instance. The AI can query your health data, find correlations, and generate personalized insights. When you connect it, you choose whether it may change your data too, or only read it.

<p align="center">
  <img src="apps/web/public/screenshots/ai-insights.jpg" alt="AI-generated health insights analyzing sleep-exercise correlation" width="400" />
  &nbsp;&nbsp;&nbsp;&nbsp;
  <img src="apps/web/public/screenshots/ai-chat.png" alt="AI chat conversation about health data" width="400" />
</p>

Example queries an AI can answer:

- "How was my sleep quality this week compared to last week?"
- "What's the correlation between my exercise and sleep scores?"
- "Show me days where I hit my Zone 2 cardio goals"
- "What's the probability of a headache the day after poor sleep?"

More in the [MCP server docs](docs/mcp-server.md). A script uses an API token, which can be limited to reading
or to changing chosen areas: see [API
tokens](docs/mcp-server.md#bearer-token-for-claude-desktop--api-clients). Other apps can sign people in with
their Aurboda account: see [Signing in with Aurboda](docs/mastodon-api.md).

## Correlation Analysis

Go beyond simple charts. Aurboda computes statistical correlations between any combination of activities, tags, metrics, and productivity data. Includes Pearson correlation coefficients, chi-squared significance testing, relative risk ratios, and configurable lag windows (12h to 7 days).

Examples: Does evening exercise affect your sleep score? Does coffee intake correlate with HRV? What's the probability of a headache after a bad night?

More in the [Correlation docs](docs/features/correlations.md).

## Sharing & Challenges

Publish read-only **shared dashboards** (like the one above) under your own public namespace (`/u/:username/:slug`), so anyone can view a curated set of charts without signing in. **Challenges** build on the same foundation: host a cumulative-metric or activity competition over a date span, let others join -- even from a different Aurboda instance -- and watch a live race chart and leaderboard of everyone's running total.

<p align="center">
  <img src="apps/web/public/screenshots/challenge.png" alt="Federated step challenge with a cumulative race chart, cross-instance join, and leaderboard" width="800" />
</p>

More in the [Sharing](docs/features/sharing.md) and [Challenges](docs/features/challenges.md) docs.

## Federated Activity Feed

Publish an activity -- a run, a night's sleep, a meditation -- to your **ActivityPub** feed, choosing **per post exactly which data leaves the instance**: which scalar summaries (duration, distance, avg/max HR, HR zones, calories), whether to opt into sharing the full high-resolution series, and the audience (public / unlisted / followers-only). Each user is a fediverse actor, so anyone on Mastodon can search `@you@your-host`, **Follow**, and see your posts; editing or unsharing federates an `Update` or `Delete`. Share from any activity's detail page and manage everything on the **Feed** page.

More in the [Federated Feed docs](docs/features/feed.md).

## Android App

The companion Android app syncs data from Health Connect (40+ record types including heart rate, HRV, sleep, exercise, steps, weight, SpO2, and more). It also connects to BLE heart rate monitors (Polar H10, etc.) and step sensors (Zwift RunPod, etc.) for real-time tracking.

<p align="center">
  <img src="apps/web/public/screenshots/app.jpg" alt="Android app with HR zone tracking" width="250" />
  &nbsp;&nbsp;
  <img src="apps/web/public/screenshots/app-live.png" alt="Live BLE sensor screen" width="250" />
  &nbsp;&nbsp;
  <img src="apps/web/public/screenshots/widget.jpg" alt="Android home screen widget" width="250" />
</p>

Download the APK from your own server, at `/api/android/aurboda.apk` (linked on its welcome page), or from the
[latest release](https://github.com/fiddur/aurboda/releases/latest). The app then updates itself from the server
you sign in to. More in the [Android app](docs/android-app.md) and
[Health Connect](docs/health-connect.md) docs.

---

## Quick Start (Docker)

```bash
# Download docker-compose.yml
curl -o docker-compose.yml https://raw.githubusercontent.com/fiddur/aurboda/main/docker-compose.yml

# Generate secure secrets (openssl ships with Git on Windows, standard on macOS/Linux)
sed -i.bak "s/REPLACE_DB_PASSWORD/$(openssl rand -hex 16)/" docker-compose.yml
sed -i.bak "s|REPLACE_SESSION_SECRET|$(openssl rand -base64 24)|" docker-compose.yml
rm docker-compose.yml.bak

# Start services
docker compose up -d
```

This starts:

- **aurboda** (web + API) on port 8080
- **PostgreSQL** with PostGIS

### Creating Your User

Navigate to http://localhost:8080 and create your account through the web interface. **The first account created on a fresh instance is automatically granted admin rights** -- it's the account you'll use to invite others, configure shared integrations (Oura, Strava, etc.), and manage signup mode.

After creating your user, switch signup to `invite_only` or `closed` from the in-app admin settings to disallow other signups. `ALLOW_SIGNUP=false` only starts a fresh install closed; once the instance has started, the admin setting decides and the variable is ignored.

To give your instance a blog, choose its users and hashtags under **Official Feed** in the admin settings: their public posts with one of those tags (all their public posts when no tags are set) are listed at `/blog`, linked from the front page and footer, with an Atom feed. See [Official feed](docs/features/feed.md#official-feed).

### Environment Variables

| Variable          | Description                                                                                | Default  |
| ----------------- | ------------------------------------------------------------------------------------------ | -------- |
| `SESSION_SECRET`  | Secret for session tokens, exactly 32 bytes                                                | Required |
| `PGPASSWORD`      | PostgreSQL password                                                                        | Required |
| `ALLOW_SIGNUP`    | Initial signup mode of a fresh install (`false` = closed); ignored afterwards              | `true`   |
| `CSP_REPORT_ONLY` | `true` makes the pages' [content security policy](docs/docker.md#architecture) report-only | `false`  |

### Port Configuration

To change default port, modify `"8080:80"` to `"YOUR_PORT:80"` in docker-compose.yml.

### Updating

`:latest` is the released state, built from `main` on each release. To upgrade:

```bash
docker compose pull && docker compose up -d
```

Each release is also tagged `:v1.0.<n>`, the same number as the Android app of that release, and
listed with its changes and APK on the [releases page](https://github.com/fiddur/aurboda/releases).
Name that tag instead of `:latest` to pin a release, and the previous one to roll back. For
automatic updates, pinning and rolling back, see [Updating](docs/docker.md#updating) and
[Versions and rollback](docs/docker.md#versions-and-rollback) in the Docker guide.

### Development Builds

`:latest` is built from `main` on each release. Replace it with `:develop` in
docker-compose.yml to follow every merged PR instead (what the beta channel runs).

---

## API Documentation

Interactive API documentation is available at https://aurboda.net/apispec (the released version, from `main`).
The viewer script (Scalar) is bundled in the image, so the page loads nothing from a CDN.

[API endpoints](docs/api-endpoints.md) lists who calls each endpoint, for running Aurboda behind a
forward-auth proxy.

String input to the REST API and the MCP tools is trimmed of surrounding whitespace, except passwords,
patterns and markdown; see [Input conventions](docs/mcp-server.md#input-conventions).

---

## Development

```bash
pnpm install
pnpm fix    # Lint fixes, then format
pnpm check  # Format check, TypeScript checks and lint
```

The web app's colours are tokens on `:root`; see [docs/web-theme.md](docs/web-theme.md).

Backend requires PostgreSQL with PostGIS. Configure connection in `.env`:

```
PGHOST=localhost
PGPORT=5432
PGUSER=aurboda_service
PGPASSWORD=your_password
SESSION_SECRET=your_32_byte_secret
```

PostgreSQL has to ask for passwords on that connection, also from localhost, or password sign-in is refused: see
[PostgreSQL must check passwords](docs/docker.md#postgresql-must-check-passwords).

The data export (Settings → Export all data) runs `pg_dump`, so it needs a PostgreSQL client on `PATH` at
least as new as the database server (e.g. `postgresql-client-16`).

---

## About the Name

In Norse mythology, Aurboda (pronounced "owr-BO-tha", using a hard D in "aurboda") is a mountain jotunn associated with strength and vitality. Her name means "gravel-offerer" or "gold-offerer", reflecting her role as a gatherer and provider.

This project embodies that spirit: gathering scattered health data into a unified foundation for understanding your wellbeing.

---

## Community

Questions, ideas and feedback go in [GitHub Discussions](https://github.com/fiddur/aurboda/discussions); bugs go in [Issues](https://github.com/fiddur/aurboda/issues); the app's **Help & support** page (`/help`) collects these pointers for users.

Found a security problem? Please report it privately: see [SECURITY.md](SECURITY.md).

## Contact

Questions or want access? Contact me on [reddit](https://www.reddit.com/user/fiddur/).
