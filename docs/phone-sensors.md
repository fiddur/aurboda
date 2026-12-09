# Phone sensors

The Android app can record what the phone's own environment sensors measure, in the background, and
send the readings to the server as ordinary metrics, so they chart and correlate like any other
metric (light or air pressure against sleep, say). It is **off by default** and set per phone.

## Data Synced

One reading per enabled sensor per interval, stored in `time_series` with
`source = 'phone_sensors'`:

| Metric                | Unit  | Android sensor             |
| --------------------- | ----- | -------------------------- |
| `ambient_light`       | `lx`  | `TYPE_LIGHT`               |
| `ambient_pressure`    | `hPa` | `TYPE_PRESSURE`            |
| `ambient_temperature` | `°C`  | `TYPE_AMBIENT_TEMPERATURE` |
| `ambient_humidity`    | `%`   | `TYPE_RELATIVE_HUMIDITY`   |

The four are entries of the [metric catalogue](features/metric-catalog.md)'s `environment` group:
the first reading adds the metric to your custom metrics, and from then on it is an ordinary custom
metric. A reading outside what the sensor can plausibly report (light 0–200 000 lx, pressure
300–1100 hPa, temperature −40–85 °C, humidity 0–100 %) is dropped on the phone.

## Admin Setup

None.

## User Setup

In the Android app, open the **Sync** tab and find the **Phone sensors** card:

1. Turn on **Record phone sensors**. The first time, every sensor the phone has is selected.
2. Switch off the sensors you do not want. The ones the phone lacks are listed as "Not on this
   phone".
3. Pick **How often**: every 5, 15 (the default), 30 or 60 minutes.

The card shows each sensor's latest reading and how many readings are waiting to be sent. Turning
**Record phone sensors** off, or **Stop** on the notification, stops recording; the readings
already sent stay.

## How It Works

- Recording runs in a foreground service (`PhoneSensorService`), because Android delivers no
  sensor events to an app in the background. Android shows its notification ("Recording phone
  sensors") while recording is on.
- Every interval an alarm wakes the service, which takes **one reading per enabled sensor** (it
  listens for at most three seconds) and stops listening until the next one. The alarm is inexact:
  the phone may stretch the interval while it is idle or in battery saving.
- Readings queue on the phone (up to 5000; beyond that the oldest are dropped) and are sent right
  after each reading with `POST /api/metrics/bulk` (`source: "phone_sensors"`) when the server is
  reachable. A batch that does not get through (no connection, a server error, a signed-out or
  read-only account) stays queued for the next reading; a reading or batch the server refuses as
  invalid is dropped. This needs neither Health Connect nor background sync.
- Recording resumes after a reboot or an app update, and when the app is opened after the system
  stopped it.

## Limits

- A phone in a pocket or face down reads 0 lx.
- Most phones have a light sensor and many a barometer, but few have the temperature and humidity
  sensors; only the sensors the phone has are offered.
- Sound level (through the microphone) is not recorded.
