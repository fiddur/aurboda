# Tests

Aurboda has short tests built in that you take whenever you like, on the web or in the app, and
whose results become metrics. Today that is a **reaction time test** and a **memory span test**. Since a result is an ordinary
metric, you can chart it, put it on a dashboard and ask Analyze whether it goes with something else:
"is my reaction time worse after a short night?"

The page is **Log → Tests** (`/tests`) on the web, and **More → Log → Tests** in the Android app,
which shows the same page.

## What the numbers mean

These numbers are for following yourself over time. They have **no clinical meaning**, and Aurboda
gives no norms, percentiles or "brain age". The device, the screen's refresh rate, the input, the
browser's timer precision and practice all move them, so:

- compare like with like: the same device, the same input, and about the same time of day where that
  matters to you;
- expect your first few runs to get better with practice before the numbers settle.

## Reaction time (`reaction-v1`)

Before you start you choose the input: **Keyboard** (the space bar) or **Touch** (tapping the screen).
It defaults to touch on a device with a touch screen and to the keyboard otherwise. The two are kept
apart because they are not comparable: a key press and a tap differ in both hardware and movement.

A run goes like this:

1. **Get ready** (3 seconds). The page measures the screen's refresh rate meanwhile.
2. **Three minutes of trials.** Each trial waits a random 1 to 4 seconds, then shows a red circle.
   Respond as soon as you see it.
3. After every trial the circle's place shows how it went for 1 second: your time ("312 ms"),
   **Too soon** or **Missed**. Presses during that second are ignored. Then the next wait starts.

The rules:

- The first response within **2 seconds** of the circle counts. Its time is from the circle
  appearing to the press.
- A press **before** the circle appears is a **false start**, and so is one within **100 ms** of it:
  no one reacts to what they see that fast, so such a press was started before the circle appeared
  (an anticipation, scored as in the PVT-B). The feedback is **Too soon**. After a press before the
  circle the wait starts again with a new random delay.
- If the page was held up (a slow phone, say) so that the circle would appear more than 4.5 seconds
  into its wait, it is not shown: the wait starts again with a new random delay and nothing is
  recorded, since the server would refuse a trial with that wait. A press that comes more than 4.5
  seconds into a wait is handled the same way, rather than counted as a false start.
- No response within 2 seconds is a **miss**.
- A response slower than **500 ms**, and every miss, is a **lapse**.
- No new circle appears once the three minutes are over. A circle already showing still gets its
  2 seconds and its feedback; a wait or feedback under way at that moment ends the run.

Only key presses of the space bar count with the keyboard (a held key does not repeat), and only
touch or pen with touch: not the mouse. The circle is shown in the frame callback, whose time is the
start of the trial, and a response's time is the event's own time stamp, so the time it waits in the
browser's queue is not counted.

The run is **saved when it finishes**. Cancelling, leaving the page, switching to another app or
locking the screen stops the run, and nothing is saved. The screen is kept on during a run.

### The summary

The server computes the summary from the trials itself; it never takes one from the client. A trial
sent as a `response` under 100 ms is counted as a false start there too, whatever sent it. The floor
came in after the first runs were saved (#2386); their summaries were computed without it and are
kept as they were.

| Field          | What it is                                                                       |
| -------------- | -------------------------------------------------------------------------------- |
| `median_ms`    | The median time of the responses, rounded to 0.1 ms; null when there were none   |
| `lapses`       | Responses slower than 500 ms, plus misses                                        |
| `false_starts` | Presses before the circle or within 100 ms of it                                 |
| `responses`    | Responses 100 ms to 2 seconds after the circle                                   |
| `misses`       | Circles with no response within 2 seconds                                        |
| `device`       | The browser's user agent, the refresh rate measured (Hz, or null), and `browser` |

`browser` ("Chrome on Android") is read from the user agent when the run is answered. The browser and
the refresh rate are shown next to each run, so a change of device is easy to spot.

## Memory span (`span-v1`)

A forward spatial span test in the style of Corsi blocks. Nine squares sit on a board in a fixed,
irregular layout; the layout is part of `span-v1`, so it never changes for the protocol.

A run goes like this:

1. **Get ready** (3 seconds). The page measures the screen's refresh rate meanwhile, as for reaction
   time.
2. **A pause** of 1.5 seconds with no square lit, before every sequence including the first.
3. **The sequence.** Squares light up one at a time, each for 700 ms with a 300 ms gap: one a second.
   No square repeats within a sequence, and each try draws a new one.
4. **Your turn.** Tap the squares in the same order. The line above the board counts the taps ("Your
   turn: 2 of 5"), and a tapped square flashes briefly. The try ends after as many taps as the
   sequence has squares. Taps during the pause or the sequence are ignored, and there is no time
   limit on tapping.

The ladder:

- Sequences start at **2** squares, with **two tries** at each length, whatever the first gave.
- When at least one of the two was right, the next length is one longer, up to **9**.
- When both were wrong, the run ends; it also ends after the two tries at length 9. So a run has at
  most 16 tries.
- A try is right when the taps are the sequence's squares in its order.
- Your **span** is the longest length with at least one right try, or 0 when both tries at length 2
  were wrong.

There is no right or wrong shown after each try, as in the classic procedure; the result shows at the
end. The input is read from the first tap: a mouse is `mouse`, touch or a pen is `touch`. Touch and
mouse runs share the one metric, and each run lists its input.

Saving, cancelling and the screen staying on work as for reaction time.

### The summary

| Field           | What it is                                                    |
| --------------- | ------------------------------------------------------------- |
| `span`          | The longest length with at least one right try; 0 when none   |
| `tries`         | Tries in the run                                              |
| `correct_tries` | Tries repeated correctly                                      |
| `device`        | As for reaction time: user agent, refresh rate, and `browser` |

## The metrics

Each run writes one point of each of its metrics, with data source `aurboda_tests`, at the run's
**start** time. A reaction time metric's name ends with the input, so keyboard and touch runs are
separate metrics; the memory span metric has no input suffix.

| Metric                                | Unit     | Value                                    |
| ------------------------------------- | -------- | ---------------------------------------- |
| `reaction_time_median_ms_keyboard`    | `ms`     | The median, left out when there was none |
| `reaction_time_lapses_keyboard`       | `count`  | Lapses                                   |
| `reaction_time_false_starts_keyboard` | `count`  | False starts                             |
| `reaction_time_median_ms_touch`       | `ms`     | The median, left out when there was none |
| `reaction_time_lapses_touch`          | `count`  | Lapses                                   |
| `reaction_time_false_starts_touch`    | `count`  | False starts                             |
| `memory_span`                         | `blocks` | The span                                 |

They are in the [metric catalogue](metric-catalog.md) (group `cognitive_tests`), so the first run
adds them to your custom metrics with their labels and units. The `aurboda_tests` source is not
synced to Health Connect.

**Charts.** Each card on the page charts its metric over a chosen period. The reaction time chart
follows the input chosen on the card and a **Measure** select (median, lapses or false starts). The ⋮
menu opens the chart in the Chart explorer, adds it to a dashboard or sets a goal on it.

A protocol is **versioned**. A later change to the rules would be a new protocol with metrics of
its own, so runs of different rules never mix in one metric.

## What is stored

Each run is a row of `test_runs` in your database: its `protocol`, `input`, `started_at`,
`finished_at`, the `summary` and every trial. A trial has its `kind` (`response`, `false_start` or
`miss`), `at_ms` (from the start of the run to the circle, or to the press for a false start),
`wait_ms` (from the start of the wait to the same moment) and `reaction_ms` (a response's time, null
otherwise). A memory span try has its `length`, `sequence` (the squares lit, as indices into the
fixed layout), `response` (the squares tapped, in order), `at_ms` (from the start of the run to the
first square lighting) and `response_ms` (from the end of the sequence to the last tap). Whether a
try was right is not stored: the server works it out.

When a reaction time run is saved the server checks that it makes sense: it lasts between 170 seconds and 10
minutes and did not finish in the future, it has at least one response or miss and at most 1000
trials, the trials are in order and within the run, a response's time is between 0 and 2000 ms, and
each wait is within the protocol's range (with half a second to spare for a late timer).

A memory span run must finish after it started and not finish in the future.
Each try's length must follow the ladder, its sequence must have that many squares with none
repeated, and its response that many taps; `at_ms` must not go backwards nor pass the end of the run.
The run must end exactly where the ladder says: no try after it should have ended, and none missing.

Two live runs that write the same metric cannot share a start time, since their metric points would
be one and the same: a reaction run of the same input, and any memory span run, since both inputs write
`memory_span`. Saving the second answers `409`, and so does restoring a deleted run while such a live
run has its start time.

## Deleting and restoring

Deleting a run removes its metric points at once. The run itself can be restored for **30 days**,
from the Undo bar right after deleting or from **Recently deleted** on the page, and restoring writes
its points again. After 30 days a deleted run is removed for good.

## API

| REST                           | MCP                | What it does                                                                       |
| ------------------------------ | ------------------ | ---------------------------------------------------------------------------------- |
| `POST /test-runs`              | —                  | Save a finished run (what the page sends)                                          |
| `GET /test-runs`               | `query_test_runs`  | Runs, newest first; `protocol`, `from`, `to`, `limit`, `include_trials`, `deleted` |
| `DELETE /test-runs/{id}`       | `delete_test_run`  | Delete a run and its points                                                        |
| `POST /test-runs/{id}/restore` | `restore_test_run` | Restore a deleted run and write its points again                                   |

Runs are of `reaction-v1` or `span-v1`; `protocol` picks one. Taking a test needs a screen, so saving a
run has no MCP tool. The page gives each run an `id` before
it sends it, so sending the same run again (after a dropped connection, say) answers the run already
stored instead of adding another; a run deleted with that id answers `409`. Every run in an answer
lists `metrics`, the points it stands for.

## Later

- Offering a test from a reminder or after a check-in.
