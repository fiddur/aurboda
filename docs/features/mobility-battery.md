# Mobility battery

The mobility battery is a set of range-of-motion tests taken together a couple of times a year. Each
test is logged to its own [metric catalogue](metric-catalog.md) metric, and the results show up as
the **Mobility** area of the [fitness scorecard](fitness-scorecard.md). Each test is scored against a
published norm.

## How to use it

1. On **Check-ins**, open **Start from a template** and add **Mobility battery** (template
   `mobility_battery`). Give the form a schedule if you want to be asked.
2. Do the tests the same way each time, in the same order, and not straight after training. Whether
   to warm up and how many tries to take differ per test (below); measure in centimetres. Each
   test's metric page (`/metric/<name>`) shows the same instructions, with links to a description
   or demonstration, under **How to measure**. Every answer is optional: skip a test you do not do.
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
| Back scratch    | `back_scratch_left`, `back_scratch_right`       | Men −3 cm, women 2 cm; minimum men −8.5, women −1.5 cm  |
| Heel to buttock | `heel_to_buttock_left`, `heel_to_buttock_right` | 5 cm (lower is better), minimum 8 cm, the weaker side   |

**Knee to wall** (the weight-bearing lunge test). Barefoot, face a wall with the tested foot
pointing straight at it and the other foot behind for balance. Keep the heel flat on the floor and
bend the knee forward until it touches the wall; move the foot back a little at a time until the
knee only just touches with the heel still down, and measure from the tip of the big toe to the
wall. One value per leg. No warm-up: the reference values were taken without one, after the few
tries it takes to find the position. Not straight after a run or calf stretching, which adds range
for a while.

**Sit and reach.** Shoes off, sit with straight legs and the soles flat against a box or a wall.
With one hand on top of the other, reach slowly forward along a ruler as far as you can and hold for
about two seconds, without bouncing or bending the knees. Log how far the fingertips pass the toes,
negative when they stop short, the better of two tries. The reference values were taken after a
stretch of the back of each thigh, 20 seconds per leg, twice: do the same, or at least prepare the
same way every time. The published tables use a sit-and-reach box that puts the toes at 26 cm on its
scale (some boxes at 23 cm), so subtract that from a box reading before logging it: a box reading of
20 cm is −6 cm.

**Deep squat.** Feet about shoulder width apart and the toes pointing forward, hold a stick overhead
with straight arms, squat as deep as you can with the heels on the floor and the chest up, pause,
and stand up. Up to three tries; pick how it went:

- **3**, clean: hips below the knees, heels flat, knees over the feet, torso upright and the stick
  over the feet;
- **2**, the same only with the heels on a board about 4 cm thick;
- **1**, not even with the board;
- **0**, it hurts.

When in doubt, take the lower score. Filming from the side makes it easier to judge.

**Back scratch.** Standing, reach one hand over the shoulder and down the back, palm against the
back, and the other up the back from below, palm out, and bring the middle fingers towards each
other without pulling them together. Have someone measure how far the middle fingers overlap, 0 when
they just touch, negative for a gap. Two tries to find the position, then the better of two measured
tries; stop if it hurts. The value is named for the arm over the shoulder.

**Heel to buttock.** Lie face down with straight legs and bend the knee, pulling the heel gently
towards the buttock with the hand on that side or letting someone push, until the front of the hip
starts to lift off the floor or the thigh says stop. Measure the gap between heel and buttock there,
0 when they touch. One value per leg. There is no agreed protocol, so do it the same way each time:
the same surface, and either no warm-up or always the same one.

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

**Back scratch.** Kjær, Torstveit, Kolle, Hansen and Anderssen 2016, "Normative values for
musculoskeletal- and neuromotor fitness in apparently healthy Norwegian adults and the association
with obesity: a cross-sectional study", BMC Sports Science, Medicine and Rehabilitation 8:37,
[doi:10.1186/s13102-016-0059-4](https://doi.org/10.1186/s13102-016-0059-4) (CC BY; 726 adults aged 20
to 65, after a 10 to 15 minute warm-up). More than in the other tests, the scale moves with age and
differs by sex. Mean (SD), and the lower and upper quartile, in cm:

| Age   | Men                         | Women                    |
| ----- | --------------------------- | ------------------------ |
| 20-29 | −0.2 (8.9), −3.9 to 4.8     | 1.1 (7.8), −3.9 to 6.4   |
| 30-39 | −3.1 (10.0), −8.5 to 3.7    | 1.8 (8.0), −1.5 to 7.0   |
| 40-49 | −7.7 (10.2), −15.1 to −0.5  | −2.2 (8.7), −7.8 to 3.9  |
| 50-59 | −11.0 (10.0), −18.5 to −4.5 | −5.2 (7.2), −9.0 to 0.0  |
| 60-64 | −16.6 (10.9), −23.0 to −9.8 | −5.8 (8.0), −11.0 to 0.0 |

The reference is the mean at 30 to 39, rounded (men −3 cm, women 2 cm), which for men is about the
mean of everyone under 50, and the minimum is that group's lower quartile (men −8.5, women −1.5 cm).
0 points sits at 25 cm apart, about two standard deviations below the men's reference, so a man at
the lower quartile of 30 to 39 gets 75 points and one at the mean of 50 to 59 gets 64. The Senior
Fitness Test (Rikli and Jones) has norms for people of 60 and over only.

**Heel to buttock.** Kasuyama, Sakamoto and Nakazawa 2009, "Ankle joint dorsiflexion measurement
using the deep squatting posture", Journal of Physical Therapy Science 21:195-199 (71 healthy men
around 21 years, lying face down, knee bent passively, the gap measured with a tape). The 55 who
could squat deep with their heels down had 5.0 (SD 2.2) cm on the right and 5.6 (2.7) on the left;
the 16 who could not, 6.7 (3.2) and 7.0 (3.4). This is the only adult table in centimetres found, so
the levels are rough: the reference is 5 cm, about the mean of those who could squat, and the minimum
8 cm, about one standard deviation above the mean of the whole group. Lower is better and 0 (heel on
the buttock) scores the most a row can. There are no values for women or older adults, so the same
levels apply to everyone; change them in the editor if they do not suit you.

## What it does not do

- **No age adjustment.** The references describe adults under 50. An older user can lower a
  reference in the scorecard editor, using the tables above.
- **No flag on the side difference.** A left/right row shows both sides (and how far apart they are
  in percent when both are above 0), as every paired row does, but nothing marks a difference: left and right do not differ on average
  (9.5 vs 9.5 cm in the knee to wall norms), healthy adults differ by 0.1 ± 1.5 cm (Hoch and McKeon
  2011, about −2.7 to 2.9 cm), and nobody has agreed on a cut-off.
