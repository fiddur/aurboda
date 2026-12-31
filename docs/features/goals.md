# Goals

Goals let you set targets for any metric and track your progress over a rolling time window. The Goals page shows at a glance whether you're on track, how much you've accumulated, and how much will drop off the window tomorrow. An Android home screen widget keeps your progress visible without opening the app.

## How Goals Work

Each goal has:

- A **metric** -- any metric in the system (HR zone minutes, steps, distance, calories, sleep score, etc.).
- A **minimum** and/or **maximum** target value (at least one required).
- A **window** -- a rolling time period (default: 7 days).

Progress is the sum of the metric over the rolling window. For a 7-day window, that's today plus the 6 previous days.

### Examples

| Goal             | Metric    | Min     | Max    | Window | Meaning                                         |
| ---------------- | --------- | ------- | ------ | ------ | ----------------------------------------------- |
| Zone 2 cardio    | HR Zone 2 | 150 min | --     | 7d     | At least 150 minutes of aerobic cardio per week |
| Zone 5 intensity | HR Zone 5 | 5 min   | 10 min | 7d     | 5-10 minutes of max-effort work per week        |
| Weekly steps     | Steps     | 70,000  | --     | 7d     | At least 70,000 steps per week (~10k/day)       |

### Measure Goals

A measure goal tracks a measure of an activity type's list items — a strength session's sets — instead of a metric. The measures are the ones the sessions view shows (see [Activity Types: Exercises and measures](activity-types.md#exercises-and-measures)): `e1rm` (best estimated one-rep max, kg), `max_weight` (kg), `max_time` (longest hold, s), `max_reps` (most reps in a set), `volume` (Σ weight × reps, kg), `set_count` and `total_reps` (Σ reps). Warmup sets never count.

Each measure goal has:

- An **activity type** whose sessions are measured (its sub-types included), e.g. `strength_training`.
- Optionally an **exercise filter**: an item path and value, e.g. `sets.exercise` = `Bench Press`. Only that exercise's sets are measured (compared trimmed and case-insensitively), and sessions without it don't count. Without one, every working set of the session counts.
- Or instead a **muscle-group filter**: the muscle-group path of a catalogue-backed item path and a muscle group key, e.g. `sets.exercise.muscle_group` = `chest` — the same pair the [muscle-group charts](activity-types.md#muscle-groups) take. Only the exercises that train the group count, each exercise's working sets, volume and reps times its recruitment weight for the group, so a bench press set is 1 chest set and 0.5 shoulder sets and a goal's value can be fractional. It takes a summed measure only (`set_count`, `volume` or `total_reps`; any other is rejected), and its values are rounded to two decimals, as the charts round them. Nothing is stored per set: the goal is recomputed on every read, so remapping an exercise to another catalogue entry moves the goal at once.
- A **measure**.
- An **aggregation**: `max` (the default) takes the best session in the window — right for `e1rm`, `max_weight`, `max_time` and `max_reps`; `sum` totals the window — right for `volume`, `set_count` and `total_reps`.
- A **minimum** and/or **maximum**, and a **window** (default `30d`), as for metric goals.

Example: **Bench Press e1RM ≥ 100 kg over 30 days** — activity type `strength_training`, filter `sets.exercise` = `Bench Press`, measure `e1rm`, aggregation `max`, min 100, window `30d`. It is met while some Bench Press session in the last 30 days has an estimated one-rep max of at least 100 kg.

Example: **Chest ≥ 10 sets per week** — activity type `strength_training`, filter `sets.exercise.muscle_group` = `chest`, measure `set_count`, aggregation `sum`, min 10, window `7d`. With `max: 12` as well it is a range, between 10 and 12 chest sets. The `7d` window is rolling, the last seven days including today, not the charts' Monday-based week, so mid-week it can differ from the type page's "This week" column.

A measure goal's progress is 0 when no session in the window has the measure. The Goals page and the widget title it by the exercise or the muscle group (or the activity type's name) and the measure, e.g. "Bench Press Best e1RM" or "Chest · Sets".

### Trend Goals

A trend goal sets a minimum and/or maximum on a [trend](trends.md) value instead of a windowed sum: an EMA of a tag, activity type, metric or screentime category (`source_type`, `pattern`, `half_life_days`, `display_period`, `aggregation`), e.g. "keep painkillers below 0.7 per month". The trend starts at its own first sample ([Where a trend starts](trends.md#where-a-trend-starts)), so a young series is scored on what it has, not on a climb from zero, and its history has no days before that sample.

A trend goal on an activity type can instead be on a **measure** (`measure`, with `filter_field` / `filter_value` for one exercise): it is scored on the [decaying best](trends.md#measure-trends-decaying-best) of that measure, e.g. "Squat e1RM trend ≥ 100 kg" with a 120-day half-life. Its progress carries the measure fields, and the widget titles it like a measure goal ("Squat · Best e1RM").

## Default Goals

New users start with three defaults based on the Huberman/Galpin exercise science recommendations:

1. **Zone 2 cardio**: minimum 150 minutes per week
2. **Zone 5 intensity**: 5-10 minutes per week
3. **Steps**: minimum 70,000 per week

These apply until you configure your own goals. Setting an empty goal list removes all defaults.

## The Goals Page

The page at `/goals` shows a progress bar for each configured goal. Each displays:

- **Metric name** (human-friendly label, e.g., "Zone 2" instead of the raw metric name)
- **Current value** vs. target (e.g., "2h 15m / 2h 30m")
- **Progress bar** with color coding:
  - **Orange through amber to yellow** -- below the minimum target; the closer to it, the more yellow
  - **Green** -- met (min-only) or in range (between min and max)
  - **Red** -- over the maximum target
- **Min/Max markers** on the bar showing where the thresholds fall
- **"Losing tomorrow"** indicator (explained below)
- **Window info** (e.g., "Rolling 7d window from today")
- **Edit**, which opens the goal's fields (see [Configuring Goals](#configuring-goals))

The page auto-refreshes every 60 seconds.

### Reading the bar

The bar is scaled to the maximum when the goal has one, else to the minimum:

- **Min only** (Steps ≥ 70,000): the bar is full at the minimum.
- **Max only**: the bar is full at the maximum. At 0 the bar is empty though the goal is kept, so
  the value reads "★ 0" in green instead (also with a minimum of 0).
- **Min and max** (Zone 5, 5-10 min): the bar is full at the maximum, with a marker at the minimum.

A value past 100 % starts a second bar under the first that shows the overflow (85,000 of a 70,000
minimum fills the first bar and 21 % of the second), in red when the maximum is exceeded. The web
page and the Android widget draw the same bars.

## History

Click (or tap, or focus and press Enter) a goal on the Goals page to open its history under it; click it again to close. The open goal and range live in the URL (`/goals?history=<id>&range=90d`), so the view can be linked and survives a reload; a link to a goal scrolls to it.

A range switch picks how far back to look:

| Range       | Shows                                       |
| ----------- | ------------------------------------------- |
| **30 days** | One bar (or point) per day                  |
| **90 days** | One bar (or point) per day                  |
| **1 year**  | One bar per month: the days on target in it |

- **A day's value** is the goal as it stood at the end of that day: for a metric goal, the sum over the goal's window ending that day (a `7d` goal's bar for 12 October covers 6-12 October); for a measure goal, the rolling sum or the rolling max (the best session in the window ending that day, 0 when there is none); for a trend goal, the trend value for that day (the EMA, or the decaying best for a trend goal on a measure). Days are calendar days in the user's device timezone (`tz` in the user settings, set from the browser, in Settings or by the Android app while Use my phone's time zone is on; UTC when unset), like the progress bar, so a day-based window starts at local midnight in that zone. Time-based windows (`h`, `m`, `s`) are rounded up to whole days, so a `36h` goal looks back 2 days.
- **On target** means at or above the minimum (if there is one) and not above the maximum (if there is one); exactly the maximum is still on target. Bars are gray below target, green on target, red over. A green band marks the target range, with dashed lines at the min and max.
- **The summary** reads e.g. "On target 12 of 30 days · 3 over", and for the daily ranges adds today's status so far.
- **Today** is drawn faded (or as a hollow point for trend goals) and is not counted in the summary or the monthly bars, because the day is not over.
- **Monthly bars** show the days on target in green against a gray bar of all days counted that month. The current month is faded because it is still running.
- **Trend goals** draw the trend (EMA or decaying best) as a line, with a point per day coloured by status.
- **The current target applies to every day.** Changing a goal's min or max re-colours its whole history; past targets are not kept.

The same data is available over the API as `GET /goals/{id}/history?bucket=day|month&lookback_days=N` (`lookback_days` completed days before today, 1-730, default 30; today is always included as partial) and through the MCP tool `get_goals` with `id` and `view: "history"`.

## Streaks

A goal that is on target shows how many days in a row it has been there, on the line under its bar. A streak is never stored: it is the run of finished days whose history status is on target (the [History](#history) rule), ending yesterday, and today on top of it as follows. Days before the goal's first data do not count (the first day with the metric, or with a session of the activity type or its subtypes for a measure goal; a trend goal's history already starts at its first sample; a cumulative metric such as steps that comes only from sources outside its usual ones starts at its first day in any source, as its history does), so a goal with only a maximum does not claim a streak for the days before you had any data.

A goal **locks in** today once it is met when its value cannot fall before the day ends: it has a minimum and no maximum, is not a trend goal, and has a day-based window (`d`, `w`, `M`). Any other goal that is met today (one with a maximum, a trend goal, a time-based window) counts today only when the day is over.

| Today                                             | Line                                                                                                                  | Example                                         |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Short, on target yesterday (open)                 | What today needs, on an amber pill                                                                                    | "33 more minutes today for an 11-day streak"    |
| Short, measure goal on the best session (`max`)   | The target to reach                                                                                                   | "Reach 100 kg today for a 31-day streak"        |
| Short, trend goal                                 |                                                                                                                       | "Back on target today for a 12-day streak"      |
| Met and locked in, first day                      | Green                                                                                                                 | "On target today."                              |
| Met and locked in                                 | Green, then what tomorrow needs                                                                                       | "11-day streak. Tomorrow needs 9 more minutes." |
| Met, cannot lock                                  | Green, counting the finished days                                                                                     | "On target 82 days in a row"                    |
| Over the maximum, or short with no streak to keep | Nothing: the bar looks as it always did (going over raises a notification, see [Over the maximum](#over-the-maximum)) |                                                 |

- **Amounts** are rounded up, so doing what the line says is enough: minutes for HR zone goals (`1h 5m more` from an hour), steps, kilometres to one decimal, or the measure's unit for a `sum` measure goal.
- **Tomorrow** is what the goal needs once the oldest day leaves the window, given what it has now: "Tomorrow is covered too." when it already has it, "Tomorrow needs 100 kg again." for a `max` measure goal.
- **Best**: the longest run of finished on-target days in the last two years, from the goal's first data on, from the history's `summary.longest_streak`. Under the line it reads "Best: 15 days"; a streak past it says so instead ("16-day streak, your longest.", "… for a 16-day streak, your longest yet").
- **Where it shows**: on the Goals page and on the dashboard's Goals card (which, in compact mode, shows only the open line). The history panel adds "Current streak 10 days · best 15 days, ended 5 April 2025" under its summary. The Android widget shows it as the row's hint (see [Android Widget](#android-widget)); shared dashboards do not show streaks yet. The notification centre carries it too: a morning plan, a last call and a note on milestones, see [Goal streaks](notifications.md#goal-streaks).
- The line follows the bar: the page combines its live progress (refreshed every minute) with the finished days from `GET /goals/streaks` (refreshed every five minutes, and at once when the local day changes), so it turns from open to locked as soon as the bar reaches the target.

## Over the maximum

A goal with a maximum that goes over it raises one notification, "Zone 5: 12 min, over your 10 min", which is marked read once the goal is back in range. A goal already over its maximum when first seen waits until it has been back in range once. See [Goals over their maximum](notifications.md#goals-over-their-maximum).

## "Losing Tomorrow"

This is a key concept. Since goals use a rolling window, the oldest day's data drops off each day. "Losing tomorrow" tells you how much will be lost.

**Example:** You have a 7-day steps goal. Your rolling total is 72,000 steps. The oldest day in the window (7 days ago) contributed 12,000 steps. You'll see `(-12,000 tomorrow)`. This means your rolling total will drop to ~60,000 tomorrow unless new activity makes up the difference.

This helps you plan: if you're close to your target and tomorrow's loss is large, you know you need to be active today.

For a `sum` measure goal it reads the same way: the oldest day's volume or sets. For a `max` measure goal it is how far the best falls when the oldest day leaves the window: if your 100 kg e1RM was only lifted on that day and the best later session is 95 kg, it shows `(-5 kg tomorrow)`; if a later session also reached 100 kg, nothing is lost; if no later session has the measure, all of it is.

## Configuring Goals

Goals are created, changed, deleted and put in order on the Goals page's own cards; nothing is saved until you
press the button that says so, except the order, which saves on each move. A goal is saved into the list as the
server has it, so one added on another device meanwhile is kept.

### New goal

**+ New goal** at the top of the page opens a panel right under the header. Choose what to set a target for, fill
in the fields and press **Create goal**; **Cancel** or Escape closes the panel without saving. If the save fails,
the panel stays open with the error.

| Set a target for     | What it is                                                                                              |
| -------------------- | ------------------------------------------------------------------------------------------------------- |
| **Metric**           | A total over a rolling window, such as steps in 7 days                                                  |
| **Activity measure** | The best or the total of a [measure](#measure-goals); needs an activity type with list items to measure |
| **Trend**            | A moving average, such as runs per month (a [trend goal](#trend-goals))                                 |

Switching between the kinds keeps what was filled in for each.

### Edit and delete

**Edit** on a goal's card opens its fields under the bar; several goals can be open at once. **Save** stores
them; **Cancel**, Escape or pressing **Edit** again leaves the goal as it was. **Delete** asks before it deletes.
While something typed is not saved, leaving the page asks first. A goal that was deleted on another device while
its fields were open is not brought back: saving it says so.

### The fields

| Field      | Description                                                                                                                       |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------- |
| **Metric** | Dropdown of all available metrics (60+ options)                                                                                   |
| **Min**    | Minimum target. For time-based metrics (HR zones), enter in minutes (stored as seconds internally)                                |
| **Max**    | Maximum target. Same display conversion. At least one of min or max required.                                                     |
| **Window** | Rolling window duration. Default `7d`. Supports: `s` (seconds), `m` (minutes), `h` (hours), `d` (days), `w` (weeks), `M` (months) |

Under the fields, **Current** shows what the goal's value is right now, in the unit Min and Max are typed in, and
follows the fields as they change, so the target can be compared with where you are before it is saved.

A **measure goal** instead sets the activity type, an optional exercise filter (`filter_field` such as `sets.exercise` and `filter_value` such as `Bench Press`, given together), the measure, the aggregation (`max` or `sum`) and the window (default `30d`); min and max are in the measure's unit (kg, s, or a count). For a type with a catalogue-backed exercise field, a **Muscle group** select next to the exercise one sets a muscle-group filter instead (`filter_field` `sets.exercise.muscle_group`, `filter_value` the group key); choosing a group while the measure is not summed switches it to `set_count` with `sum`, and choosing a measure that is not summed clears the group. Over the API it is a goal with `goal_type: "measure"`.

A **trend goal** sets the source (an activity type or a metric), the aggregation, the period it is given per (day, week or month) and the half-life. For an activity type with list items it can follow a measure instead, optionally for one exercise: the decaying best has no aggregation or period, and its half-life is 120 days by default. A trend goal has no window; its min and max are in the trend's own unit, such as "per month". A goal on a screen time category keeps its category, and its period and half-life can be changed. **Open in Chart Explorer** on its card shows the trend itself.

### From a chart

**Set a goal** in a chart's ⋮ menu (in the Chart Explorer, on an exercise's, a muscle group's or a test's page,
and on the strength score and fitness charts) opens a dialog that names what the goal follows and shows its current value, so that only the
target, and for a goal with one the window, is left to type. **Create goal** saves it, and **View on Goals →**
goes to it. The goal measures what the chart shows:

| Chart                                                                                                              | Goal                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- |
| A trend                                                                                                            | A trend goal with the chart's half-life, and its aggregation and period or its measure                  |
| Bars of a measure                                                                                                  | A measure goal over `30d`, or over `7d` for a muscle group                                              |
| Bars that are totals of a built-in metric: **Sum**, the HR zones, and steps, distance and the like by day or finer | A metric goal over the bars' period: `1d` for daily or finer bars, `7d` for weekly, `1M` for monthly    |
| Other bars of a metric (averages, counts, custom metrics)                                                          | A trend goal with the bars' aggregation, per day, week or month as the bars are, and a 15-day half-life |
| Bars of an activity type without a measure, a journal chart, a muscle group's trend                                | None; the menu has no **Set a goal**                                                                    |

The menu entry is also a link to the Goals page with the New goal panel open and prefilled, for opening it in a
new tab: `/goals?new=trend&source_type=…&pattern=…&half_life_days=…&measure=…`,
`/goals?new=measure&activity_type=…&measure=…` or `/goals?new=metric&metric=…&window=…`. The page drops the
prefill from the URL once read, so a reload does not add it again.

### Order

**Reorder** at the top of the page (with two goals or more) turns the cards into rows with **↑** and **↓**
buttons, which can also be dragged; **Done** goes back. The order determines how the goals appear on the Goals
page, on the dashboard and in the Android widget, and each move saves at once.

### Window Types

- **Day-based** (`d`, `w`, `M`): Aligned to calendar day boundaries. `7d` = today + 6 previous full days.
- **Time-based** (`h`, `m`, `s`): Exact rolling offset. `24h` at noon means yesterday noon through now.

## Android Widget

The Android home screen widget shows the same goal progress as the web page. Each goal appears as a row with the metric's display label (e.g. "Zone 2"; a custom metric shows its name), current value, progress bar, and between label and value a one-line hint: the "losing tomorrow" amount, or the goal's [streak](#streaks):

| Streak    | Hint                                                                                                |
| --------- | --------------------------------------------------------------------------------------------------- |
| none      | `(-9 min tomorrow)`, or nothing                                                                     |
| open      | `33 min for day 11` in bold orange, the amount rounded up; `today for day 12` when it has no amount |
| locked    | `day 11` in bold green, then the "tomorrow" hint if any                                             |
| on target | `day 82` in bold green, then the "tomorrow" hint if any                                             |

The widget:

- Updates after each background sync (every 15 minutes)
- Uses the same color coding (orange through amber to yellow as the minimum gets closer, green once
  met, red over the maximum) and overflow bar, and the same green "★ 0" for a max goal kept at 0
- Lists the goals in the order of the Goals page
- Is resizable; it lists the goals in a scrolling list, so a taller widget shows more of them at once
- Shows the goals of the last good load when a refresh fails, under a row with their time ("Updated
  yesterday 22:10"); goals from an earlier day have no hint
- Tapping it opens the Goals page in the app

It reads `GET /goals/progress/widget`; see [Android app: Home-screen widgets](../android-app.md#home-screen-widgets).

## API and MCP

Goals are part of the user settings: `GET /user/settings` returns them as `goals`, and
`PATCH /user/settings` with `goals` replaces the list (`null` resets to the defaults, `[]` clears
all goals). The MCP twins are `get_user_settings` and `update_user_settings`.

- `GET /goals/progress` (`get_goals`): every goal with its current value and the "losing
  tomorrow" amount.
- `GET /goals/{id}/history` (`get_goals` with `id` and `view: "history"`): see [History](#history).
- `POST /goals/preview` (`get_goals` with `view: "preview"` and `goal`): the `current` value, `unit` and `title` of a
  goal that is not saved. The body is what the goal measures (`goal_type` and the fields of that type, without `id`,
  `min` and `max`), and the value is the one its progress would have. Nothing is stored. As in a saved goal, a
  window reaches back at most 1000 years and a trend's half-life is in whole days, at most 3650.
- `GET /goals/streaks` (`get_goals` with `view: "streaks"`): per goal, `completed_days` (finished days in a row on
  target, ending yesterday, from the goal's first data on) and, when there is one, `streak` with its `state` (`open`, `locked` or
  `on_target`), `days`, and `needed_today` or `needed_tomorrow`; see [Streaks](#streaks). It is
  separate from `/goals/progress` because it walks each goal's history, which is slow for HR zone
  goals. The longest run is `summary.longest_streak` (`days`, `end_date`) in the history response.

Time-based metrics such as the HR zone minutes are stored and sent in seconds; the web page and
the widget show them in minutes.

## What Data It Needs

Goals work with any metric in the system. The metric must have data within the rolling window for progress to appear. Common metric sources:

| Metric type     | Typical source                                                |
| --------------- | ------------------------------------------------------------- |
| HR Zone minutes | Computed from exercise HR data (Oura, Garmin, Health Connect) |
| Steps           | Garmin, Health Connect                                        |
| Distance        | Health Connect                                                |
| Calories        | Computed from HR data or Health Connect                       |
| Sleep score     | Oura                                                          |
| Weight          | Manual entry, Health Connect                                  |

## Known Limitations

- Metric goals only support **sum** aggregation over the window, and measure goals **sum** or **max**. For an average (e.g., "average sleep score above 80"), set a [trend goal](#trend-goals), which follows a moving average.
- HR zone metrics are **computed on-the-fly**, not stored. This means goals for zone minutes depend on having exercise sessions with heart rate data.
- The "losing tomorrow" calculation uses calendar day boundaries for day-based windows. For time-based windows (`h`, `m`, `s`), it uses exact time offsets.
