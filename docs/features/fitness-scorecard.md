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

| Field           | What it does                                                                             |
| --------------- | ---------------------------------------------------------------------------------------- |
| `source`        | Where the value comes from: a metric, or a strength record (see below)                   |
| `paired_source` | The right side of a left/right test (`source` is the left), of the same kind             |
| `window_months` | How many calendar months back a result counts, 1 to 60 (default 12)                      |
| `better`        | `higher` (default) or `lower`                                                            |
| `reference`     | The value that scores 100 points; without one the row shows its value and scores nothing |
| `minimum`       | A mark shown on the row (`below_minimum`); never part of the score                       |
| `zero_at`       | The value that scores 0 points                                                           |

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
the larger.

## The score

An area's score is the mean of its rows' points, each counted with at most 125, so one outstanding
test cannot carry an area. Rows without points (no value, no reference, a level missing) are left
out; an area with none has no score. The fitness score is the mean of the area scores there are
(`areas_scored` of `areas_total`, the areas that have a row), `null` when there are none. Means are
taken over unrounded scores and rounded at the end.

## The template

`galpin`, "Galpin's fitness assessment": the tests of the yearly assessment Andy Galpin describes on
the Huberman Lab guest series (episode 1, 2023) that Aurboda can read today. Every row looks back 12
months.

| Area               | Test                                 | Source                                            | Reference (100 points)  | Minimum   |
| ------------------ | ------------------------------------ | ------------------------------------------------- | ----------------------- | --------- |
| Power              | Broad jump                           | `broad_jump`, best                                | Your height             |           |
| Power              | Vertical jump                        | `vertical_jump`, best                             | Men 61 cm, women 52 cm  |           |
| Strength           | Grip strength                        | `grip_strength_left` / `_right`, best, the weaker | Men 60 kg, women 35 kg  | Men 40 kg |
| Strength           | Dead hang                            | Longest Dead Hang                                 | 60 s                    | 30 s      |
| Strength           | Leg extension                        | Best e1RM of the seated leg extension machine     | Your bodyweight         |           |
| Strength           | Goblet squat hold at half bodyweight | Longest Goblet Squat Hold                         | 45 s                    |           |
| Muscle mass        | Fat-free mass index                  | `ffmi_normalized`, latest                         | Men 20, women 18        |           |
| Muscular endurance | Push-ups                             | Most push-ups in a set                            | Men 25, women 15        | Men 10    |
| Muscular endurance | Front plank                          | Longest plank                                     | 60 s                    |           |
| Muscular endurance | Side plank                           | Longest side bridge                               | 45 s                    |           |
| Anaerobic capacity | Heart rate recovery, 1 min           | `heart_rate_recovery`, latest                     | 30 bpm                  |           |
| Aerobic capacity   | VO2 max                              | `vo2_max`, latest                                 | Men 50, women 30        | Men 35    |
| Aerobic capacity   | Resting heart rate                   | `resting_heart_rate`, latest, lower is better     | 60 bpm, 0 points at 100 |           |

Where the levels come from: where Galpin names both a minimum and a better level, 100 points sits on
the better one and the minimum is the mark. For women he gives only a minimum for grip strength and
VO2 max, so that is their reference. The leg extension, the planks and the women's push-up number
come from summaries of the episode, not from its notes. Every level can be changed: the template is
copied into the user's scorecard, not linked.

The [fat-free mass index](fat-free-mass-index.md) is a stored metric; the jumps, grip and heart rate
recovery are [metric catalogue](metric-catalog.md) metrics, logged by hand or by a check-in.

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
and a `zero_at` equal to the reference. Ids are chosen by the client: lowercase letters, digits, `_` and `-`, at most 40.

Each computed row is its definition plus `value`, `unit`, `at`, `expires_at`, `expired`, `sides`,
`side_difference_percent`, `reference_value`, `minimum_value`, `minimum_points`, `below_minimum`,
`points` and `missing`, where they apply. `minimum_points` is the points the minimum would score, by
the same formula and clamping as the value's, where the minimum mark sits on the 0 to 200 scale; it is
there when the row has both a resolved minimum and a resolved reference.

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
  left/right test both sides and how far apart they are; and a bar from 0 to 150 points with marks at
  100 (the reference) and at the minimum. A result that left the window shows muted with **Retest**. A
  test without any result says what scores 100 and offers **Add** (a metric, opening the Add page with
  that metric chosen; **Add left** and **Add right** for a left/right test) or **Log** (a strength
  record, opening the strength sessions);
- the fitness score over time, the stored `fitness_score` metric, with the chart menu to explore it,
  add it to a dashboard or make a goal of it;
- **Delete scorecard**, after which an undo bar brings it back.

Editing the tests, areas and levels on the page comes later; until then `PUT /scorecard` or the
`set_scorecard` MCP tool changes them.

## On a dashboard

The **Fitness scorecard** card puts the score on a dashboard: the score alone, with each area's
score, or with each test too. On a period dashboard it shows the scorecard as it stood at the
period's end, and visitors of a shared dashboard see it only when you turn on **Show to visitors**.
See [Dashboard → Fitness Scorecard](dashboard.md#fitness-scorecard).

## Limits

- One scorecard per user.
- No adjustment for age.
- Movement skill, speed and long steady endurance have no test yet.
- A reference per height or bodyweight assumes the height in cm and the weight in kg.

See also [Strength score](strength-score.md).
