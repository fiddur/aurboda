# Workout efforts

Aurboda reads two values of the [fitness scorecard](fitness-scorecard.md) from the heart rate of
your workouts, so they need not be tested and typed in:

| Metric                  | Value                                                                  | Unit  |
| ----------------------- | ---------------------------------------------------------------------- | ----- |
| `heart_rate_recovery`   | The largest drop in heart rate in the minute after 2 minutes of effort | `bpm` |
| `longest_steady_effort` | The longest stretch at or above zone 2 in an endurance workout         | `min` |

Both are [metric catalogue](metric-catalog.md) metrics (group `fitness_tests`), stored with a source
of their own, `workout_heart_rate` (shown as "Workout Heart Rate"), one value per workout at the
workout's start. They show wherever metrics do: the metric
page, Chart Explorer, dashboards, goals and the scorecard. The first value adds the metric to your
custom metrics, as typing one would. If you already have a custom metric of that name in another
unit, Aurboda writes nothing to it.

## Which workouts

Every session of a workout type (see [Activity types](activity-types.md)), as the activity lists
show it: after merges across sources, your overrides and your [deduction rules](deduction-rules.md).
A session needs an end; one longer than 12 hours is read for its first 12. The heart rate is read
from the start of the session to 90 seconds after its end, averaged in 10-second steps, from one
source: the one with the most samples in that span (on a tie, the first by name). A chest strap and
a watch recording the same session are not averaged into each other, which would pull a hard step
below zone 4. A step whose average is below 30 or above 230 bpm counts as missing. When two
sessions start at the same moment, the larger value counts.

"Hard" and "steady" come from your [heart rate zones](hr-zones.md): hard is the lower bound of zone
4, steady the lower bound of zone 2.

## Heart rate recovery

An effort is 2 minutes (12 steps of 10 seconds) in a row, every step present and at or above hard.
Its drop is its last step minus the heart rate 60 seconds later; when there is no reading then, the
one 70 seconds later, then the one 50 seconds later. The session's value is the largest drop of all
its efforts, in whole bpm; a session with no effort, no reading after one, or no drop gets none.

A session that eases off gradually after its hard part, as an ordinary run does, gives a small drop:
the value says how the session ended, not what your heart can do. The scorecard template therefore
counts the best value of its window, and stopping after a hard finish is what gives a value like the
test's.

The 2 hard minutes need dense heart rate: a recording of the workout or a live sensor. The reading
after it can come from a watch's all-day samples, which arrive every 15 seconds or so, so a recovery
is still found when the recording stopped right after the effort.

## Longest steady effort

Only an endurance workout has one: a session done as one continuous effort, where a long stretch in
zone 2 means endurance. Those are running, walking, hiking, biking, rowing, swimming, skiing,
skating, paddling, snowshoeing, elliptical, stair climbing and wheelchair sessions (the Health
Connect types `running`, `running_treadmill`, `walking`, `hiking`, `biking`,
`biking_stationary`, `rowing`, `rowing_machine`, `swimming_pool`, `swimming_open_water`,
`skiing`, `skating`, `ice_skating`, `paddling`, `snowshoeing`, `elliptical`, `stair_climbing`,
`stair_climbing_machine` and `wheelchair`), and every type of yours under one of them. A strength
session, a class, a ball game or intervals can keep the heart rate above zone 2 for an hour with
short rests without being steady, so they give none; their heart rate recovery still counts.

The 10-second steps are averaged into minutes from the session's start (a minute with no step is
missing). Only the whole minutes of the session count; the 90 seconds after it are read for the
recovery only. A stretch is a run of minutes at or above steady; one minute below or missing is bridged
when the minutes on both sides are at or above steady, two are not. Its length counts from its first
minute to its last. The session's value is its longest stretch in whole minutes, none under 10.
Minute averages make a source with one sample a minute work as well.

## When values appear

Values are calculated in the background, by the sweep that keeps the calculated metrics current
(every five minutes over every user):

- **A new or changed workout** is calculated within the next sweep: adding, editing, retyping,
  merging, deleting or restoring a session marks it, as does making an activity type a workout type
  or not. A deleted session's values are removed.
- **The last 48 hours are calculated again once an hour**, since heart rate often arrives after the
  workout (a watch's detail sync, the all-day samples that follow a recording).
- **History** is filled newest first, 28 days of workouts at a time, a year or so per sweep, so a
  long history is complete within the first hours.
- **Changed heart rate zones** recalculate everything, newest first.
- **A calculated value you delete** (a sensor glitch, say) stays deleted while that workout exists;
  a recalculation does not write it again.

Typed values still work: a value you add by hand (source `aurboda`) or by a check-in (`check_in`)
is kept beside the calculated ones, which never replace or remove it. A scorecard test reads both,
or can be limited to either source.

## Limits

- Moving one of your activity types under an endurance type, or away from one, recalculates its
  sessions only when each is next changed, or when the zones change.
- A sensor glitch, a spike in an optical reading, can read as a drop.
- No adjustment for how the effort ended: standing still and walking on give different drops.
- One value per workout: intervals within a session give one recovery, the best.
- Garmin's own recovery heart rate (from the recording) is not read.
