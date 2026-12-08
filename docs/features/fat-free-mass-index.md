# Fat-free mass index

The fat-free mass index (FFMI) is your fat-free mass (everything but fat: muscle, bone, organs,
water) divided by your height squared. Unlike the body mass index it tells a heavy, muscular body
from a heavy, fat one. Aurboda calculates it from your body composition measurements and stores it
as two built-in metrics:

| Metric            | Value                                                       | Unit    |
| ----------------- | ----------------------------------------------------------- | ------- |
| `ffmi`            | Fat-free mass (kg) ÷ height (m)²                            | `kg/m²` |
| `ffmi_normalized` | `ffmi` + 6.1 × (1.8 − height in m), adjusted to 1.80 m tall | `kg/m²` |

The normalized index corrects for height, since taller people have a slightly higher FFMI at the
same build; it is the form usually compared across people.

Both are levels (averaged, never summed), with no better direction, and source `aurboda`. They
work wherever a built-in metric does: Chart Explorer, dashboard cards and charts, goals,
correlations, the Data page, the data export and the MCP metric tools. There is no page of their
own beyond the metric page.

## How a value is calculated

One value per **local day** (in your time zone) that has a fat-free mass:

- **From body fat and weight.** On a day with `body_fat` values, the day's latest one counts. Its
  weight is the `weight` value nearest in time to it, from seven days before it through the end of
  its day (a tie goes to the earlier one). A scan or a smart scale writes weight and body fat at the
  same moment, so each body fat value meets its own weight. Fat-free mass = weight × (1 − body
  fat / 100), and the value is stored at the body fat value's time.
- **From lean body mass.** A day without body fat, or whose body fat finds no weight, uses the
  day's latest `lean_body_mass` value instead, at its time.
- **Height** is the latest `height` value at or before the end of the day; a day before your first
  height uses the earliest one there is. Without any height nothing is stored.
- A day whose numbers are unusable (body fat outside 0 to 100, a weight or height of zero or less)
  stores nothing. Values are rounded to two decimals.

## Which sources count

Body fat from a bathroom scale is an estimate that can jump from one day to the next, while a lab
scan (an InBody or DEXA report, source `lab_report`) is far steadier. On the `ffmi` and
`ffmi_normalized` metric pages, **Body composition sources** lists every source that has body fat
or lean body mass values, each with a checkbox. Uncheck a source and its body fat and lean body
mass are left out of the index; weight and height count from every source. With a scale's source
unchecked, the index has values only on the days of the measurements you trust.

The list is the user setting `ffmi_ignored_sources` (a list of source names, at most 20, empty by
default), which can also be set through `PATCH /user/settings` or MCP `update_user_settings`.

## Kept up to date

The values follow your samples by themselves: every five minutes Aurboda checks each user's
weight, body fat, lean body mass and height (pg-boss queue `strength-score-sweep`, the sweep that
also keeps the [strength score](strength-score.md#stored-as-daily-metrics) current). A user whose
inputs, time zone and ignored sources have not changed since the last run is skipped after a few
cheap reads; otherwise the index is recalculated and only values that changed are rewritten. A new
measurement or a changed setting therefore shows within five minutes.

## Read only

The metrics cannot be added, imported, logged by a check-in, deleted or merged into by hand,
through REST or MCP: such a write is refused (REST answers 400) with `"ffmi" is calculated by
Aurboda and cannot be written.` (or `… cannot be deleted.`). The Add data form does not offer them,
and they are never sent to Health Connect.

## Limits

- The index is only as good as the body fat behind it: a scale's estimate carries its error
  straight into the index. Leave out sources you do not trust (above).
- Without a height there is no value.
- The normalization (6.1 per metre from 1.80 m) is the common formula from the research that
  introduced the index; it is a population fit, not a personal one.
