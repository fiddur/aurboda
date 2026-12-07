# Activity timers

A timer logs an activity as it happens: start it when you begin, stop it when you are done, and the
activity gets both times without typing either. Timers are started and stopped from the web, the
[Android home-screen widgets](#android-widgets), the REST API and MCP, and a timer started in one
place can be stopped in any other.

## What a running activity is

A running activity is an ordinary activity with no `end_time` and `in_progress: true` in its
`data`. It is the same marker a [live strength session](strength-logging.md#live-sessions) uses, so
those sessions are timers too and show among the running ones.

- **Start** adds the activity running, from now (or from a given `start_time`).
- **Stop** sets `end_time` to now (or to a given `end_time`, never before the start), merges any
  `data` sent with it, and sets `in_progress` to `false`. Stopping an activity that is already stopped
  answers it unchanged, so a retried stop is harmless. Stopping a point-in-time activity (no end and
  no `in_progress`) is refused with 409 `not_running`.
- **Discard** deletes the activity, the same as deleting any activity (it can be restored).
- **The running list** holds every live activity with no end and `in_progress: true`, whatever its
  start, newest first, at most 50.

### Safe retries with a client-chosen id

Starting a timer, and adding any activity, takes an optional `id`: a UUID the client chooses. The
Android widget makes one when you tap, so a start sent again after a lost answer cannot add a second
activity:

- if an activity with that id exists, it is answered unchanged;
- if it was deleted (discarded elsewhere), the request is refused with 409 `activity_deleted`, and
  the client drops its timer;
- otherwise the activity is added under that id.

### What a running activity is left out of

- **Health Connect**: nothing is written while it runs; stopping it queues the normal write (see
  [Health Connect](../health-connect.md)).
- **Merging**: it is not merged with an overlapping activity another source delivers until it is
  stopped.
- **Auto-share** does not share it while it has no end; once it is stopped, the rules apply to it as
  to any activity.
- **Charts and trends** count an activity with no end as one hour, as for any other open activity.

## On the web

- **Running strip.** The dashboard and the [timeline](timeline.md) show the running activities at the
  top: each with its type's icon and name, its title, a time that ticks every second and "since
  HH:MM" (with the day when it started on another one). **Stop** stops it; **Discard** deletes it,
  asking first once it has run for more than 30 minutes. A live strength session gets **Continue**,
  to its live page, instead. The name opens the activity. The strip refreshes every minute and when
  the window regains focus, and is not shown when nothing runs.
- **Dashboard card.** The [Activity timers card](dashboard.md#activity-timers) puts one to four
  types on a dashboard, each a tile with a play button, Stop and Discard, "Today 12 min", the same
  30-second mis-tap rule, an optional one-tap log and an optional jump to the activity after a stop. The
  Android Home tab embeds the dashboard, so the card works there too. Visitors never see it.
- **Start timer.** On the Add page, the activity form asks **When**: **Starting now**, **Earlier**
  (Started and Ended, with the length and 15 min / 30 min / 1 h buttons) or **A moment** (one time,
  for something with no length). Its one button follows the choice: **Start timer** for Starting
  now, which starts the type now with the form's title, notes, people and fields, else **Add
  activity**. Starting now is the default, and Earlier when the page is opened from the timeline
  with a time. Without a type chosen the button asks for one. The running strip is shown at the
  top of the Add page too, so a timer just started can be stopped there.
- **Activity page.** A running activity's page shows "Running since HH:MM", the ticking time,
  **Stop** and **Discard** (a live strength session keeps its **Continue** banner instead).
- **Timeline.** A running activity is drawn up to now, growing each minute, and its tooltip ends in
  "now (running)", instead of a one-hour bar or a point.

## Android widgets

Two home-screen widgets start and stop timers from the phone; see
[the Android app](../android-app.md#home-screen-widgets).

- **Activity timer** holds one type and resizes from 1×1 to 4×1. A tap starts the timer, another stops
  it, and ✕ discards it.
- **Activity timers** is 4×1 with up to four types, timers only. Tapping another type switches the
  timer to it.
- Placing a widget opens a picker: your types first, then the built-in catalogue types (added on first
  use). It has switches for **Log with one tap** (the single-type widget only: each tap logs a
  point-in-time activity, with Undo, and no timer), **Notification while running** and **Open the
  activity after stopping**.
- A timer stopped within 30 seconds is discarded as a mis-tap.
- **Offline**: a tap is recorded on the phone at once. Starts, stops, discards and one-tap logs are
  sent by a background job when there is a network, retried with backoff, and made safe to repeat by
  the client-chosen `id`. A timer stopped before its start was sent is sent as one finished activity.
- **Kept in step with the server**: a timer stopped or discarded on the web is cleared from the
  widget at the next sync, and an idle widget takes up a running activity of its type started
  elsewhere.
- The widget and the notification count the time with Android's chronometer.

## API

| REST                         | MCP                       | What it does                                                                                          |
| ---------------------------- | ------------------------- | ----------------------------------------------------------------------------------------------------- |
| `POST /activities/start`     | `start_activity`          | Start a timer; `activity_type`, and optionally `id`, `start_time`, `title`, `notes`, `data`, `people` |
| `POST /activities/{id}/stop` | `stop_activity`           | Stop it; optionally `end_time` and `data`                                                             |
| `DELETE /activities/{id}`    | `delete_activity`         | Discard it                                                                                            |
| `GET /activities/running`    | `list_running_activities` | The running activities                                                                                |
| `POST /activities`           | `add_activity`            | Add any activity; the optional `id` makes it safe to retry                                            |

`POST /activities/start` answers like `POST /activities`, and `POST /activities/{id}/stop` like
`PATCH /activities/{id}`. A refusal for the activity's state is a 409 with `error_code`
`activity_deleted` or `not_running`; a stop of an unknown or deleted activity is a 404.
