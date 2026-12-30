/**
 * Data source catalog.
 *
 * Single source of truth for the list of data sources Aurboda ingests. Rendered
 * by the web landing page and used to generate the data-source tables in
 * `README.md` and `docs/data-sources.md` (via `pnpm generate:docs`), so the
 * three surfaces cannot drift apart.
 *
 * When adding or changing a data source, edit this list and run
 * `pnpm --filter @aurboda/api-spec generate:docs`.
 */

export interface DataSourceInfo {
  /** Display name, e.g. "Oura Ring". */
  name: string
  /** External homepage, linked from the source name on the web landing page. */
  homepage?: string
  /** Docs page slug under `docs/`, e.g. "oura.md". Linked from the name in README/docs. */
  doc?: string
  /** Short "what it provides" summary. */
  provides: string
  /** Short "how it syncs" summary. */
  how: string
  /** What the server admin must configure (docs table only). Defaults to "None". */
  adminSetup?: string
  /** What each user must do to connect (docs table only). */
  userSetup?: string
}

export const dataSources: DataSourceInfo[] = [
  {
    name: 'Android Health Connect',
    doc: 'health-connect.md',
    provides:
      'Heart rate, HRV, sleep, exercise (60+ types), mindfulness/meditation sessions, menstruation, sexual activity, steps, weight, SpO2, VO2 max, calories, and more',
    how: 'Push from Android app',
    adminSetup: 'None',
    userSetup: 'Install Android app',
  },
  {
    name: 'BLE Sensors',
    provides: 'Real-time heart rate, HRV (Polar H10, etc.) and steps (Zwift RunPod, etc.)',
    how: 'Live via Android app',
    adminSetup: 'None',
    userSetup: 'Pair sensor in Android app',
  },
  {
    name: 'Phone sensors',
    doc: 'phone-sensors.md',
    provides:
      "Ambient light, air pressure, temperature, humidity and sound level from the phone's own sensors",
    how: 'Recorded in the background by the Android app',
    adminSetup: 'None',
    userSetup: 'Turn on in the Android app, under Sync',
  },
  {
    name: 'Oura Ring',
    homepage: 'https://ouraring.com/',
    doc: 'oura.md',
    provides:
      'Sleep stages/scores, readiness, resilience, cardiovascular age, HRV, heart rate through the day, steps, activity score, SpO2, stress, workouts, meditation, tags',
    how: 'Pull (API) + Push (webhooks); export import',
    adminSetup: 'OAuth credentials (env vars)',
    userSetup: 'OAuth connect, or the data export from the Oura membership hub',
  },
  {
    name: 'Garmin Connect',
    homepage: 'https://connect.garmin.com/',
    doc: 'garmin.md',
    provides:
      'Daily summary, HR, HRV, sleep, stress, body battery, activities, strength sets, SpO2, respiration, training readiness; with a Personal API key also weight and body composition, hydration, fitness age, heart rate zones, nutrition and menstrual cycle',
    how: 'Pull (login session and/or Personal API key); Connect with Garmin (OAuth) for push; export import',
    adminSetup:
      'None; Developer Program credentials for Connect with Garmin (Personal API keys can be turned off)',
    userSetup: 'Connect with Garmin, Garmin credentials, a Personal API key, or any combination',
  },
  {
    name: 'Strava',
    homepage: 'https://www.strava.com/',
    doc: 'strava.md',
    provides: 'Activities with per-second heart rate, GPS routes, cadence, and power',
    how: 'Pull (API) + Push (webhooks); archive import',
    adminSetup: 'OAuth credentials (admin)',
    userSetup: 'OAuth connect',
  },
  {
    name: 'Google (Fit and Health)',
    homepage: 'https://takeout.google.com/',
    doc: 'data-import.md#google',
    provides:
      'Fitbit history (heart rate, steps, sleep, exercises, GPS) and Google Fit sessions, heart rate and locations',
    how: 'Archive import (Google Takeout)',
    adminSetup: 'None',
    userSetup: 'Export from Google Takeout',
  },
  {
    name: 'Polar Flow',
    homepage: 'https://account.polar.com/',
    doc: 'data-import.md#polar-flow',
    provides:
      'Training sessions (heart rate, speed, cadence, elevation, GPS routes), daily steps, sleep, weight and fitness-test VO2max',
    how: 'Archive import (Polar Flow data export)',
    adminSetup: 'None',
    userSetup: 'Download your data at account.polar.com',
  },
  {
    name: 'Apple Health',
    homepage: 'https://www.apple.com/health/',
    doc: 'data-import.md#apple-health',
    provides:
      'iPhone and Apple Watch history: heart rate, HRV, steps, distance, body measurements, blood pressure, SpO2, sleep stages, workouts with routes, mindful sessions',
    how: 'Archive import (the Health app export)',
    adminSetup: 'None',
    userSetup: 'Export All Health Data in the Health app',
  },
  {
    name: 'Health Bridge',
    homepage: 'https://apps.apple.com/us/app/health-bridge-for-ai/id6786152806',
    doc: 'health-bridge.md',
    provides:
      'iPhone and Apple Watch data, continuously: heart rate, HRV, SpO2, steps, distance, body measurements, blood pressure, wrist temperature, walking metrics, sound exposure, stand and exercise time, sleep stages, workouts',
    how: 'Push (the Health Bridge iPhone app)',
    adminSetup: 'None',
    userSetup: 'Pair the app from Data sources',
  },
  {
    name: 'Withings',
    homepage: 'https://www.withings.com/',
    doc: 'withings.md',
    provides:
      'Weight and body composition, blood pressure, heart rate, SpO2, temperature, VO2 max; from the export also sleep with stage durations, daily steps and distance',
    how: 'Pull (API) + Push (notifications); export import',
    adminSetup: 'OAuth credentials (Admin Settings)',
    userSetup: 'OAuth connect, or download your data in the Withings app',
  },
  {
    name: 'Zero',
    homepage: 'https://zerolongevity.com/',
    doc: 'data-import.md#zero',
    provides: 'Fasts with exact start and end, and the fasting goal',
    how: 'Archive import (Zero data export)',
    adminSetup: 'None',
    userSetup: 'Request your data export from Zero',
  },
  {
    name: 'Activity files',
    doc: 'data-import.md#activity-files',
    provides:
      'Workouts from any device or app (Suunto, Coros, Wahoo, Zwift, bike computers): heart rate, cadence, power, speed, elevation, GPS routes',
    how: 'Archive import of FIT, GPX and TCX files (gzipped or in ZIPs)',
    adminSetup: 'None',
    userSetup: 'Export the files from the device or app',
  },
  {
    name: 'Dropbox (activity files)',
    homepage: 'https://www.dropbox.com/',
    doc: 'dropbox.md',
    provides:
      'Workouts from the FIT, GPX and TCX files apps save to Dropbox (Wahoo, among others): heart rate, cadence, power, speed, elevation, GPS routes',
    how: 'Pull (Dropbox API, one chosen folder)',
    adminSetup: 'Dropbox app key and secret (admin setting)',
    userSetup: 'OAuth connect, choose the folder',
  },
  {
    name: 'Wahoo',
    homepage: 'https://www.wahoofitness.com/',
    doc: 'wahoo.md',
    provides:
      'Workouts recorded with Wahoo devices and apps, from their FIT files: heart rate, cadence, power, speed, elevation, GPS routes',
    how: 'Pull (Wahoo Cloud API) + Push (webhooks)',
    adminSetup: 'Wahoo client ID and secret (admin setting)',
    userSetup: 'OAuth connect',
  },
  {
    name: 'Gravl',
    homepage: 'https://gravl.ai/',
    doc: 'gravl.md',
    provides: 'Strength workouts with per-set exercise, weight, reps, RPE and set type',
    how: 'Pull (API) + on Health Connect arrival',
    adminSetup: 'Optional OAuth app (admin setting)',
    userSetup: 'Personal token, or OAuth connect when configured',
  },
  {
    name: 'OwnTracks',
    homepage: 'https://owntracks.org/',
    doc: 'owntracks.md',
    provides: 'GPS locations, geofences, place visits',
    how: 'Push (HTTP mode)',
    adminSetup: 'None',
    userSetup: 'OwnTracks app config',
  },
  {
    name: 'Home Assistant',
    homepage: 'https://www.home-assistant.io/',
    doc: 'home-assistant.md',
    provides: 'GPS locations and zones from the Home Assistant companion app, place visits',
    how: 'Pull (API)',
    adminSetup: 'None',
    userSetup: 'Home Assistant URL, long-lived token, tracker entity',
  },
  {
    name: 'Weather (Open-Meteo)',
    homepage: 'https://open-meteo.com/',
    doc: 'open-meteo.md',
    provides: 'Hourly weather (condition, temperature, precipitation, wind) where you were',
    how: 'Pull (API), from your rounded location history',
    adminSetup: 'None',
    userSetup: 'Turn on weather',
  },
  {
    name: 'RescueTime',
    homepage: 'https://www.rescuetime.com/',
    doc: 'rescuetime.md',
    provides: 'App/website usage, productivity scores, categories',
    how: 'Pull (API)',
    adminSetup: 'None',
    userSetup: 'API key',
  },
  {
    name: 'ActivityWatch',
    homepage: 'https://activitywatch.net/',
    doc: 'activitywatch.md',
    provides: 'App/window usage per device (desktop and Android)',
    how: 'Push (agent script)',
    adminSetup: 'None',
    userSetup: 'Install AW + push agent or enable in Aurboda Android app',
  },
  {
    name: 'Last.fm',
    homepage: 'https://www.last.fm/',
    doc: 'lastfm.md',
    provides: 'Music scrobbles with auto-generated tags from configurable rules',
    how: 'Push from scrobbler apps (ListenBrainz or Last.fm protocol); Pull (API)',
    adminSetup: 'None to receive; API key (admin setting) to pull',
    userSetup: 'API token in the scrobbler app, or Last.fm username',
  },
  {
    name: 'Media players (MPRIS)',
    doc: 'media.md',
    provides: 'Video, music and podcast plays with URL, played time and track length (Linux desktop)',
    how: 'Push (logger script)',
    adminSetup: 'None',
    userSetup: 'Run the MPRIS logger + push script',
  },
  {
    name: 'Calendars (ICS)',
    doc: 'calendars.md',
    provides: 'Calendar events imported as tags (Google Calendar, Outlook, iCloud, Nextcloud, etc.)',
    how: 'Pull (ICS fetch)',
    adminSetup: 'None',
    userSetup: 'ICS URL(s)',
  },
  {
    name: 'Nextcloud',
    homepage: 'https://nextcloud.com/',
    doc: 'nextcloud.md',
    provides:
      'Calendar events imported as tags, from the calendars you choose; birthdays and anniversaries of the contacts you choose; workouts from the FIT, GPX and TCX files in a folder you choose',
    how: 'Pull (CalDAV, CardDAV, WebDAV)',
    adminSetup: 'None',
    userSetup: 'Sign in at your Nextcloud, choose the calendars, contacts and folder',
  },
  {
    name: 'Cronometer',
    homepage: 'https://cronometer.com/',
    doc: 'features/meals.md#cronometer',
    provides: 'Meals with their macros and ~50 micronutrients, and the days logged completely',
    how: 'CSV import (Import history tab, REST or MCP)',
    adminSetup: 'None',
    userSetup: 'Export the CSV from Cronometer and import it under Data sources → Import history',
  },
  {
    name: 'Livsmedelsverket',
    doc: 'livsmedelsverket.md',
    provides: 'Canonical food library: 2,500+ Swedish foods with macros + micros (per 100 g)',
    how: 'One-shot bulk import (UI button)',
    adminSetup: 'None',
    userSetup: 'Click "Import from Livsmedelsverket" on /food-items',
  },
  {
    name: 'Open Food Facts',
    homepage: 'https://world.openfoodfacts.org/',
    doc: 'openfoodfacts.md',
    provides: 'Branded products by barcode (EAN/UPC): name, brand and nutrients per 100 g',
    how: 'On demand per barcode, cached 90 days',
    adminSetup: 'None',
    userSetup: 'Type or paste a barcode on /food-items or in a meal',
  },
  {
    name: 'Check-ins',
    doc: 'features/check-ins.md',
    provides:
      'Answers to your own check-in forms (scales, numbers, yes/no, choices) logged as metrics or activities (e.g. medication, supplements)',
    how: 'Web UI, REST API, or MCP; scheduled forms notify when due',
    adminSetup: 'None',
    userSetup: 'Build a form or copy a template',
  },
  {
    name: 'Tests',
    doc: 'features/tests.md',
    provides:
      'Reaction time (median, lapses, false starts) and memory span from Aurboda’s own built-in tests',
    how: 'Web UI (also in the Android app)',
    adminSetup: 'None',
    userSetup: 'Take a test under Log → Tests',
  },
  {
    name: 'Manual Entry',
    provides: 'Any metric, tag, activity, meal, or note',
    how: 'Web UI, REST API, or MCP',
    adminSetup: 'None',
    userSetup: '—',
  },
]
