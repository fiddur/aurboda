# Metric types, and every single measurement

**Setup → Metric types** (`/metric-types`) lists every kind of number Aurboda keeps for you, as
[Activity types](activity-types.md) does for activities. Each metric has a page of its own, and on it
every measurement can be found, opened, changed and deleted.

## The Metric types page

- **Your metrics** come first, grouped (body composition, heart, sleep, lab values and so on): every
  metric that has a measurement, every custom metric, and the ones worked out from a metric that has
  measurements (HRV during sleep, heart rate zones). A row shows the latest value as a link to that
  measurement, and when it was. A custom metric without values says **No values yet**, a metric
  worked out from another says which one it is **From**, and one that Aurboda calculates and stores
  itself (FFMI, the fitness score) is marked **Calculated**.
- **Built-in, no data yet** has the other built-in metrics, in closed groups.
- **Metric catalogue** has the metrics of the [catalogue](metric-catalog.md) you do not have, each with
  its unit and an **Add** button. It adds the metric as its first use would.

The search finds a metric by its name, identifier, description or, in the catalogue, an alias, without
regard to case and accents. While something is typed every group with a match is open.

A metric can have measurements and no definition, as after its custom metric was deleted: those are in
the group **Without a definition**, and their page links to a form that defines the metric again with
the unit its values have.

### Adding a metric

**+ Add Metric** asks for a display name, an identifier (made from the display name until you change
it), a unit, the [kind](trends.md) (level or amount), which direction is better, and optionally the lowest and highest
value it takes. While you type it shows the metrics there are already and the built-in ones that match,
so you do not end up with a second weight.

The identifier has no accents or signs. The display name you gave is kept as the metric's description, and
a description that is only the identifier written out ("Kaffe på morgonen" of `kaffe_pa_morgonen`) is
what the metric is called.

A custom metric is edited, merged into another one and deleted on its own page. Deleting it deletes the
definition; its measurements stay.

## A metric's page

`/metric/<name>` starts with the **Trend**: the current value and a chart of the period you choose. The
chart and **Explore in Chart** both open the metric in the [Chart Explorer](trends.md#chart-explorer)
with that period. Then come the definition (or the unit of a built-in metric), merging, how to measure
it, and its measurements.

The metric rows on the Data page, the entries of a report, the chart of a check-in and the dashboard's
[metric and sparkline cards](dashboard.md#metric-card) lead here.

## Finding one measurement

The metric's page (`/metric/<name>`) has a **Measurements** section with all of them, newest first, 50
at a time, with time, value and source. **Up to** starts the list at a date, or at a time of that date,
and the source can be chosen when there is more than one. Both are kept in the address, so a place in
the list can be linked to: `/metric/weight?date=2026-05-03&time=14:30&source=withings`. Dates and times
are local.

A metric on the Data page (`/data`) opens its measurements of that day.

HRV during sleep, activities and while awake, and the time in heart rate zones, are worked out when
they are read. They have no measurements of their own, and their page links to the ones they come from.

## Changing or deleting it

A measurement's page (`/detail/metric/<time>|<metric>|<source>`) shows the value, its comments and a
link to the measurements around it.

- **Edit** changes the value, the time or both. The edited value is your own (source `aurboda`), also
  when the measurement was synced: the synced one is deleted and yours takes its place, comments
  included, so a later sync does not bring the old value back. A time that already has a value of yours
  is refused.
- **Delete** asks first, since a measurement cannot be restored. A synced measurement stays deleted
  when the source sends it again.
- A value Aurboda **calculates** cannot be changed or deleted. A value that belongs to a
  [lab report](lab-reports.md), a [check-in](check-ins.md) or a [test](tests.md) is changed there, and
  its page links to them.
- **Steps, distance and floors** are counted per day, and a value of your own is read as a whole day's
  total. So only your own can be edited, not a synced one, which may be a single minute. A synced one can
  be deleted, and then no longer counts, in goals and the daily summary either. Of a day's several totals,
  goals and the daily summary count the largest and charts count them all, so to correct a synced total,
  delete it and add your own.
- **Active and total calories** are [calculated from your heart rate](calories.md), but can be given by hand
  as well. When they are calculated again, that replaces a value you edited, and one you deleted is back.
- A metric read from one chosen provider only ([calories](calories.md#calories-from-a-provider)) cannot
  be edited while it is, since a value of yours would not show.

## API and MCP

| REST                                              | MCP tool            | What it does                                                                                                                           |
| ------------------------------------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /metrics`                                    | `list_metrics`      | Every metric with its display name, unit, group, `origin` and latest measurement; the tool with `metric` gives the latest value of one |
| `GET /metrics/:metric/measurements`               | `list_measurements` | A page of measurements, newest first: `until`, `source`, `limit` (50, at most 200) and `cursor`                                        |
| `PATCH /metrics/:metric?time=…&source=…`          | `update_metric`     | Changes one measurement: `new_value`, `new_time` or both; answers with the `id` it has afterwards                                      |
| `DELETE /metrics/:metric?time=…&source=…`         | `delete_metric`     | Deletes one measurement                                                                                                                |
| `POST`, `PATCH` and `DELETE` on `/metrics/custom` | `…_custom_metric`   | The definitions of custom metrics                                                                                                      |

`GET /metrics` marks a metric that cannot be written with `calculated`, and one that is worked out from
another with `derived_from`. `GET …/measurements` answers 400 for such a derived metric. `PATCH` answers
404 when there is no such measurement and 409 when the new time already has a value of yours.
