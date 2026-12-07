# Mobility battery

The mobility battery is a set of range-of-motion tests taken together a couple of times a year. Each
test is logged to its own [metric catalogue](metric-catalog.md) metric, and the results show up as
the **Mobility** area of the [fitness scorecard](fitness-scorecard.md). Three of the tests are scored
against a published norm; two have no norm that holds up for adults, so they show their value and
trend and score nothing.

## How to use it

1. On **Check-ins**, open **Start from a template** and add **Mobility battery** (template
   `mobility_battery`). Give the form a schedule if you want to be asked.
2. Warm up first, measure in centimetres, and log the better of two tries. Every answer is optional:
   skip a test you do not do.
3. The answers are logged as metric points, 0 included (the form's questions have
   [`log_zero`](check-ins.md#answers-logged-as-metrics)), and the Mobility area of the scorecard
   fills.

The Mobility area is part of the `galpin` scorecard template. A scorecard started from the template
before the area was added does not get it by itself: start over from the template, or add the tests
in the scorecard editor.

## The tests

| Test            | Metric                                          | Scored against                                          |
| --------------- | ----------------------------------------------- | ------------------------------------------------------- |
| Knee to wall    | `knee_to_wall_left`, `knee_to_wall_right`       | 11 cm (100 points), minimum 7 cm, the weaker side       |
| Sit and reach   | `sit_and_reach`                                 | Men −1.5 cm, women 5 cm; minimum men −10.5, women −4 cm |
| Deep squat      | `deep_squat_score`                              | 3 (100 points), minimum 2                               |
| Back scratch    | `back_scratch_left`, `back_scratch_right`       | Nothing: value and trend only                           |
| Heel to buttock | `heel_to_buttock_left`, `heel_to_buttock_right` | Nothing: value and trend only (lower is better)         |

**Knee to wall** (the weight-bearing lunge test). Face a wall with the tested foot pointing straight
at it and the heel flat on the floor. Find the furthest the big toe can be from the wall while the
knee still touches it, and measure from the tip of the big toe to the wall. One value per leg.

**Sit and reach.** Sit with straight legs and the feet against a box or a wall, and reach forward
with both hands. Log how far the fingertips pass the toes, negative when they stop short. The
published tables use a sit-and-reach box that puts the toes at 26 cm on its scale (some boxes at
23 cm), so subtract that from a box reading before logging it: a box reading of 20 cm is −6 cm.

**Deep squat.** Squat as deep as you can with the arms straight overhead, and pick how it went:

- **3**, clean: heels flat, hips below the knees, torso upright, arms overhead;
- **2**, only with the heels raised (on a board or a book);
- **1**, not even with the heels raised;
- **0**, it hurts.

**Back scratch.** Reach one arm over the shoulder and the other up behind the back, and measure how
far the middle fingers overlap, negative for a gap. The value is named for the arm over the
shoulder.

**Heel to buttock.** Lie face down and bend the knee as far as it goes. Measure the gap between heel and buttock, 0 when they touch. One value per leg.

## Where the levels come from

**Knee to wall.** McBride et al. 2026, "International normative values for the weight-bearing lunge
test across age and sex in 899 healthy adults", Musculoskeletal Science and Practice 82:103525,
[doi:10.1016/j.msksp.2026.103525](https://doi.org/10.1016/j.msksp.2026.103525) (CC BY). The middle
half of adults under 50 is about 8 to 13.5 cm, and under about 7 cm is the paper's "low" (below the
16th percentile) up to age 60. Mean (SD) in cm:

| Age   | Men        | Women      |
| ----- | ---------- | ---------- |
| 18-29 | 11.0 (3.6) | 11.3 (3.0) |
| 30-39 | 11.2 (3.8) | 11.4 (3.0) |
| 40-49 | 11.0 (3.2) | 10.4 (2.7) |
| 50-59 | 10.4 (3.6) | 9.5 (2.6)  |
| 60-69 | 9.5 (3.3)  | 8.0 (2.6)  |
| 70-79 | 7.4 (2.3)  | 6.5 (2.2)  |
| 80+   | 6.6 (2.0)  | 5.7 (1.7)  |

**Sit and reach.** Hoffmann, Colley, Doyon, Wong, Tomkinson and Lang 2019, "Normative-referenced
percentile values for physical fitness among Canadians", Health Reports 30(10):14-22,
[doi:10.25318/82-003-x201901000002-eng](https://doi.org/10.25318/82-003-x201901000002-eng) (the
Canadian Health Measures Survey 2016-2017, 4,571 people aged 6 to 69). Ages 25 to 29, in cm past the
toes (the table's score minus 26); the other groups from 20 to 39 are within about a centimetre of
these:

| Percentile | Men   | Women |
| ---------- | ----- | ----- |
| 10th       | −14.4 | −8.1  |
| 20th       | −10.6 | −3.5  |
| 50th       | −1.5  | 5.1   |
| 80th       | 7.4   | 13.1  |
| 90th       | 11.1  | 16.9  |

The reference is about the median and the minimum about the 20th percentile; the lowest fifth is
what the paper's sources call at risk. The scale hardly moves with age (the median at 65 to 69 is
−5.7 cm for men and 2.9 cm for women). 0 points sits at 26 cm short of the toes, 0 on the box, so the
points are the box score as a share of the median: a man at the 10th percentile gets 47 points, at
the 90th 151.

**Deep squat.** The deep squat of the Functional Movement Screen, scored 0 to 3 (Cook, Burton and
Hoogenboom 2006, "Pre-participation screening: the use of fundamental movements as an assessment of
function, part 1", North American Journal of Sports Physical Therapy 1(2):62-72). 3 scores 100
points and 2 is the minimum.

**Back scratch** has norms only for people of 60 and over (the Senior Fitness Test), and **heel to
buttock** has none in centimetres, so neither row has a reference.

## What it does not do

- **No age adjustment.** The references describe adults under 50. An older user can lower a
  reference in the scorecard editor, using the tables above.
- **No flag on the side difference.** A left/right row shows both sides (and how far apart they are
  in percent when both are above 0), as every paired row does, but nothing marks a difference: left and right do not differ on average
  (9.5 vs 9.5 cm in the knee to wall norms), healthy adults differ by 0.1 ± 1.5 cm (Hoch and McKeon
  2011, about −2.7 to 2.9 cm), and nobody has agreed on a cut-off.
