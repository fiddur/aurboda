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
| `ambient_sound_level` | `dB`  | microphone                 |

The five are entries of the [metric catalogue](features/metric-catalog.md)'s `environment` group:
the first reading adds the metric to your custom metrics, and from then on it is an ordinary custom
metric. A reading outside what the sensor can plausibly report (light 0–200 000 lx, pressure
300–1100 hPa, temperature −40–85 °C, humidity 0–100 %, sound level 0–140 dB) is dropped on the
phone.

## Admin Setup

None.

## User Setup

In the Android app, open **Sync** (a tab, or under More) and find the **Phone sensors** card:

1. Turn on **Record phone sensors**. The first time, every sensor the phone has is selected (sound
   level is not: it has its own switch).
2. Switch off the sensors you do not want. The ones the phone lacks are listed as "Not on this
   phone".
3. To record the sound level too, turn on **Sound level** and allow the microphone, then pick how
   long it listens each time: 2, 5 (the default) or 10 seconds.
4. Pick **How often**: every 5, 15 (the default), 30 or 60 minutes.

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
- Readings queue on the phone (up to 5000 for each account; beyond that the oldest are dropped) and are sent right
  after each reading with `POST /api/metrics/bulk` (`source: "phone_sensors"`) when the server is
  reachable. A batch that does not get through (no connection, a server error, a signed-out or
  read-only account) stays queued for the next reading; a reading or batch the server refuses as
  invalid is dropped. This needs neither Health Connect nor background sync.
- If more than one account is used on the phone, the settings are shared: recording goes on, for the
  account that is signed in, until somebody turns it off. A reading belongs to the account that was
  signed in when it was taken, or that last was. What could not be sent waits for that account and
  goes out with the first reading after it has signed in again. If recording was turned off meanwhile,
  that is once it is on again; the card says so. **More → Account & server** says how many readings
  wait for another account.
- Recording resumes after a reboot or an app update, and when the app is opened after the system
  stopped it. When the system stops the app, recording (not only the sound level) can stay stopped
  until Aurboda is opened or the phone restarts: Android refuses to start a foreground service from
  an inexact alarm while the app is in the background.

## Sound level

- Each interval, after the other sensors, the microphone opens for the chosen 2, 5 or 10 seconds.
  The audio is reduced on the phone to one number, its equivalent level over the sample (the RMS of
  the samples, the first 300 ms skipped while the microphone settles). Nothing is recorded, stored
  or sent: only that number joins the queue as `ambient_sound_level`.
- The level is approximate and uncalibrated. It is turned into dB SPL with the reference Android's
  compatibility definition sets for the unprocessed voice-recognition input (a 90 dB SPL tone at
  1 kHz reads as an RMS of 2500), without frequency weighting. Phones differ, so compare readings
  from one phone with each other, not across phones.
- A sample that is pure silence (every value zero) is skipped: that is a muted microphone, with
  Android's microphone access switched off or another app or a call holding it, not a quiet room.
- It needs the microphone permission, which the **Sound level** switch asks for. Android shows its
  microphone indicator while each sample is taken.
- Android lets a foreground service use the microphone only when it was started while the app was
  visible. After a reboot, an app update or the system stopping the app, the other sensors carry on
  and the sound level resumes the next time Aurboda is opened.

## Limits

- A phone in a pocket or face down reads 0 lx.
- Most phones have a light sensor and many a barometer, but few have the temperature and humidity
  sensors; only the sensors the phone has are offered.
