# Correlation Analysis

Aurboda goes beyond simple charts by computing statistical correlations between your health metrics and everything you do -- activities, locations, screen time, tags, and more. The goal is to answer questions like "Does evening exercise affect my sleep?" or "What's the probability of a headache after a bad night?"

In the web app it is the **Analyze** page (`/correlations`), with two tabs:

- **Explore** answers "does X make a difference to Y?": pick anything you log or measure (a drink, a late coffee, an evening run, carbs) and an outcome (sleep score, HRV, a headache). It compares the days with and without it, says how big the difference is, and whether it is more than chance. How it works is described in [Correlations & exploratory analysis](../correlations.md).
- **Context** shows how your HRV, heart rate and stress look during and around each activity, place and screen-time category, compared with your baseline. It is described below.

Everything is also available over the REST API and as MCP tools, so an AI assistant such as Claude can run the same analyses when you ask it in plain language.

## Your Baseline

The foundation of correlation analysis is your personal baseline -- rolling averages of HRV (Heart Rate Variability), resting heart rate and stress:

- **7-day average**: Your recent state. Sensitive to short-term changes.
- **30-day average**: Your longer-term norm. More stable.
- **Trend**: Percentage change comparing the current 30-day period to the previous 30 days.

HRV baseline uses sleep-context HRV (measurements taken during sleep), which is the most consistent and comparable across days. All correlation deltas are measured against this baseline.

The stress average is time-weighted: the samples are averaged per 5-minute bin, then across bins. Garmin records stress once a second during a recorded activity and every few minutes otherwise, so a plain average of the samples would let the recorded hours dominate. The same 5-minute bins are what the Context tab below works on, so the stress card and the tables' "vs avg" agree. See [Time-weighted averages](../data-storage.md#time-weighted-averages).

A festival, retreat or other stretch where everything differs from everyday life can be flagged by setting
`exclude_from_baseline` on its activity: the baseline, the Context tab and the Explore analyses then leave
that window out, and say how much they left out. See [Flagged windows](../correlations.md#flagged-windows-exclude_from_baseline).

## The Context tab

The first tab of the Analyze page shows three tables over a configurable analysis period (14, 30, 60, or 90 days). Checkboxes for **HRV**, **Heart rate** and **Stress** (all on by default) choose which metrics the baseline cards, the tables and the impact chart show. After them comes a checkbox for every other metric you record around the clock (at least every 15 minutes for half of the day on most days), so there is data before and after a session: Garmin body battery, say, or a continuous custom metric. Metrics recorded only during workouts or sleep (often respiration rate) do not qualify. These are off by default, and up to 4 can be on. A ticked one gets its own columns in the tables, its own line (on its own scale), summary line and legend entry in the impact chart, its own baseline card (its average over the period), and an r for productivity categories. Its changes are coloured green or red only where the good direction is known (higher body battery, SpO2 and HRV; lower resting heart rate); otherwise a statistically clear change is shown plainly. Daily values such as resting heart rate or sleep scores never appear: they cannot show a change around a 30-minute session. At least one checkbox stays on.

### Correlation Tables

Each table covers a different category of data:

**Activities** -- Exercise, meditation, naps. Shows how many times each occurred and the average duration. A type with subtypes also counts them ("running" includes "trail running"), says "incl. N subtypes" after its count, and names them when you hover it.

**Locations** -- Named places you've visited. Shows visit count.

**Meals** -- One row per sensitivity flag ("Meals with gluten"): each meal carrying the flag is one occurrence at its time. See [Meal sensitivities](#meal-sensitivities).

**Productivity Categories** -- Screen time categories (e.g., "Software Development", "Social Media"). Shows the Pearson correlation coefficient (r) between the productivity score and each shown metric.

Every row displays:

| Column        | What it means                                                                            |
| ------------- | ---------------------------------------------------------------------------------------- |
| **HRV**       | Your average HRV during or around that activity (in ms)                                  |
| **Delta HRV** | Difference from your baseline. Positive (green) = better than usual                      |
| **HR**        | Your average heart rate during or around that activity (in bpm)                          |
| **Delta HR**  | Difference from baseline. Negative (green) = lower than usual, which is typically better |
| **Samples**   | Total minutes of HR/HRV data collected                                                   |

### Activity Impact Detail

Click any row to see a **before/during/after timeline** chart. This shows how your HRV and heart rate change around a specific activity across five time windows:

- **-30 min** (30 to 15 minutes before the activity)
- **-15 min** (15 minutes before to the start)
- **During** (the activity itself)
- **+15 min** (end to 15 minutes after)
- **+30 min** (15 to 30 minutes after)

The chart plots HRV (green line, left axis) and heart rate (red line, right axis) with your 30-day HRV baseline shown as a dashed reference line. This lets you see, for example, whether meditation raises your HRV during the session and whether the effect persists afterward.

The impact analysis uses the page's period by default. Its own **Period** select (6 months, 1 year, 2 years, 5 years or 10 years) looks further back for the selected row only, while the tables keep theirs; the heading then says so ("· last 1 year"). The choice stays when you select another row.

The chart's heading names the activity type by its display name and links to its page.

#### Where it opens

On a wide screen the detail opens above the tables, and the page scrolls to it when it is out of sight. Click the row again to close it.

On a phone, or any window up to 960 px wide, it opens in a sheet over the page. Close it with the cross, Escape or a tap above the sheet; the tables are then where you left them.

A link with a selected row (`item` and `item_type`) opens the detail as the page loads, without scrolling.

#### Breaking down and filtering

Above the chart, two controls slice the selected row's sessions. They apply to that row only; the tables stay unfiltered.

**Break down by** repeats the analysis per group of one dimension:

- **Length**: the session's length in minutes, in buckets cut at editable limits (default `15, 30, 60`: under 15 min, 15–30, 30–60, 60 min or more).
- **Time of day**: the session's local start time, in buckets cut at editable whole hours (default `0, 6, 12, 18`); the last bucket wraps round to the first, so `6, 22` gives 06–22 and 22–06.
- **Sleep in the window**: whether a sleep or nap overlaps the window before or after the session (no sleep, sleep before, sleep after, both).
- **Type**: the activity type of each session, which splits a parent type's sessions by subtype. Offered when the sessions have more than one type.
- **Year**: the local calendar year the session starts in. Offered when the sessions span more than one year, as with a long Period.
- **A data field** of the activity type, for its categorical fields, such as a yoga session's name. A session with several values counts under each. Values with fewer than 3 sessions are counted together under **Other**, so a field with many one-off names still gives groups to compare. **Group by words** groups the values by words you give instead, comma-separated (up to 8), such as `flow, yin`: each word is a group of the sessions whose value contains it, ignoring case and accents, so "flow" takes "Morning flow" and "Evening Flów". Sessions whose value contains none of the words are under Other, sessions with no value under No value, and a session counts under every word its value contains.

With a breakdown on, a chart draws one metric (pick it with **Chart**; stress by default) with a thick line for all sessions and one line per group, and a table lists During and Change for every shown metric, one row for all sessions and one per group. Only groups with at least 3 sessions are drawn, at most 8, the largest; the rest are in the table, greyed out. With several groups one can look clear by chance; the line under the table says how many comparisons it holds (see [How many comparisons](#how-many-comparisons)). Read small groups as hints.

**Filter sessions** opens a panel with one row of chips per dimension, each with its session count before filters. Pick chips to keep only those sessions: within a dimension any picked chip passes, and every dimension with a picked chip must pass. The heading shows how many sessions remain, e.g. "70 of 151 sessions". Changing the Length or Time of day limits clears that dimension's filter, since its buckets change. Selecting another row clears the filters, a data-field breakdown and its words; picking another breakdown clears the words.

Sessions and their before/after windows are formed before filtering, so a window is still cut at every neighbouring session, including ones a filter leaves out.

With a long window, the after window of an evening session is mostly sleep. Filter **Sleep in the window** to **No sleep in the window** to leave those sessions out, or tick **Compare with days without it** (below), which takes the daily rhythm out instead.

#### Compared with days without it

A metric changes over the day by itself: stress falls in the evening and heart rate drops at night, with or without the activity. **Compare with days without it**, a checkbox next to the window select (and in the sheet on a phone), sets each session against the same clock hours (the window before, the session, the window after) on up to 7 days before and 7 days after it. A day is left out when a session of the same activity falls anywhere in those hours, including sessions just outside the period. So with a window of 12 hours or more the days right next to a session drop out, since the session itself falls in their hours.

- The chart draws the days without it as a **dashed line** in each metric's colour, averaged per session first and then over the sessions.
- Under the chart, a line per metric reads the difference, e.g. "Stress falls 4.0 more than on days without it (−14.0 vs −10.0) · 12 sessions with a control": the sessions' change against the change over the same hours on their days without it. Hover it for its n and p.
- With a breakdown, the table gets a **vs days without** column per metric: each group's difference from its own days without it, coloured like a Change when its adjusted p is below 0.05. The comparison group of a meal flag has none.
- Sleep is matched too: with a **Sleep in the window** filter or breakdown group, a day without it counts only when its own sleep in the same hours matches, so "no sleep in the window" is compared with days that had no sleep then either.

### How many comparisons

Every table here is many tests at once, one per row and metric, and at p < 0.05 about one comparison in twenty looks like a finding by chance. So a Change is coloured only when its p-value **adjusted for the number of comparisons** (Benjamini–Hochberg, over everything the tables or the impact analysis computed at once) is below 0.05, and a line under the tables says how many comparisons they hold, e.g. "24 comparisons: about one of these would pass p < 0.05 by chance". Hovering a Change shows both the raw and the adjusted p. A change needs at least 3 sessions with data on both sides to be tested at all. The Explore tab's event mode does the same over its lag windows. The REST API and MCP tools return both values (`p_value`, `p_value_adjusted`) and the count (`comparisons`); see [Multiple comparisons](../correlations.md#multiple-comparisons).

### Sharing a view

The page keeps its tab and every selection in the URL, so a view can be bookmarked or shared; whoever opens the link sees the same settings over their own data. A parameter is left out while it holds its default, so plain `/correlations` is the default view, and other parameters (such as the Android app's `embed=1`) are kept.

| Parameter                         | Meaning                                                                                              |
| --------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `tab`                             | `context` (default) or `explore`                                                                     |
| `days`, `window`                  | Context period (14, 30, 60, 90; default 30) and before/after window in minutes (default 30)          |
| `impact_days`                     | The selected row's own period: 180, 365, 730, 1825 or 3650 days; absent follows `days`               |
| `metrics`                         | Shown metrics: `hrv`, `hr`, `stress` and up to 4 other metric names, e.g. `hr,stress,body_battery`   |
| `item`, `item_type`               | The selected row: its name and kind (`activity_type`, `location`, `meal_sensitivity` with flag id)   |
| `breakdown`                       | Break down by: `duration`, `time_of_day`, `sleep`, `type`, `year`, `people` or `field:<path>`        |
| `groups`                          | The words a data-field breakdown is grouped by, e.g. `flow,yin,stretch`                              |
| `lengths`, `hours`                | Length limits in minutes (default `15,30,60`) and time-of-day limits in hours (default `0,6,12,18`)  |
| `filter`                          | Session filters, e.g. `duration:15-30,30-60;sleep:none`; each key URL-encoded                        |
| `breakdown_metric`                | The metric the breakdown chart draws (`hrv`, `hr`, `stress` or a metric name); default stress        |
| `control`                         | `same_time` when **Compare with days without it** is ticked                                          |
| `mode`                            | Explore mode: `event` (default) or `continuous`                                                      |
| `trigger`, `outcome`              | Explore selectors as `kind:value`, e.g. `activity:alcohol`, `metric:sleep_score`, `sensitivity:<id>` |
| `outcome_source`, `outcome_value` | Event-mode outcome: `metric` or `tag`, and its name or pattern                                       |
| `lags`, `gap`, `denominator`      | Event-mode lag windows (default `24h,48h,7d`), collapse gap in days (default 3), `known` or `all`    |
| `lag_days`, `nutrition`           | Continuous-mode outcome lag in days (default 0) and `all` or `complete_only` nutrition days          |
| `start`, `end`, `explore_days`    | Explore regime: dates (YYYY-MM-DD), or the last N days (default 365)                                 |

An Explore link whose trigger and outcome are filled in runs the analysis once when it opens; changing the form afterwards only updates the URL until **Run analysis** is pressed.

## Meal sensitivities

The sensitivity flags you put on food items (gluten, dairy, alcohol, ...) can be analysed like anything else. Only a day you marked as a **complete meal log** says that a flagged food was _not_ eaten: on another day the meal may just not be logged.

**In Explore**, pick **meal sensitivity** and a flag in the trigger picker (both modes) or the outcome picker (Continuous mode). The daily value is the number of meals that day carrying the flag, counted on the meal's local date in your time zone; in Event mode a day with at least one such meal is an event. A day is known when it has a meal or is marked complete; there a day without a flagged meal counts as 0. Any other day is left out, not counted as 0. The axis reads "Meals with gluten (count)".

**The next night**: a night's sleep score (and Garmin's overnight HRV) is stamped on the day the night ends. So `lag_days: 1` (**Outcome lag (days)** 1) pairs the meals of a day with the sleep that follows that evening; `lag_days: 0` would pair them with the night before. "Do I sleep worse after gluten?" is trigger **meal sensitivity → gluten**, outcome **metric → sleep_score** (or `hrv_rmssd`), lag 1, and the binary trigger makes the group comparison the headline.

**In Context**, the **Meals** table has a row per flag carried by a meal in the period. Selecting one shows HRV, heart rate and stress in the window before and after each meal with the flag ("stress in the 2 hours after a meal with gluten" is the ±2 h window), with the Time of day and Sleep in the window breakdowns and filters; Length and data fields do not apply to a meal. Next to it is a **comparison**: the same analysis over the meals **without** the flag on days marked as a complete meal log, tabled as "Meals without gluten, on days with a complete meal log", with its n, and its changes counted among the comparisons the p-values are adjusted for. A completed day is the meal's local date in your timezone.

Over the API this is `activity_type=meal_sensitivity` with the flag id as the activity (`GET /correlations/activity-impact/:flag_id`, MCP `get_activity_impact`); the response names the flag in `activity` and carries the comparison in `comparison`. Articles offer it too: an article impact block of a meal sensitivity, or a correlation block with a meal sensitivity selector, shows readers the flag's name, and the editor and the article answers warn about that without blocking it (see [Sharing warnings](feed.md#sharing-warnings)). So does a dashboard impact card: it shows the flag's name, resolved when the card is read.

Combinations of flags, doses and confounders are not modelled.

## Event Probability (API / MCP only)

For questions like "Does coffee increase my chance of a headache?", the event probability analysis examines whether one event (the trigger) changes the likelihood of another event (the outcome) occurring within a configurable time window.

**Example:** Trigger = "exercise" tag, Outcome = "headache" tag, Lag windows = 12h, 24h, 36h, 48h.

The analysis returns:

- **Baseline probability**: How often the outcome occurs on any given day, regardless of the trigger.
- **Per-window probability**: How often the outcome occurs within each lag window after the trigger.
- **Relative risk**: The ratio of triggered probability to baseline. Values above 1.0 mean the trigger increases the outcome likelihood; below 1.0 means it decreases it.
- **Statistical significance**: A chi-squared test with p-value indicating whether the association is statistically significant or likely due to chance.

The default analysis period is 365 days to ensure enough data points for meaningful statistics.

## Generic Correlation (API / MCP only)

The most powerful analysis tool. It supports compound triggers (multiple conditions that must all be met) and flexible outcomes.

### Compound Triggers

You can combine multiple conditions with AND logic. Each trigger can specify:

- **What to match**: An activity type, tag, productivity category, or app name (regex patterns; see [how patterns match](../correlations.md#patterns)).
- **Minimum count**: How many times the trigger must occur within the window (default: 1).
- **Window**: Rolling window in days to count occurrences (default: 1 day).

**Example:** "On days when I do both exercise AND drink coffee (at least 2 cups), how does my sleep score compare to days without?"

### Outcome Types

Three types of outcomes can be analyzed:

**Tag outcomes**: Probability of a tag occurring after the trigger. Returns probability, relative risk, and chi-squared significance.

**Metric outcomes**: How a metric (weight, HRV, sleep score, etc.) changes. Supports aggregation methods (mean, min, max, last). Returns the metric value on trigger days vs. baseline days.

**Productivity outcomes**: Time spent in a screen time category or app. Returns total and average minutes per day, compared to baseline.

### Lag Windows

Configurable time windows (e.g., 24h, 48h, 7d) determine how far after the trigger to look for outcomes. Different windows can reveal delayed effects that wouldn't be visible in a short window.

## What Data It Needs

Correlation analysis requires **HRV and heart rate data** as the baseline metric. This comes from Oura, Garmin, or Health Connect. The richer your data, the more meaningful the correlations:

| For correlating with... | You need...                                                         |
| ----------------------- | ------------------------------------------------------------------- |
| Activities              | Exercise/sleep/meditation data from Oura, Garmin, or Health Connect |
| Locations               | Place visits from OwnTracks or Home Assistant                       |
| Productivity            | Screen time data from RescueTime or ActivityWatch                   |

Minimum data requirements vary by category: activities need at least 1 occurrence, locations need 30+ minutes of overlap, and productivity categories need 10+ minutes.

## How HRV Is Collected Per Category

Different categories sample HRV from different time windows:

- **Activities**: HRV/HR data during the activity (start to end time).
- **Locations**: HRV/HR data during the visit duration.
- **Productivity**: HRV/HR data during screen time record windows.

## Statistical Methods

| Method                      | Used for                               | Description                                                                                  |
| --------------------------- | -------------------------------------- | -------------------------------------------------------------------------------------------- |
| **Pearson correlation (r)** | Productivity categories                | Linear correlation between productivity score and HRV, heart rate or stress. Range: -1 to 1. |
| **Delta from baseline**     | All categories                         | Simple difference between the activity's mean HRV/HR and your overall baseline.              |
| **Relative risk**           | Event probability, generic correlation | Ratio of P(outcome given trigger) to P(outcome without trigger).                             |
| **Chi-squared test**        | Event probability, generic correlation | Tests whether the trigger-outcome association is statistically significant.                  |
| **Paired t-test**           | Before -> after change around sessions | Tests whether the change from the window before to the window after differs from zero.       |
| **Benjamini–Hochberg**      | Every table of several tests           | Adjusts each p-value for the number of comparisons in the same response.                     |

## Known Limitations

- Event probability and generic correlation are **API/MCP-only** -- they have no web UI. They are designed for AI-driven analysis (e.g., asking Claude "what's the probability of a headache after poor sleep?").
- The Pearson correlation coefficient requires at least 3 data points and only measures linear relationships. Non-linear associations won't be captured.
- Correlation does not imply causation. A strong correlation between two events might be caused by a third, unmeasured factor.
- Auto-sync is triggered in the background (fire-and-forget) — it never blocks correlation computation, so the analysis returns from existing data immediately. Newly synced data lands on the next request, so the first load after a stale period may reflect slightly out-of-date data.

## Time with people

The [people](people.md) your activities were with can be analysed too, and nothing about them
leaves your account.

**In Explore**, the **time with people** selector is the minutes per day of your activities with
anyone, or with one person. Overlapping activities count once, and every day is known (a day with
nobody is 0). "Do I sleep better on days I spend time with Anna?" is trigger **time with people →
Anna**, outcome **metric → sleep_score**, lag 1. An article cannot use this selector: published,
it would name the people you spend time with.

**In Context**, an activity's sessions can be broken down and filtered **With** a person: a group
per person, by name, and "No one". A session with two people is in both of their groups. The
dimension is offered once at least one session in the period has a person.
