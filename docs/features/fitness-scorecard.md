# Fitness scorecard

The fitness scorecard gathers the results of a set of fitness tests, such as a jump, a grip, a hang
or a VO2 max, into one place and scores each against a reference: 100 points means "reasonably fit"
for that test. The tests are grouped into areas (power, strength, aerobic capacity, ...); an area's
score is the mean of its tests, the fitness score the mean of the areas.

A scorecard holds no results of its own. Each row reads a result Aurboda already has, a metric
sample or a logged strength set, so a test is "taken" by logging it the usual way: a broad jump as a
`broad_jump` sample, a dead hang as a timed set of the Dead Hang exercise. The scorecard is computed
on read, so it always follows the data as it is now.

A user has one scorecard. It can be written from scratch or started from a [template](#the-template).

## A row

| Field                | What it does                                                                                                                  |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `source`             | Where the value comes from: a metric, or a strength record (see below)                                                        |
| `paired_source`      | The right side of a left/right test (`source` is the left), of the same kind                                                  |
| `window_months`      | How many calendar months back a result counts, 1 to 60 (default 12)                                                           |
| `better`             | `higher` (default) or `lower`                                                                                                 |
| `reference`          | The value that scores 100 points; without one the row shows its value and scores nothing                                      |
| `minimum`            | A mark shown on the row (`below_minimum`); never part of the score                                                            |
| `zero_at`            | The value that scores 0 points                                                                                                |
| `remind`             | Notify before the result the row stands on leaves its window (default true); see [Reminders](#reminders)                      |
| `remind_days_before` | How many days before that the notification comes, 1 to 180 (default 30 days, or a quarter of the window when that is shorter) |

**Sources.** A **metric** source names any metric (built-in, custom or from the [metric
catalogue](metric-catalog.md)) and picks the `latest` sample in the window (default) or the `best`
one (highest, or lowest when lower is better; the later on a tie); `sources` limits it to some data
sources. A **record** source reads the logged sets of `strength_training` and its sub-types: the
best `e1rm` (Epley, `weight × (1 + reps / 30)`, no rep cap), `max_weight`, `max_time` (seconds) or
`max_reps` over the working sets (warm-ups are out) of one exercise, the later session on a tie. The
exercise is an `exercise_key` of the [exercise catalogue](exercise-catalog.md), which counts every
logged name that resolves to that entry through the user's [exercise
identities](activity-types.md#exercise-identities), or an `exercise_name` for an exercise the
catalogue lacks, matched ignoring case. A record is always the highest, whatever `better` says.

**Window.** A result counts from its time (the sample's, or the session's start) for `window_months`
calendar months (`expires_at`). With nothing in the window, the row has no value and shows the
latest (or best) older result as `expired`.

**Levels.** A `reference` or `minimum` is a `value`, or a `female` and/or `male` level used by the
user's sex setting (falling back to `value`), optionally `per` height (multiplied by the height in
cm) or `per` bodyweight (by the bodyweight in kg), each the latest sample at or before the moment
scored. A level that needs a sex, a height or a weight the user has not given is not resolved, and
the row lists it under `missing`.

**Points**, with a value and a resolved reference `r`:

- with `zero_at` `z`: `100 × (value − z) ÷ (r − z)`, a straight line through both, either way;
- otherwise, higher is better: `100 × value ÷ r`;
- otherwise, lower is better: `100 × r ÷ value`.

Points are clamped to 0..200 and whole.

**Pairing.** Both sides are valued the same way and the row takes the weaker one; `sides` lists
those that have a value, and `side_difference_percent` the difference between them as a share of
the larger, when both are above 0 (a share means nothing for a value that can be 0 or negative,
such as a gap that has closed).

## Reminders

A row stands on one result for `window_months`; when that result leaves its window the row's points
drop (or the row has no value at all). That is when a retest is worth it, and the only time Aurboda
notifies: improving in ordinary sessions never does, since the row then stands on the newer result.

- **When.** A `scorecard_retest` [notification](notifications.md#fitness-scorecard) comes
  `remind_days_before` days (default 30 days, or a quarter of the window when that is shorter: 7 days
  for a 1-month window, 15 for 2 months, 22 for 3) before the `expires_at` of the result the row stands on,
  whether the row counts the latest value or the best of the window (for a left/right test, the side
  it stands on). It comes once per result: a row reminded about a result is not reminded about it
  again, and is reminded anew once it stands on another result that comes due.
- **Folded.** When one row is due, every other row whose reminder falls within the next 7 days comes
  in the same notification, so the tests due in one week are one notification, the earliest first.
- **The fallback.** A one-test notification says what the row falls back to after the result leaves:
  the next best result still inside the window, or that the test then has no result. A latest-value
  row always has none.
- **A retest answers it.** An unread retest notification is marked read by itself once none of its
  rows stands on the result it named any more (a newer result, the test removed, or no value).
- **Once a day from 08:00** in the user's time zone, checked by the reminder scheduler.
- **Turning it off.** Per test, uncheck **Remind me before the result leaves the scorecard** in the
  test editor (`remind: false`); as a whole, turn off **Fitness scorecard** under Reminders in the
  notification settings.

## The score

An area's score is the mean of its rows' points, each counted with at most 125, so one outstanding
test cannot carry an area. Rows without points (no value, no reference, a level missing) are left
out; an area with none has no score. The fitness score is the mean of the area scores there are
(`areas_scored` of `areas_total`, the areas that have a row), `null` when there are none. Means are
taken over unrounded scores and rounded at the end.

## The template

`galpin`, "Galpin's fitness assessment": the tests of the yearly assessment Andy Galpin describes on
the Huberman Lab guest series (episode 1, 2023) that Aurboda can read today, and a mobility battery
scored against published norms. Every row looks back 12 months.

| Area                  | Test                                 | Source                                                                 | Reference (100 points)                                       | Minimum                    |
| --------------------- | ------------------------------------ | ---------------------------------------------------------------------- | ------------------------------------------------------------ | -------------------------- |
| Power                 | Broad jump                           | `broad_jump`, best                                                     | Your height                                                  |                            |
| Power                 | Vertical jump                        | `vertical_jump`, best                                                  | Men 61 cm, women 52 cm                                       |                            |
| Strength              | Grip strength                        | `grip_strength_left` / `_right`, best, the weaker                      | Men 60 kg, women 35 kg                                       | Men 40 kg                  |
| Strength              | Dead hang                            | Longest Dead Hang                                                      | 60 s                                                         | 30 s                       |
| Strength              | Leg extension                        | Best e1RM of the seated leg extension machine                          | Your bodyweight                                              |                            |
| Strength              | Goblet squat hold at half bodyweight | Longest Goblet Squat Hold                                              | 45 s                                                         |                            |
| Muscle mass           | Fat-free mass index                  | `ffmi_normalized`, latest                                              | Men 20, women 18                                             |                            |
| Muscular endurance    | Push-ups                             | Most push-ups in a set                                                 | Men 25, women 15                                             | Men 10                     |
| Muscular endurance    | Front plank                          | Longest plank                                                          | 60 s                                                         |                            |
| Muscular endurance    | Side plank                           | Longest side bridge                                                    | 45 s                                                         |                            |
| Anaerobic capacity    | Heart rate recovery, 1 min           | `heart_rate_recovery`, best                                            | 30 bpm                                                       |                            |
| Aerobic capacity      | VO2 max                              | `vo2_max`, latest                                                      | Men 50, women 30                                             | Men 35                     |
| Aerobic capacity      | Resting heart rate                   | `resting_heart_rate`, latest, lower is better                          | 60 bpm, 0 points at 100                                      |                            |
| Long steady endurance | Longest steady effort                | `longest_steady_effort`, best                                          | 20 min                                                       |                            |
| Mobility              | Knee to wall                         | `knee_to_wall_left` / `_right`, latest, the weaker                     | 11 cm                                                        | 7 cm                       |
| Mobility              | Sit and reach                        | `sit_and_reach`, latest                                                | Men −1.5 cm, women 5 cm, 0 points at 26 cm short of the toes | Men −10.5 cm, women −4 cm  |
| Mobility              | Deep squat                           | `deep_squat_score`, latest                                             | 3                                                            | 2                          |
| Mobility              | Back scratch                         | `back_scratch_left` / `_right`, latest, the weaker                     | Men −3 cm, women 2 cm, 0 points at 25 cm apart               | Men −8.5 cm, women −1.5 cm |
| Mobility              | Heel to buttock                      | `heel_to_buttock_left` / `_right`, latest, lower is better, the weaker | 5 cm                                                         | 8 cm                       |

Where the levels come from: where Galpin names both a minimum and a better level, 100 points sits on
the better one and the minimum is the mark. For women he gives only a minimum for grip strength and
VO2 max, so that is their reference. The leg extension, the planks and the women's push-up number
come from summaries of the episode, not from its notes. Every level can be changed: the template is
copied into the user's scorecard, not linked.

The mobility levels come from population norms, not from Galpin:

- knee to wall from the international norms of the weight-bearing lunge test (McBride et al. 2026);
- sit and reach from the Canadian Health Measures Survey (the median of adults 20 to 39 as the
  reference and the 20th percentile as the minimum, read as centimetres past the toes);
- the deep squat from the Functional Movement Screen's 0 to 3 score;
- back scratch from Norwegian adults of 20 to 65 (the mean at 30 to 39 as the reference, its lower
  quartile as the minimum);
- heel to buttock from a small study of young men, the only adult table in centimetres.

The mobility rows read the latest value, since mobility is a state rather than a record, and do not
adjust for age. A scorecard started from the template before the area was added does not get it by
itself: start over from the template, or add the tests in the editor. See
[Mobility battery](mobility-battery.md) for the tests, how to measure them, the tables and the
check-in form that logs them.

The [fat-free mass index](fat-free-mass-index.md) is a stored metric; the jumps, grip, heart rate
recovery and longest steady effort are [metric catalogue](metric-catalog.md) metrics, logged by hand
or by a check-in. Heart rate recovery and the longest steady effort are also read from the heart rate
of your workouts (see [Workout efforts](workout-efforts.md)), so they can be typed or left to
Aurboda; the values read from workouts have the source `workout_heart_rate`, so a test can be
limited to them or to the typed ones (`aurboda`).

## The stored score

The overall fitness score is also stored as a daily metric, `fitness_score` (points, higher is
better), so it has a history, charts, goals and a dashboard entry like the other metrics. Only the
overall score is stored; areas are the user's own, so they have no metric.

- **One value per local day** in the user's time zone, from the day of the earliest result any row
  reads through today, on every day that has a score. A past day's value is the score at the end of
  that day, today's the score when it was last recalculated. The value is stamped at local noon of
  its day (today, before noon, at the current minute), as the [strength
  score](strength-score.md#stored-as-daily-metrics) is.
- **The current scorecard, applied to all of history.** Every day is scored by the scorecard as it
  is now, so a changed row, reference or window rewrites the whole history. Height and bodyweight for
  a level per height or bodyweight are those of each day.
- **Without a scorecard nothing is stored**: deleting it removes the stored values, restoring it
  brings them back.
- **Kept up to date** by the sweep that keeps the strength score current (every five minutes, after
  the fat-free mass index and the strength score, since a row may read them): a change to the
  scorecard, to a metric a row reads, to a logged set or to the sex, height or weight a level needs
  shows within five minutes. Nothing is recalculated while none of that changed.
- **Read only**, like the other calculated metrics: it cannot be written, deleted or merged into, and
  is never sent to Health Connect. A scorecard row cannot read it (`PUT /scorecard` refuses that).

## REST and MCP

| REST                       | MCP                        | Does                                                                                                                                              |
| -------------------------- | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /scorecard?at=`       | `get_scorecard`            | The scorecard computed at `at` (default now); `scorecard` is `null` without one, and then `restorable` says whether a deleted one can be restored |
| `PUT /scorecard`           | `set_scorecard`            | Create or replace it (`name`, `areas`); answers it computed                                                                                       |
| `DELETE /scorecard`        | `delete_scorecard`         | Delete it (soft); 404 without one                                                                                                                 |
| `POST /scorecard/restore`  | `restore_scorecard`        | Restore the last deleted one; 404 without one, 409 while there is a scorecard                                                                     |
| `GET /scorecard-templates` | `list_scorecard_templates` | The built-in templates; send a template's `name` and `areas` to `PUT /scorecard`                                                                  |

`PUT` refuses (400) an area id used twice, a row id used twice anywhere in the scorecard, an
`exercise_key` not in the catalogue, a record source with both or neither of `exercise_key` and
`exercise_name`, a `paired_source` of another kind than `source`, a row whose source (or paired
source) is the `fitness_score` metric, which is the scorecard's own [stored score](#the-stored-score),
a strength record row with `better: lower` (a record is always the highest), a `remind_days_before`
not shorter than the window (`window_months` × 30 days), and a `zero_at` that is not on the worse side of a fixed reference (below it when higher is better, above it when lower is). Ids are chosen by the client: lowercase letters, digits, `_` and `-`, at most 40.

Each computed row is its definition plus `value`, `unit`, `at`, `expires_at`, `expired`, `sides`,
`side_difference_percent`, `reference_value`, `minimum_value`, `minimum_points`, `below_minimum`,
`points` and `missing`, where they apply. `minimum_points` is the points the minimum would score, by
the same formula and clamping as the value's, where the minimum mark sits on the 0 to 200 scale; it is
there when the row has both a resolved minimum and a resolved reference. `local_only` is true for a test
that reads a custom metric or an exercise given by name: other servers do not have those, so it cannot be
part of an [assessment challenge](challenges.md#assessment-challenges).

## The page

**Fitness** in the menu's Training section (`/fitness`) shows the scorecard.

**Without a scorecard** it says what a scorecard is and lists the templates, each with its
description, where it comes from and its areas and tests; **Use this scorecard** copies the template
into the user's scorecard. After a delete it also offers **Restore it**, which brings the deleted
scorecard back.

**With a scorecard** it shows, in order:

- the scorecard's name, and the fitness score with how many of the areas have a score (or "No score
  yet" while none has);
- notices, each only when it applies: a level needs the sex, a height or a weight the user has not
  given ("Set your sex in Settings to score 2 tests.", with a link to where it is set), and tests whose
  last result has left the score because it is older than the row's window;
- one card per area, with its score and its tests. A test with a result shows the value, its points,
  the day it was taken, whether it is the latest or the best of the window and until when a best
  result counts, "counts as 125" above the cap, and "below the minimum" under the minimum mark; for a
  left/right test both sides ("no result" for a side not yet measured in the window) and how far apart
  they are; and a bar from 0 to 150 points with marks at 100 (the reference) and at the minimum. A
  result that left the window shows muted with **Retest**. A test without any result says what scores 100. Every test offers **Add** (a metric, opening the Add page with that metric chosen; **Add left**
  and **Add right** for a left/right test) or **Log** (a strength record, opening the strength
  sessions): beside the level while it has no result, and under the test once it has one, for the other
  side or a new result. A timed test (a strength record of `max_time`, such as a plank) also offers
  **Time it** (**Time it left** and **Time it right** for a left/right test), which opens
  [`/strength/hold`](strength-logging.md#timed-holds) to time one hold with the exercise's hold timer,
  the reference as the goal; Done logs it as a strength session of that one set and comes back here. A
  test's name links to its metric's page; a left/right test has a metric per
  side, so each side links to its own page instead. A test whose metric has [how to
  measure](metric-catalog.md#how-to-measure) texts in the catalogue has a **How to measure** section that
  opens to show them; a left/right test shows the left side's text and says the right is the same with
  the sides swapped;
- the fitness score over time, the stored `fitness_score` metric, with the chart menu to explore it,
  add it to a dashboard, make a goal of it or **Challenge friends** on the scorecard (see
  [Challenge friends](#challenge-friends));
- **Delete scorecard**, after which an undo bar brings it back.

Without a scorecard, **Start with an empty scorecard** (under the templates) creates one with no
areas and opens the editor; a scorecard without tests says so and offers **Add tests**.

### Editing

**Edit**, beside the scorecard's name, opens `/fitness/edit`. Every change there saves at once (each
sends the whole scorecard to `PUT /scorecard`); there is no draft to save. It has:

- the scorecard's **name**, saved on leaving the field or Enter;
- one card per **area**: its name, moved up or down, **Remove area** (which asks first when the area
  has tests), and its tests, each with a summary of where its value comes from and what scores 100,
  moved up or down within the area or removed. **Add a test** opens the test editor;
- **Add an area**, which goes last;
- **Start over from a template**, which replaces the whole scorecard with a template's areas and
  tests.

Removing a test, removing an area and replacing the scorecard show an undo bar that puts the
scorecard back as it was. The previous version is kept only while the edit page is open.

A new area or test gets an id from its name (lowercase, `_` for other characters, at most 32, with
`_2`, `_3`, … when taken); renaming never changes it.

**A test** (`/fitness/test/<id>`, or `/fitness/test/new?area=<id>`) has:

- **Name**;
- **Value from**: a **Metric** (any metric, built-in, custom, from the metric catalogue or calculated
  such as the fat-free mass index, but not the fitness score itself), with **Counts** (the latest value,
  or the best in the window) and **Only from certain sources** (none checked means every source); or a
  **Strength record**: an exercise from the catalogue, or a name you logged, and the **Measure** (most
  reps, longest time, heaviest weight or best estimated 1RM);
- **This test has a left and a right side**: a second metric or exercise for the right side, sharing
  the rest; the weaker side counts;
- **Looks back**: how many months a result counts, 1 to 60;
- **Remind me before the result leaves the scorecard** (checked by default) and, while checked,
  **Days before**: 1 to 180 and shorter than the window; empty means 30 days, or a quarter of the window when that is
  shorter, which the field shows under it. See [Reminders](#reminders);
- **Better is** higher or lower (a metric only; a record is always higher);
- **Points**: **Compared with** a fixed number, your height or your bodyweight (then the levels are
  multipliers), optionally **different levels for women and men**, **100 points at** (empty: the test
  shows its value without points), **Minimum mark at** (only a mark), and under **More**, **0 points
  at**, for a straight line from there to 100 points (with a fixed number, below the 100 points
  level, or above it when lower is better). **Reset to the template** puts back the levels,
  zero point, direction and window of the template test with the same id.

**Save** replaces the test (or adds it last to its area); **Remove test** removes it. A number may be
typed with a decimal comma.

## Challenge friends

A scorecard, or a template, can be the subject of an
[assessment challenge](challenges.md#assessment-challenges): who gains the most points in three months. The
challenge copies the definition, so later edits to your scorecard do not change it, and joining someone's
challenge can take their scorecard along as your own. Inside a challenge the points can differ a little from
this page: a result does not expire there, a test read as `latest` with three or more readings in seven days
counts with their mean, and a left/right test counts only the sides that were tested at the start.

## On a dashboard

The **Fitness scorecard** card puts the score on a dashboard: the score alone, with each area's
score, or with each test too. On a period dashboard it shows the scorecard as it stood at the
period's end, and visitors of a shared dashboard see it only when you turn on **Show to visitors**.
See [Dashboard → Fitness Scorecard](dashboard.md#fitness-scorecard).

## Limits

- One scorecard per user.
- No adjustment for age.
- Movement skill and speed have no test yet.
- A reference per height or bodyweight assumes the height in cm and the weight in kg.
- The stored daily point is recomputed when an input changes and once a day; a test whose window ends
  during the day leaves the stored point until the next day.
- A test cannot be moved to another area on the page: remove it and add it in the other area.
- The test editor offers one "compared with" and one choice of levels by sex for both levels, and for
  a left/right test one "counts", source filter and measure for both sides; a test set otherwise
  through the API is saved in that shape when it is saved on the page. A `value` set beside levels
  by sex has no input there but is kept when the test is saved, and becomes the single level when
  levels by sex are turned off.

See also [Strength score](strength-score.md).
