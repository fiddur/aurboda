# Trends (EMA)

Trends use Exponential Moving Average (EMA) smoothing to show how things change over time. Instead of noisy day-to-day fluctuations, you see a smooth curve that reveals the underlying pattern -- whether your coffee intake is creeping up, your weight is trending down, or your screen time is shifting.

The Trends page lets you configure and save multiple trend cards. Trends also appear automatically on Tag Meta pages, Metric Meta pages, Screentime Category Detail pages, and as Dashboard widgets.

## What Is EMA?

EMA is a weighted average where recent data counts more than old data. The **half-life** controls how quickly old data fades:

| Half-life   | Label      | Behavior                                                                                       |
| ----------- | ---------- | ---------------------------------------------------------------------------------------------- |
| **7 days**  | Quick      | Responds fast to changes. A week of new behavior dominates. Good for daily habits like coffee. |
| **15 days** | Responsive | Balanced default. Smooths out noise but reflects changes within ~2 weeks.                      |
| **30 days** | Stable     | Very smooth line. Short-term spikes are flattened. Good for slow-moving things like weight.    |

After one half-life, old data has 50% weight. After two half-lives, 25%. After three, 12.5%. So a 15-day half-life means data from 45 days ago has essentially no influence.

### Where a trend starts

A trend that counts a day without data as zero (tags, activity types, screentime categories and amount metrics) starts at its own first sample, ever: the days before it get no point on the chart and no weight in the average, so a new series does not climb from zero over several half-lives. A breakdown chart (one line per value of a field, or with `@people` one per person the activity was with; see [People: In charts](people.md#in-charts)) starts all its lines at the activity type's first sample, so they share one x-axis; a line's days after that and before its own first sample are real zeros. "All time" therefore means "since the first sample".

Until a series is one display period old (7 days per week, 30 per month, 1 per day), its average is divided by at least a full period's weight, as if that period had been zero-filled. So a single one-hour run reads about 1 hour per week on its first day, not 7 (one day's hour scaled up to a week), and a steady daily habit charted per week climbs to its full weekly value over that first week and then stays there. Per day, a steady value is flat from day one. Once the series is a period old the floor has no effect.

A level metric (skipped missing days) already starts at its first sample, and a measure trend's decaying best starts at the first session.

Trend days are calendar days in the user's device timezone (`device_timezone`, UTC when unset): a sample or activity counts for the local day it falls on, and the last point is the local today. `GET /trends` and the `get_trend` MCP tool accept an optional `tz` (an IANA name such as `Europe/Stockholm`) to compute the trend in another timezone.

## Three Source Types

### Tags

Tracks how frequently tags matching a pattern occur. The pattern is a regex, so you can combine multiple tags: `pain_killer|painkiller|ibuprofen` matches any of those.

The trend value represents occurrences per display period (e.g., "3.5 per month").

### Metrics

Tracks the smoothed value of any numeric metric (weight, HRV, sleep score, steps, etc.). Three aggregation modes:

- **Average**: Shows the typical daily value, smoothed. Useful for things like weight or resting heart rate where you want to see the central tendency. The unit is the metric's own (e.g. "kg"). This is the default for metric trends.
- **Sum**: Shows the total per display period, smoothed. Useful for things like steps or a dose where you want to see "steps per week" or "mg per month."
- **Count**: Shows how many samples were logged per display period, smoothed -- "doses per month." Days without samples always count as zero.

#### Metric kind

Every metric is either a **level** or an **amount**:

- A **level** (weight, waist, resting HR) is a state you measure now and then. A day without a sample means "not measured", so it is left out of the EMA and does not drag the line toward zero.
- An **amount** (steps, calories, a dose) is something that adds up. A day without a sample means zero, so it enters the EMA as 0 and the line falls toward zero when nothing is logged. The days before the metric's first-ever sample are not zeros, though: the trend starts at that sample (see [Where a trend starts](#where-a-trend-starts)).

Built-in amount metrics are steps, distance, floors climbed, calories (active, basal, total), the HR-zone seconds and TRIMP (training and activity impulse); every other built-in metric is a level. Custom metrics choose their kind in their definition (**Kind**: Level -- average, or Amount -- sum; `aggregation: 'avg' | 'sum'` in the API and the `add_custom_metric` / `update_custom_metric` MCP tools). Custom metrics default to Level. The kind also decides whether bucketed bar charts total a custom metric per bucket.

The **Missing days** option overrides the kind for one trend: **Auto (by metric kind)**, **Count as zero** or **Skip** (`missing_days: 'zero' | 'skip'` in the API, the `get_trend` MCP tool, chart URLs and dashboard trend widgets). The trend result echoes the value it used as `missing_days`.

A metric trend leaves out the samples inside activities flagged `exclude_from_baseline` (a festival, a retreat), and a day left without samples by that is skipped rather than counted as zero; `include_flagged: true` keeps them. See [Flagged windows](../correlations.md#flagged-windows-exclude_from_baseline). A heart-rate zone's trend always keeps them.

#### Metrics worked out when they are read

The time in heart-rate zones (`hr_zone_<n>_sec`) and HRV by context (`hrv_sleep`, `hrv_activity`, `hrv_awake`) have no measurements of their own, but have a trend like any other metric. Each day's value is worked out from the metric behind them: a zone's seconds from that day's heart rate and your zones (**Count** counts the heart-rate samples), HRV by context from the `hrv_rmssd` samples taken during sleep, during activities or in neither. A zero-filled trend, and "All time", start at the first sample of the metric behind them. The Chart Explorer's bars show them too, in every bucket size.

Before Count was real for metrics, a metric trend saved with **Count** rendered as **Average** (and the Chart page saved Count by default). Existing metric trend goals and dashboard trend widgets saved as Count were therefore rewritten to Average by a one-off migration, so they keep showing what they showed before.

### Screentime Categories

Tracks hours spent in a screentime category per day, summed from its screen time activity spans. Includes all subcategories -- trending "Work" includes time in "Work > Programming", "Work > Meetings", etc.

The trend value is shown as "hours per day" (or per week/month).

### Journal

Trends journal entries per day (`aggregation: count`, the default) or words written per day (`sum`) with `source_type: 'journal'` and no pattern, zero-filled from the day of the first matching entry. The `journal_*` parameters filter it and `@tags` / `@people` break it down; see [Journal: Charts](journal.md#charts). Trend goals do not take this source.

## Measure Trends (Decaying Best)

An activity type with list items -- a strength session's sets -- can also be trended on a **measure** of those items (`e1rm`, `max_weight`, `max_time`, `max_reps`, `volume`, `set_count`, `total_reps`; see [Activity Types: Exercises and measures](activity-types.md#exercises-and-measures)). Instead of an EMA, the trend is the **decaying best**: a running best that decays with the half-life between sessions and is lifted back by any session that beats the decayed value. One weak session never pulls it down; a long break lets it fade.

Each day's value is the higher of that day's best session and the previous day's value decayed by `2^(-1 / half-life)`. The line starts at the first session -- days before it have no point -- and runs to today, decayed to today. Like the EMA sources, sessions up to three half-lives before the lookback are read first, so an older best still carries into the chart. Values are rounded to one decimal.

Parameters (`GET /trends`, the `get_trend` MCP tool):

- `source_type: 'activity_type'` and `pattern`: the activity type (its sub-types included).
- `measure`: the measure to trend. Without it, an activity-type trend is the usual EMA rate.
- `filter_field` / `filter_value`: one exercise, e.g. `sets.exercise` = `Squat`. Only that exercise's sets are measured and sessions without it do not count. Without them, every working set counts.
- `half_life_days` (whole days, at most 3650) and `lookback_days` as for any trend. The API default half-life is 15 days; the web app uses **120 days** for measure trends, which suits a strength best.

`display_period`, `aggregation`, `breakdown_fields` and `missing_days` do not apply. The result has `aggregation: 'max'`, the measure's unit as `display_unit` (`kg`, `s`, `reps`, or empty for a set count), and echoes `measure`, `filter_field` and `filter_value`.

It is the trend shown on an exercise's page (`/activity-type/strength_training/item/sets.exercise/Squat`), and is available in the Chart Explorer (a Trend with a measure), as a dashboard trend widget (`measure`, `filter_field`, `filter_value` in the widget config) and as a [trend goal](goals.md#trend-goals).

## Configuration Options

When adding or editing a trend, you can configure:

| Option           | Choices                                                          | What it does                                                                               |
| ---------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| **Name**         | Free text                                                        | Display name for the trend card. Defaults to the pattern if blank.                         |
| **Source type**  | Tag, Metric, Screentime Category                                 | What data to trend.                                                                        |
| **Pattern**      | Tag picker (multi-select), Metric picker, or Category picker     | What to match. Tags support regex with multiple selections joined by `\|`.                 |
| **Half-life**    | 7 (Quick), 15 (Responsive), 30 (Stable)                          | How quickly old data fades. See table above.                                               |
| **Lookback**     | 30 days to 5 years, or All time                                  | How far back the chart extends; All time starts on the source's first day with data.       |
| **Display as**   | Per day, Per week, Per month                                     | Rate normalization. Same data, different scale.                                            |
| **Aggregation**  | Metrics: Average, Sum, Count. Activity types: Sum (hours), Count | Whether to average, total or count daily values.                                           |
| **Missing days** | Auto (by metric kind), Count as zero, Skip (metric trends only)  | Whether a day without samples counts as 0 or is left out. See [Metric kind](#metric-kind). |

A day's average of heart rate, stress, body battery, respiration or SpO2 is [time-weighted](../data-storage.md#time-weighted-averages): the samples are averaged per 5-minute bin, then across the day's bins, so the 1 Hz samples of a recorded activity weigh no more than any other hour.

## The Trends Page

The `/trends` page shows a grid of your saved trend cards. Each card displays:

- The trend **name** and current EMA **value** with units.
- The **pattern** being matched.
- An interactive **chart** showing the trend over time. Hover to see exact values at any date.
- **Edit** and **Remove** buttons.

### Default Presets

New users start with three presets:

| Name        | Type   | Pattern                              | Half-life | Display   |
| ----------- | ------ | ------------------------------------ | --------- | --------- |
| Painkillers | Tag    | `pain_killer\|painkiller\|ibuprofen` | 15 days   | Per month |
| Coffee      | Tag    | `coffee`                             | 7 days    | Per day   |
| Weight      | Metric | `weight`                             | 14 days   | Per day   |

You can add, edit, or remove trends freely. The "Reset" button restores the defaults.

Saved trends are stored in your browser's local storage. They are not synced between browsers or devices.

## Trends Elsewhere in the App

### Tag Meta Pages

Every tag's overview page (`/tag/:tagKey`) shows a trend section with a mini chart of that tag's frequency over time. Uses a 15-day half-life and monthly display by default, with an adjustable lookback period.

### Metric Meta Pages

Every metric's overview page (`/metric/:metricName`) starts with a trend section with a mini chart of that metric's smoothed value. Uses a 15-day half-life and daily display by default, with an adjustable lookback period. Below it are, for a [catalogue](metric-catalog.md#how-to-measure) metric that has them, how to measure it with links to more, and [all the metric's measurements](metric-types.md#finding-one-measurement).

### Screentime Category Detail

Each category detail page shows a "Time trend" section with a mini chart of hours spent in that category. Uses the category's own color for the chart.

### Dashboard

Trend charts can be added as widgets on the Dashboard. Configure the source type (tag or metric), pattern, and display period directly in the dashboard editor.

### Chart Explorer

The Chart Explorer (`/chart`) charts any activity type or metric as a trend or as bars. For an activity type with list items (a strength session's sets), a **measure** such as an exercise's e1RM charts as bars or, with **Trend (best)**, as its decaying best: a running best of the measure that decays with a half-life between sessions and is lifted by any session that beats it. Its half-life choices are 30, 60, 120 (the default), 240 days and 1 year; display period and aggregation do not apply. The URL carries it as `chart_type=trend&measure=e1rm&half_life_days=120`, with `filter_field` and `filter_value` for one exercise.

Its **Lookback** is a fixed window (1 day to 2 years), **All time**, or **Since…**, which shows a date picker and charts from that date up to today. The URL carries a fixed window as `lookback_days=90` and a date as `since=2026-03-01`, so a link keeps that start; when both are present `since` wins. A date in the future is refused with an inline message and the chart keeps its previous range. Bars start at the date's local midnight; a trend asks for the number of whole days from the date to today. Adding or updating a dashboard widget keeps the date as the widget's `since` (with that day count as its `lookback_days`), so on a board the chart keeps its fixed start, and opening it in the Chart Explorer carries the date back.

**All time** starts on the first day the source has data, whatever source it is: the journal's oldest matching entry, an activity type's first activity (its subtypes included), a metric's first sample. A trend reads it the way it counts: an activity type's (or tag's) first activity of exactly that type, subtypes included only for a measure trend, which counts them. A computed metric (such as `strength_score`) has no stored samples, so it falls back to ten years. The URL carries it as `lookback_days=0`; a link with `lookback_days=3650`, what All time was before, opens as All time too. A trend sends the 0 on (`GET /trends` and MCP `get_trend` take `lookback_days=0` and resolve it, answering the days that came to in `lookback_days`); bars and the sessions scatter ask `GET /chart-data/first-day` (MCP `get_chart_first_day`) for the first day and start at its local midnight, or ten years back for a source without data. Picking All time with a bucket under a day (1 min to Hourly) switches the bucket to Monthly, since decades of minute or hour bars are no chart; the bucket can be changed back. **Since…** picked from All time starts at the first day.

#### Sessions scatter

For an activity type, the **Sessions** chart type plots one dot per session in the range: its length across (`Duration (min)`) and its exertion up, to answer "I have 20 minutes and want something gentle" by looking in that corner. The type is offered only for activity types; a link with `chart_type=scatter` and a metric source opens the default chart instead.

- **Exertion** (`y`): **Z3+ minutes** (`y=z3_minutes`, the default) is the session's minutes in heart-rate zone 3 or higher, as in the [sessions overview](activity-types.md#sessions-overview); **Average HR** (`y=avg_hr`) is the session's average heart rate in bpm. Sessions without the chosen value (no heart-rate data) or without a duration are left out, and a line under the chart says how many.
- **Colour** (`group_by`): the same fields the sessions overview groups by (the categorical data fields and Place). Dots take the field value's colour, with a legend of the eight most frequent values and the rest as **Other**. Clicking a legend entry highlights its sessions and dims the others; clicking it again clears that.
- **One dot per value** (`collapse=1`, only with a field): one dot per value at the median length and median exertion of its sessions, its area growing with the number of sessions.

Hovering a dot (tapping it on a touch screen) shows the session's title or value, date, length and exertion. Clicking a session's dot (tapping it again on touch) opens the session; clicking a collapsed dot shows that value's sessions highlighted among the others. The range is the usual **Lookback** or **Since…**. The scatter has no dashboard widget, so its ⋮ menu (Add to dashboard, Set a goal) and **Update Chart** are not shown. Example: `/chart?source_type=activity_type&pattern=yoga&chart_type=scatter&y=z3_minutes&group_by=session_name&collapse=1&lookback_days=365`. The sessions overview's **Plot sessions** link opens it.

### Chart menu

Charts in the Chart Explorer and on an exercise's page have a ⋮ menu with **Open in Chart Explorer** (not shown in the explorer itself), **Add to dashboard** and **Set a goal**. Set a goal opens a dialog with the goal that measures what the chart shows and its current value, so only the target is left to type; see [Goals: From a chart](goals.md#from-a-chart).

## What Data It Needs

Trends work with whatever data you have:

| Source type | Needs                                                                   |
| ----------- | ----------------------------------------------------------------------- |
| Tags        | Any tags -- manual, Oura, calendar imports, Last.fm auto-tags           |
| Metrics     | Time series data from any source (Oura, Garmin, Health Connect, manual) |
| Screentime  | Screen time spans from RescueTime or ActivityWatch                      |

The more historical data you have, the more useful long lookback periods become. A 30-day lookback with only 10 days of data will look sparse.

## Known Limitations

- Saved trends are stored in **browser local storage**, not on the server. Switching browsers or devices gives you the defaults.
- For tags and screentime categories, days with no matching data since the first sample count as zero, which pulls the trend line down. For metrics it depends on the [metric kind](#metric-kind): amounts count missing days as zero, levels leave them out, and the Missing days option overrides either.
- The EMA computation window is capped at 90 days for performance, even with longer lookback periods. This means each point on the chart looks at most 90 days into the past, though the chart itself can display years of history.
- Dashboard trend widgets currently only support tags and metrics, not screentime categories.
