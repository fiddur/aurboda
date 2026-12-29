# Correlations & exploratory analysis

Aurboda's correlation engine answers two kinds of question:

1. **Does trigger X precede flare/event Y?** — for presence-only outcomes such
   as a `headache` or `migraine` metric (rows only exist on "bad" days). This is the
   **event-outcome** mode.
2. **How does a daily quantity relate to another?** — e.g. "how does carb intake
   affect my sleep score?". This is the **continuous** mode.

Both are reachable from the **Analyze → Explore** page in the web app, the REST
API, and the MCP tools. All analysis is bucketed by **UTC calendar day**.

## Selectors

A _selector_ names any data dimension and resolves to event days, a daily value
series, and the set of days where its status is _known_:

| kind                                         | resolves from                                          | known days                                       |
| -------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------ |
| `tag` / `activity`                           | activities matched by `activity_type` (regex)          | every day in range (absence = no event)          |
| `metric`                                     | `time_series` entries (avg/sum per day)¹               | days with ≥1 entry (incl. explicit 0s)           |
| `nutrition`                                  | per-day meal totals (calories/protein/carbs/fat/fiber) | days with a meal **or** marked meal-log-complete |
| `productivity_category` / `productivity_app` | productivity minutes matched by category/app           | every day in range                               |
| `sensitivity` (`flag`: a flag id)            | meals per day carrying the sensitivity flag            | days with a meal **or** marked meal-log-complete |
| `people` (`person_id` optional)              | minutes per day of activities with people              | every day in range (absence = 0 minutes)         |

¹ The daily average of an instantaneous-sample metric (heart rate, stress, body
battery, respiration, SpO2) is time-weighted: per 5-minute bin, then across the
day's bins (see [Time-weighted averages](data-storage.md#time-weighted-averages)).

`GET /correlations/selectors` (MCP: `list_correlation_selectors`) lists the
available metrics, tags, activity types, nutrients, productivity categories,
sensitivity flags (`sensitivities`: value the flag id, label its name) and
people (`people`: first "Time with people" with value `""`, then one entry per
live, non-archived [person](features/people.md) with a linked activity, value
the person id).

A `people` selector is the time spent with [people](features/people.md): the
minutes per UTC day of the live activities with an end that have at least one
live person linked, or, with `person_id`, that person. Overlapping activities
count their union of time once, an activity over midnight is split between its
days, and an activity without an end counts nothing. Every day is known (a day
with nobody is 0). A deleted or unknown `person_id` is a `400` naming it (an error
from the MCP tool; `error_code` `unknown_people`, which the web reads as "a person no
longer listed"), as for a [people trigger](#people-triggers): an analysis of no
time would read as no effect. One merged into another reads as the person kept
(see [Merging](features/people.md#merging)). The axis reads "Time with people
(min)", or "Time with <name> (min)" with the name resolved when drawn. An article
correlation block may use a `people` selector too: readers see the person's name
(an archived person still reads by name, one merged into another by the kept
person's, a deleted one as "a person"), and the article answers
warn about it without refusing it (see
[Sharing warnings](features/feed.md#sharing-warnings)).

A `sensitivity` selector counts the meals carrying the flag, through their food
items' flags (resolved live) or the meal's own. Its known days are exactly the
`nutrition` rule: a day with a meal, or one marked meal log completed, is known
and 0 when no meal carried the flag; any other day is unknown, not 0. Its
complete days (`nutrition_completeness: "complete_only"`, `n_complete`) are the
days marked meal log completed. A meal counts on its **local date** in the user's time zone
(the day a meal log is marked complete), while the other selectors bucket by UTC day; the day
keys are the same dates. The selector stores the flag id, so a renamed
flag keeps its correlations; the axis label resolves the name ("Meals with
gluten (count)"). An article correlation block may use a `sensitivity` selector too;
readers see the flag's name, and the article answers warn about it without refusing it
(see [Sharing warnings](features/feed.md#sharing-warnings)). See
[Meal sensitivities](features/correlations.md#meal-sensitivities).

`tag` and `activity` both match `activity_type` by regex and behave identically —
tags were long ago merged into activities. The API still accepts both for
backward compatibility, but the web picker only offers **activity / tag** (one
option) to avoid the confusing duplicate; it autocompletes from every
`activity_type`, including former tags.

### Patterns

A selector's, trigger's or outcome's pattern (also `outcome_pattern`, `app` and `category`) is a
JavaScript regular expression of at most 500 characters, matched ignoring case. One that is not a
valid regular expression is searched for as plain text instead. Patterns run outside the server's
main thread with a time limit, and one that takes too long on the data matches nothing, and is not
tried again for ten minutes. An analysis takes at most 20 triggers.

## Event-outcome mode

Surfaced through `get_generic_correlation` / `POST /correlations/generic` with an
`event` outcome:

```jsonc
{
  "triggers": [{ "type": "activity", "pattern": "alcohol" }],
  "outcome": {
    "type": "event",
    "source": "metric",
    "metric": "headache",
    "threshold": { "op": "gt", "value": 0 },
    "collapse_gap_days": 3,
  },
  "lag_windows": ["24h", "48h", "7d"],
  "period_start": "2026-01-01", // regime scoping (optional)
  "denominator": "all", // see below
}
```

How it works:

- **Onset-collapsing.** Consecutive outcome days no more than `collapse_gap_days`
  apart (default 3) collapse into a single _onset_, so a 6-day flare counts once
  instead of six times.
- **Exposure.** A known day is _exposed_ when a trigger occurred within the lag
  window ending on that day (e.g. `48h` = the day itself plus the day before).
- **Effect.** Over the known-day denominator, the engine builds a 2×2 table of
  {onset, non-onset} × {exposed, unexposed} and reports, per lag window:
  - **`reverse_conditional`** — P(recent trigger | onset). _This is the headline_
    — the user's actual question ("when I get a headache, how often had I
    recently had a drink?").
  - **`base_rate`** — P(a known day is exposed), for comparison.
  - **`relative_risk`** with a 95% CI, **`risk_difference`**, and a **p-value**
    from Pearson's chi-squared (or Fisher's exact test when any expected cell < 5).
  - **`p_value_adjusted`** — the p-value adjusted over the lags of the analysis
    (Benjamini–Hochberg, see [Multiple comparisons](#multiple-comparisons));
    `event_outcome.comparisons` is how many lags were tested. The web marks a lag
    from the adjusted value.

### People triggers

A trigger of `type: "people"` is the time with people as an event: the day's minutes with
`person_id` (or, without it, with anyone), from the same computation as the
[`people` selector](#selectors) — the union of the activities with them per UTC day,
overlapping activities counted once. Like a `nutrition` trigger it is a daily value turned
into an event by `threshold` (default: more than 0 minutes), and needs an `event` outcome
(any other outcome is a `400`). `pattern` is not used.

```jsonc
{
  "triggers": [{ "type": "people", "person_id": "<person id>", "threshold": { "op": "gte", "value": 60 } }],
  "outcome": { "type": "event", "source": "metric", "metric": "headache" },
}
```

An unknown or deleted `person_id` is a `400` naming it, as for the Continuous-mode selector; one
merged into another reads as the person kept.
`min_count` / `window_days` and flagged windows work as for the
other types. `get_event_probability` takes no `TriggerCondition` (only an activity type or a
tag pattern), so it has no people trigger. In the web Explore page, Event mode offers
**time with people** as a trigger kind with the person select and an "At least … minutes"
input; the result is headed "Trigger: Time with <name>" or "Time with anyone".

Articles publish selectors, not triggers, so nothing about people triggers reaches an
article.

### Denominator: `known` vs `all`

The denominator is the set of days the analysis trusts as "outcome status known":

- **`known`** (default) — only days where the metric was actually logged. Correct
  for metrics that log explicit zeros (e.g. a daily Hälsa log), where a silent
  day genuinely is unknown.
- **`all`** — every day in the regime. Correct for **presence-only** metrics
  (`headache`), where you trust that within the scoped period a missing day
  means "no flare". Pair this with `period_start`/`period_end` to bound the
  regime to a behavioural era.

> The same trigger can be noise in one regime and significant in another, and the
> effect can swing purely from denominator and period choices. Choose the
> denominator that matches how the outcome was logged, and scope the regime to a
> period where that assumption holds.

## Continuous mode

Surfaced through `get_metric_correlation` / `POST /correlations/continuous`:

```jsonc
{
  "trigger": { "kind": "nutrition", "nutrient": "carbs" },
  "outcome": { "kind": "metric", "metric": "sleep_score" },
  "lag_days": 1, // outcome measured 1 day after the trigger
  "period_days": 180,
}
```

It aligns the two daily series on days where **both** sides are known (a missing
value on a known day defaults to 0, e.g. a meal-log-complete day with no carbs),
optionally shifting the outcome forward by `lag_days`, and returns Pearson
(`pearson`, with a two-sided `pearson_p`) and Spearman coefficients plus the
aligned series for plotting. The web UI draws a scatter with a regression-line
overlay, axis labels with units, and the `r / ρ / n / p` annotation; for a binary
trigger it switches to a present-vs-absent **box plot** (a scatter would collapse
to two vertical lines). The event-onset table is accompanied by a per-lag
**relative-risk chart** with 95% CI whiskers and an RR=1 reference line.

### Binary/presence trigger — `group_comparison`

A Pearson r on a **binary or presence** trigger (e.g. `hot_bath` → `sleep_score`,
where the trigger is 0/1 each day) is misleading — every point sits at x=0 or
x=1. So the response also includes a `group_comparison` that answers the question
users actually mean, _"how much does X change Y?"_, by splitting the outcome into
the days the trigger was **present** (value > 0) vs **absent** (value 0):

- `mean_with` / `mean_without` and their `difference`;
- `cohens_d` (pooled effect size);
- a `welch` two-sample t-test (`t`, `df`, `p_value`);
- a `mann_whitney` U test (`u`, `p_value`, `rank_biserial` effect size);
- `n_with` / `n_without`, and `trigger_is_binary` (true when every aligned
  trigger value is exactly 0 or 1).

`group_comparison` is `null` when there is no split to compare (the trigger is
present on every aligned day or on none). The web UI makes the group comparison
the **headline** when `trigger_is_binary` (and flags the correlation coefficient
as misleading there), and otherwise shows it beside the correlation along with a
plain-language strength verdict and a small-sample caution.

### Nutrition completeness

Nutrition days come in two flavours: **nutrition-complete** days (at least one
meal with a real logged value for the nutrient being correlated) and
**flag-only** days (a meal logged with no macros, which sums to 0 and otherwise
reads as a noisy zero). Completeness is keyed per-nutrient — a day that logged
calories but never tracked fiber is complete for `calories` but not for `fiber`.
When either side of a continuous correlation is a `nutrition` selector:

- the response always reports `n_complete` — of the `n` aligned pairs, how many
  are nutrition-complete on every nutrition side (null when no side is
  nutrition), so the UI can show "n=104 (47 with full nutrition)";
- `nutrition_completeness: "complete_only"` (request body, default `"all"`)
  drops the flag-only pairs entirely so they don't dilute the correlation.

Completeness is independent of the event-mode `denominator` knob (which governs
known-vs-all days for presence-only _outcomes_).

## HRV context

`get_hrv_activities_correlation` / `GET /correlations/hrv-activities` summarises
the autonomic context (mean HRV, heart rate and stress, with baseline deltas)
around each activity, location and productivity category, and correlates the
productivity score against HRV, heart rate and stress.

Productivity categories carry `correlation_coefficients`: the Pearson r of the
productivity score with each of `hrv_rmssd`, `heart_rate` and `stress_level`
(null when fewer than 3 paired values or no variation). Not everyone records
continuous HRV throughout the day, so heart rate or stress (which are denser)
often give the meaningful one. The older single `correlation_coefficient` is
still returned, for the metric named by `context_metric` (request parameter,
default `hrv_rmssd`, echoed back in the response). The web Context tab does not
send `context_metric`: it shows r for each metric whose checkbox is on (HRV,
Heart rate, Stress, and any extra metric below).

## Other metrics (extras)

Besides HRV, heart rate and stress, the same before/during/after analysis runs
on up to 4 other metrics, named in `metrics` (REST: a comma list,
`metrics=body_battery,respiratory_rate`; MCP: an array). Each is fetched, binned
to 5 minutes and summarised exactly like the three. The three keep their own
fields; the extras come back in maps keyed by metric name, and only when
`metrics` is given, so a request without it gets the same response as before:

- `hrv-activities`: every row has `metrics.<name>` with `mean`, `stddev`
  (during), `delta_from_baseline` and `effect`; productivity rows also
  `correlation_coefficient` (r of the productivity score with that metric). The
  top-level `metric_baselines.<name>` is the period average.
- `activity-impact`: `metric_effects.<name>` and, on each `timeline` bucket,
  `metrics.<name>`.

More than 4 names, a name that is not a metric name (`[a-z][a-z0-9_]*`, at most
50 characters), one of the three always analysed (`hrv_rmssd`, `heart_rate`,
`stress_level`, or their result keys `hrv`, `hr`, `stress`), or a cumulative
metric (`steps`, `distance`, `floors_climbed`, `calories_active`,
`calories_total`: a 5-minute mean of a running total means nothing) is a 400
(an error from the MCP tools). An unknown or sparse metric is
accepted and comes back with nulls.

`GET /correlations/impact-metrics?period_days=30` (MCP `list_correlation_selectors` with
`kind: "impact_metrics"`) lists the candidates: every metric, built-in or custom, that is not cumulative
and not one of the three, and that is recorded around the clock, so there is
data before and after a session. The rule is coverage, not sample count: data on
at least 3 days of the period, and on the days that have data a median of at
least 48 covered quarter hours (15-minute slots, epoch-aligned, with at least
one sample; 48 is half of the day), counted per UTC day over all sources. A
metric recorded only during workouts or sleep (often respiration rate) can have
thousands of samples a day yet leave every before/after window empty, so it
does not qualify; nor do daily values (resting heart rate, sleep scores, most
manual logs). Each is `{ metric, label, unit, coverage_hours_per_day,
samples_per_day }` (medians over the days with data; coverage is the quarter
hours divided by 4), sorted by coverage, then samples. A custom metric's label
is its name in words, never its description.

## Context analysis (Analyze → context tab)

Each row of the context tables (activities, locations, productivity categories)
answers three questions about HRV, heart rate and stress:

1. **During** (`mean_*`): what is the metric while it is going on?
2. **vs avg** (`*_delta_from_baseline`): how does that compare with the average
   over the whole period (`baseline`)?
3. **Change** (`hrv_effect`, `hr_effect`, `stress_effect`): how does the metric
   move from the `window_minutes` before to the `window_minutes` after?

The window `W` is chosen on the page with the window selector next to the period
selector: ±30 min (default), ±1 h, ±2 h, ±4 h, ±8 h, ±12 h or ±24 h. It drives
both the tables' **Change** column and the chart. It is a page setting, not a
saved one.

Clicking a row draws the before/during/after chart for the same row, and both
come from one computation (`apps/backend/src/services/correlations/impact.ts`),
so the summary lines under the chart show the same numbers as the row's
**Change** cells.

How the numbers are made:

- **5-minute bins.** Each series (`hrv_rmssd`, `heart_rate`, `stress_level`) is
  resampled to 5-minute bins aligned to the epoch; a bin is the mean of its
  samples. Everything downstream reads bins, so a densely recorded stretch (1 Hz
  heart rate during a workout) weighs the same per minute as a sparse one. The
  period average (`baseline`) is the mean over the bins inside the period.
  Activity impact bins in the database (`getBinnedTimeSeries`), so a request
  reads about 26 000 bins per metric for 90 days rather than every raw point;
  the overview bins in Node (`binSeries`), since its productivity correlation
  needs the raw points. Both bin by the same rule, which a test pins.
- **Series reach past the period.** The three series are fetched from
  `start − W` to `end + W`, so the first and last sessions of the period get
  full windows. Activities, visits and productivity are still taken from the
  period only, and the baseline still uses only the bins inside it.
- **Activities as shown.** Every correlation reads activities the way the
  activity pages show them, after overrides and merges: a synced row an
  override (a manual edit or a retyping rule) replaced counts only under the
  override's type, and the same session from two sources is one activity.
- **Sessions.** Entries of the same group (one activity type, one location, one
  productivity category) that overlap or are at most 10 minutes apart are merged
  into one session, so the same session from two sources, or back-to-back
  entries, count as one occurrence. A session shorter than 5 minutes, a
  point activity (no end time) included, counts as 5 minutes, so it always
  holds one bin. Before #1589 the table used ±30 minutes around a point
  activity as its "during", so "during" values for point activities are not
  comparable with numbers from before that change.
- **Clipped windows.** Before is `[start − W, start)`, after is
  `[end, end + W)`, each clipped to the neighbouring sessions of the same group,
  so one session's "after" never reaches into the next session. A window that
  ends where a session begins leaves out the 5-minute bin that session starts
  in, since that bin holds samples from the session itself.
- **Timeline buckets.** The chart's `timeline` splits each side of the window
  into 2 buckets when `W` is under an hour and 4 otherwise (30 min → 15-minute
  buckets, 4 h → 1-hour buckets, 24 h → 6-hour buckets), clipped to the
  neighbouring sessions like the windows themselves.
- **Per-session averaging.** Every mean is the mean of per-session means, and
  `stddev` is across sessions, so a long or densely sampled session counts once.
- **The paired change.** Over the sessions with data both before and after
  (`paired_occurrences`): `before_mean`, `after_mean`, `change`
  (= `after_mean − before_mean`, the mean of per-session differences),
  `change_stddev`, and `p_value` from a paired t-test
  (`t = mean_d / (sd_d / √n)` on `n − 1` df). `p_value` is null with fewer than
  3 pairs or when every difference is the same. `p_value_adjusted` is that
  p-value adjusted over every change in the same response (see
  [Multiple comparisons](#multiple-comparisons)), and the web page colours a
  change only when `p_value_adjusted < 0.05`.

Caveats: occurrences close in time are not independent, so the p-value is
optimistic; and a window that crosses a time of day picks up the daily rhythm
(heart rate rising in the morning, say) as well as the activity's own effect.
The longer the window, the more it does: a few hours after an evening session
is mostly sleep. The page says so whenever the window is 2 hours or more. There
is no time-of-day correction.

API:

- `GET /correlations/hrv-activities?period_days=30&window_minutes=30`
  and MCP `get_hrv_activities_correlation` (`window_minutes`, 10–1440, default
  30; `metrics`, see [Other metrics](#other-metrics-extras)). The response
  echoes `window_minutes`. Productivity rows carry
  `correlation_coefficients` (r per metric); the optional `context_metric`
  only picks which of them fills the legacy `correlation_coefficient`.
  An activity type's row counts its own activities and those of every subtype
  (a type whose `parent_type` chain reaches it, at any depth), merged into
  sessions together, so the same session logged under parent and subtype is one
  occurrence. A parent row exists even when only its subtypes were logged, and
  then carries `includes_subtypes`: the contributing subtype names, sorted. Rows
  that count only their own type omit it. Subtype rows are unchanged.
- `GET /correlations/activity-impact/:activity?activity_type=activity_type&period_days=30&window_minutes=30&match=exact`
  and MCP `get_activity_impact` (`window_minutes`, `match`, `metrics`). `match` is
  `contains` (default: every name containing `activity`, case-insensitive) or
  `exact` (the grouping key the context table uses). For `activity_type` and
  `tag`, an activity also matches when any ancestor of its type matches the same
  rule, so the parent counts as many occurrences as its table row. With
  `contains` the rule is applied to each ancestor's name as well: `run` selects
  every subtype of any type whose name contains `run`, whatever the subtype is
  called (`intervals` under `running`). `timeline` is an ordered
  array of buckets, `{ phase, start_offset_minutes, end_offset_minutes, hrv, hr,
stress }`: the before buckets oldest first, then `during`, then the after
  buckets. Offsets of before buckets are relative to the session start
  (negative, e.g. `-240 … -180`), offsets of after buckets relative to the
  session end, and `during` has both offsets `0`. So `window_minutes=240` gives
  9 buckets and `window_minutes=30` gives 5. The older `*_timeline` objects are
  kept for compatibility: their keys name the default 30-minute window, and
  `before30min`/`after30min` are the outer half of the window and
  `before15min`/`after15min` the inner half, whatever `window_minutes` is.
  `occurrences` counts merged sessions. `start` and `end` (ISO 8601 datetimes,
  given together) fix the analysed period instead of the last `period_days`
  days: `start` inclusive, `end` exclusive. One without the other, or a `start`
  not before `end`, is a 400 (an error from the MCP tool). An article's impact
  block uses this with `match=exact` and its own window; one of
  `meal_sensitivity` is labelled "Impact of meals with <flag name>".
- `GET /correlations/impact-metrics?period_days=30` and MCP
  `list_correlation_selectors` with `kind: "impact_metrics"`: the metrics dense enough to pass as `metrics`.

`period_days`, on these and on every other correlation route and tool
(`event-probability`, `generic`, `continuous`), is a whole number of days from
1 to 3650; anything else is a 400 (an error from the MCP tools).

### Breaking down and filtering an activity's impact

`GET /correlations/activity-impact/:activity` and MCP `get_activity_impact` can
split the sessions into groups along one **dimension** (`breakdown`), keep only
some of them (`filters`), and list what can be split by (`include_dimensions`).
Everything is opt-in: without these parameters the response is what it was,
plus `total_occurrences`.

Sessions and their windows are formed first, over every matching occurrence,
exactly as above. Groups and filters then only **select among those sessions**:
a session left out by a filter, or in another group, still clips its
neighbours' before and after windows. A selection is analysed exactly like the
whole (effects, timeline, legacy `*_timeline`).

Dimensions:

- **`duration`**: the merged session's length in minutes, in buckets cut at the
  `duration_buckets` limits (default `15,30,60`; 1–6 ascending whole minutes,
  1–1440). Keys `0-15`, `15-30`, `30-60`, `60-`; a bucket holds
  `min ≤ minutes < max`.
- **`time_of_day`**: the local clock time the session starts at, in `tz` (REST
  parameter, MCP tool timezone; default the user's device timezone), daylight
  saving included. `time_buckets` (default `0,6,12,18`; 1–6 ascending whole
  hours, 0–23) cut the 24-hour circle, the last bucket wrapping to the first:
  `6,22` gives `6-22` and `22-6`. One limit is one bucket covering the day.
- **`sleep`**: whether an activity of type `sleep` or `nap` (or a subtype)
  overlaps the full window before (`[start − W, start]`) or after
  (`[end, end + W]`) by at least 5 minutes. Keys `none`, `before`, `after`,
  `both`. The analysed occurrences never count as sleep. Sleep is looked for
  from a day and a window before the period to a window after it.
- **`type`**: the activity type of the session's occurrences, so a parent's
  sessions split by subtype (and the parent itself). A merged session with two
  types counts under each. Labels are the types' display names. Listed only for
  `activity_type` and `tag`.
- **`year`**: the four-digit calendar year the session starts in, in `tz`
  (`2024`). Mostly useful with a long `period_days`.
- **`people`**: who the session was with ([people](features/people.md) linked to
  any of its activities). The key is the person id, labelled by the person's
  current name; a session with nobody is `(none)` ("No one"). A session with
  several people counts under each of them, as multi-value fields do. Listed only
  for `activity_type` and `tag`, and with `include_dimensions` only when at
  least one session has a person. People are read only when the dimension is
  asked for (breakdown, filter or `include_dimensions`).
- For `activity_type=meal_sensitivity` (meals carrying a sensitivity flag, each
  a point occurrence at the meal's time) only `time_of_day`, `sleep` and `year`
  are listed; a meal has no length and no data fields.
- **`field:<path>`**: a data field of the activity type, a scalar
  (`field:session_name`) or an item of a list field (`field:sets.exercise`,
  grouped by normalized value as the sessions view groups them). The key is the
  value (a value spelled `(other)` or `(none)` gets the key `=(other)` or
  `=(none)`, so it stays apart from those groups); a session without one is `(none)`. A merged session with several
  distinct values is counted under each of them, so group counts can add up to
  more than `occurrences`. Fields are read only for `activity_type=activity_type`;
  for other kinds every session is `(none)`.
  In a breakdown, a value with fewer than 3 of the kept sessions, and every value
  past the cap of 12, is folded into one `(other)` group ("Other"): the sessions
  with such a value. When only one value would fold, it keeps its own group in
  that place instead. `(none)` stays its own group.
  `field_groups` groups the values by words instead: one group per word, of the
  sessions with a value that contains it, ignoring case and accents (`flow`
  finds "Evening Flów"). Sessions with a value that contains none of the words
  are in `(other)`, sessions with no value in `(none)`. A session counts under
  every group it matches, so a value with two of the words, or a merged session
  with a matching and a non-matching value, is in each. Word groups are never
  folded, however small; empty ones are left out. REST takes the words
  comma-separated (1–8, each at most 50 characters with a letter or digit, not
  `(other)` or `(none)`; trimmed, blank ones dropped, the same word folded kept
  once), MCP an array: `&breakdown=field:session_name&field_groups=flow,yin,stretch`,
  or `"field_groups": ["flow", "yin", "stretch"]`. `field_groups` without a
  `field:` breakdown, or with bad words, is a 400 (an error from the MCP tool).
  `(other)` and the words are not filter keys: filters take the values as
  `dimensions[]` lists them.

`filters` (REST) is one string: filters separated by `;`, each
`<dimension>:<key>,<key>` with every key URL-encoded (a field dimension's own
colon belongs to the dimension), then the whole parameter URL-encoded again as
usual. A session passes a filter when it has any of its keys and must pass every
filter; the same dimension twice merges its keys. Over MCP `filters` is an array
of `{ dimension, keys }`. Bad bucket limits or a malformed filter string are a
400 (an error from the MCP tool). For example, yoga sessions under 30 minutes
without sleep around them, broken down by session name:

```
GET /correlations/activity-impact/yoga?activity_type=activity_type&match=exact
    &breakdown=field:session_name
    &filters=duration%3A0-15%2C15-30%3Bsleep%3Anone
```

The response adds:

- `total_occurrences`: sessions before filters; `occurrences`,
  `avg_duration_min`, the effects and timelines describe the ones kept.
- `breakdown` (with `breakdown`): `{ dimension, label, groups, omitted_groups }`,
  each group `{ key, label, occurrences, avg_duration_min, hr_effect,
hrv_effect, stress_effect, metric_effects?, timeline }` over the kept
  sessions in that group. Only non-empty groups are listed, at most 12; the rest
  are counted in `omitted_groups`. A field keeps `(none)` (counting toward the 12) and folds its small and surplus values into `(other)`, so its
  `omitted_groups` is always 0.
- `dimensions` (with `include_dimensions=true`): `duration`, `time_of_day`,
  `sleep`, `type` and `year` (these two only with at least two groups; a
  request for them is still answered), `people` (only when a session has a
  person), then, for `activity_type=activity_type` when a type named `activity` has a data schema, each categorical
  scalar field and categorical list-item field. Each lists its groups with
  `occurrences` counted **before** filters, so the counts stay put while filters
  change: every bucket for duration and time of day, the non-empty groups
  otherwise, at most 50 (`omitted_groups` for the rest).

Group order: duration and time buckets in limit order; sleep as none, before,
after, both; types and field values by session count, then name, with
`(other)` then `(none)` last; with `field_groups`, the words in the order given,
then `(other)`, then `(none)`; years ascending.

Caution: the more groups, the fewer sessions each holds, and among many small
groups a few will show a "clear" change (p < 0.05) by chance alone. The adjusted
p-value (see [Multiple comparisons](#multiple-comparisons)) takes the number of
groups into account, but a lone striking group is still a hint to check over a
longer period, not a finding.

### Same-hours control (`control=same_time`)

A metric changes over the day by itself, so an activity's before → after change
mixes its effect with the daily rhythm: stress falls in the evening and heart
rate drops at night whether or not there was yoga. `control=same_time` (REST
query, MCP `control: "same_time"`) separates the two. It is opt-in; without it
the response is unchanged.

- **Control days.** For each session, the same local clock interval on each of
  the 7 days before and the 7 days after it. The shift is in calendar days in
  `tz` (or the user's timezone), so the clock time holds across a daylight saving
  change.
- **Skipped days.** A day is left out when any occurrence of the analysed
  activity (merged into sessions as usual) overlaps the shifted span
  `[start − W, end + W]`. That includes occurrences in a flagged window and
  occurrences up to 7 days and a window outside the period, read for this
  alone. With a window of 12 hours or more the days right next to a session drop
  out, since the session itself falls in their span.
- **Windows.** A control day uses the session's own windows shifted by the
  day: the before and after windows already clipped at the neighbouring
  sessions, every timeline bucket, and the session's span as "during". So the
  clock interval is exactly the session's.
- **Sleep.** With a `sleep` filter, a control day counts only when its own
  sleep key (computed over its shifted span exactly as a session's) passes every
  sleep filter; in a `sleep` breakdown group it must also equal the group's key.
  Other dimensions belong to the session, and its control days inherit them.
- **Averaging.** For the change, a session's control before and after are the
  means over its days with data on both sides of their window means; the
  control's change is then paired across sessions. For the line, the 5-minute
  bins of all of a session's days in a bucket are pooled (so `sample_count` is
  every bin used), and the per-session means are averaged across sessions, as
  the sessions' own timeline is.
- **Difference.** A session pairs when it has data on both sides itself and its
  control has at least one day with data on both sides. The difference is the
  mean per-session difference of the session's change and its control's change,
  with a paired t-test over those sessions.

The response, and every `breakdown.groups[]` (not the meal `comparison`), then
carries `control`: `days` (control days used, counted per session: days with data
before and after for at least one metric), `occurrences` (sessions with one),
`hrv_effect` / `hr_effect` / `stress_effect` / `metric_effects` (the before →
after change on the control days), `hrv_difference` / `hr_difference` /
`stress_difference` / `metric_differences` (`session_change`, `control_change`,
`difference`, `difference_stddev`, `paired_occurrences`, `p_value`,
`p_value_adjusted`), and `timeline` (the control line, the same buckets as
`timeline`). `control` is there whenever it was asked for, with zero counts and
null effects when no session has a control day.

The differences join the response's p-value family. The control's own effects do
not: they describe the daily rhythm and test nothing about the activity, so they
keep their raw `p_value` and have no `p_value_adjusted`.

```
GET /correlations/activity-impact/yoga?activity_type=activity_type&match=exact
    &window_minutes=120&control=same_time
```

## Multiple comparisons

A table of results is many tests at once: at p < 0.05, about one in twenty
comparisons passes by chance even when nothing is going on. Wherever one response
carries several tests, each p-value comes with a **Benjamini–Hochberg** adjusted
one, computed over the tests of that response, and the response says how many
there are:

| Response                                              | Family                                                                                                                                                                               | Count                       |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------- |
| Context tables (`/correlations/hrv-activities`)       | every paired change with a p-value: all rows of all three tables, every metric                                                                                                       | `comparisons`               |
| Activity impact (`/correlations/activity-impact/...`) | the paired changes of the whole and of every breakdown group (`(other)` and `field_groups` words included), every metric, and with `control` the difference from the control of each | `comparisons`               |
| Generic correlation with an event outcome             | the lag windows                                                                                                                                                                      | `event_outcome.comparisons` |

`p_value` stays the raw p of the one test; `p_value_adjusted` is the one to compare
with 0.05. Benjamini–Hochberg controls the false-discovery rate: among the results
called notable at adjusted p < 0.05, about 5 % or fewer are expected to be chance.
It was chosen over Bonferroni, which controls the chance of even one false finding
and would hide nearly every real effect in a table of dozens of rows; it is also
robust to the positive correlation between rows built from the same days.
The family is the response, so the same activity's change can be notable in its own
impact chart (a few comparisons) and not in the context table (many). Comparisons
with too few pairs to test (fewer than 3) get no p-value and do not count. The
continuous analysis (Pearson, Spearman, Welch, Mann–Whitney) tests one hypothesis
several ways and is not adjusted.

## Flagged windows (`exclude_from_baseline`)

Some stretches diverge from everyday life in every way at once: a festival, a retreat, a family
gathering. Food, sleep timing, social load, alcohol and exercise all change together, and treated as
ordinary days they pollute every baseline and correlation. An activity whose `data` holds
`exclude_from_baseline: true` (whatever its type; a `gathering` type with that field in its
`data_schema` is one way to set it) flags its span `[start_time, end_time)` as such a window. An
activity without an end flags nothing.

The analyses leave the flagged windows out by default. One shared helper reads the flagged activities
overlapping the analysed range once per query (`services/flagged-windows.ts`), and each analysis drops
its own inputs:

| Analysis               | REST / MCP                                                           | What is left out                                                                                                                                                                           |
| ---------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Baseline               | `GET /correlations/baseline`, `get_baseline`                         | HRV, resting HR and stress samples inside a window                                                                                                                                         |
| HRV context            | `GET /correlations/hrv-activities`, `get_hrv_activities_correlation` | samples inside a window, and the activities, place visits and app spans starting in one                                                                                                    |
| Activity impact        | `GET /correlations/activity-impact/:activity`, `get_activity_impact` | the 5-minute bins and the occurrences starting in a window                                                                                                                                 |
| Generic correlation    | `POST /correlations/generic`, `get_generic_correlation`              | activities, app spans and metric samples in a window, and the days a window overlaps (from the baseline days and the compound-trigger days; for an `event` outcome from the analysed days) |
| Continuous correlation | `POST /correlations/continuous`, `get_metric_correlation`            | the UTC days a window overlaps, on either side of a pair                                                                                                                                   |
| Metric trend           | `GET /trends`, `get_trend` (`source_type: metric`)                   | samples inside a window; a day left without samples is skipped rather than counted as zero                                                                                                 |

With `control=same_time` the activity impact reads its bins over the period widened by the control
span, so the bins of a control day in a flagged window are left out too, and `excluded_points` then
counts the bins over that widened range.

Each takes `include_flagged` (default false) to keep the windows, for studying them themselves. When a
window overlaps the analysed range, the response carries `flagged_exclusion`: the `windows` (activity
id and type, start and end), and `excluded_points` (samples, bins, activities, visits and app spans
left out) or `excluded_days` (days left out of a per-day analysis), or both. Stored samples are counted
from every source.

Raw views keep the windows. `GET /metrics/bucketed` and `query_metrics` with `bucket` take the opt-in
`exclude_flagged` instead, and the daily summary shows the flagged activity and everything during it as
usual: it describes the day rather than analysing it. Activity-type, screentime, measure and
heart-rate zone trends, event probability, goals, and the shared dashboards, articles and feed posts that compute an analysis
on the server keep the windows too.

## Statistics notes

- Chi-squared p-values are exact for 1 degree of freedom (`erfc(√(χ²/2))`). A
  previous approximation (`exp(-0.5·χ²)`) was inaccurate and has been replaced.
- Fisher's exact test (two-sided) is used automatically for small expected cell
  counts.
- Relative-risk CIs use the Wald log-RR standard error; they are omitted when an
  outcome cell count is zero.
- The Welch t-test p-value uses the two-sided Student-t distribution
  (`I_{df/(df+t²)}(df/2, ½)` via the regularized incomplete beta); Mann–Whitney
  U uses a tie-corrected normal approximation. Both are omitted (`null`) when a
  group has fewer than two values or no variance.
- `pearson_p` is the two-sided significance of the Pearson r via the t-transform
  `t = r·√((n−2)/(1−r²))` on `n−2` df; null with fewer than 3 pairs, 0 for a
  perfect correlation.
- A `metric` outcome of `get_generic_correlation` (`POST /correlations/generic`)
  pools the samples after each trigger and on the baseline days. For a
  time-weighted metric they are averaged per 5-minute bin first, so the mean and
  `stddev` are over bins (`bin_count`), while `sample_count` stays the raw
  sample count (see [Time-weighted averages](data-storage.md#time-weighted-averages)).

## Performance

Analysis is day-level with linear exposure sweeps, so multi-year regimes
(2000+ days) run without timing out.

The activity impact reads each metric once, over the period and a window on
each side; with `control=same_time` the range widens by 7 days and an hour
(daylight saving slack) on each side, still one read per metric and never one
per window. Each window then sums its bins from a prefix-sum array with two
binary searches.

External data syncs (Oura, RescueTime, calendars) are triggered
**fire-and-forget** before the analysis rather than awaited — a first or stale
sync makes live HTTP calls that can take many seconds, long enough to blow the
request timeout regardless of how small the analysis window is. The triggering
request therefore reads from data already in the database (so it may miss the
most recent few minutes); the sync warms the data for the next request. This is
the same pattern the rest of the query layer uses.
