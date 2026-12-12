# Calorie Computation

Aurboda computes per-minute total and active calorie burn from heart-rate data using a zone-METs model anchored on the user's calibrated HR zones and lab-measured (or formula-estimated) BMR. Both `calories_total` and `calories_active` are written per-minute with source `aurboda`, and by default aurboda is the source these metrics are read from — Health Connect / Garmin / Apple Health daily totals are excluded from queries to avoid double-counting against the per-minute series. A user can read a provider's daily totals instead (see [Calories from a provider](#calories-from-a-provider)).

## Calories from a provider

The `energy_source` user setting chooses where `calories_active` and `calories_total` are read from. It is set on Data sources > Aurboda ("Calories from"), with `PATCH /user/settings` or the MCP tool `update_user_settings`; null resets it.

| `energy_source`     | Read from                                                                                              |
| ------------------- | ------------------------------------------------------------------------------------------------------ |
| `aurboda` (default) | `aurboda` (and legacy `aurboda_gap_fill`): the per-minute calculation on this page                     |
| `garmin`            | `garmin`: the Garmin daily summary's active and total kilocalories, one point per day                  |
| `health_connect`    | `health_connect_aggregate`: Health Connect's daily totals from the Android app                         |
| `apple_health`      | `apple_health_aggregate`: Apple Health's daily totals from [Health Bridge](../health-bridge.md#energy) |

Only a provider's daily-total source is read, never its per-record one (`health_connect`), which would count twice against the total. The choice applies to every read of the two metrics: metric queries, statistics, daily aggregates, bucketed series, charts and their first day, trends, challenges, goals and their history (a day is the sum of its rows from the chosen sources), period summaries and the meals energy balance. A day the provider has no total for shows none; there is no fallback to Aurboda's numbers.

Each provider's total sits at the local midnight of its day (Garmin's at its own start of the day, else in your time zone). A total sent again for the same date replaces the earlier one, also when it comes under another time zone after travel, so the day never counts both; only a Health Connect or Apple Health total stored before Aurboda tracked this keeps its row when its date is sent again under another zone. Garmin totals stored earlier sit at 12:00 UTC until their day is synced again, which moves them.

Two kinds of reads keep Aurboda's per-minute calories whatever the choice, because they need minute-level timing and a provider sends one total per day:

- training load (active-calorie impulses), and
- calories over an activity's own window: a shared activity's calories, an activity's metric series, the series of a shared activity post, and the extra metrics of the activity-impact and HRV-activities analyses.

Manual writes of the two metrics are refused or allowed as before, by the default sources. Aurboda keeps computing its calories in the background whatever the choice, so switching back is immediate; while a provider is chosen, the computed minutes are not queued for [Health Connect](#outbound-sync-to-health-connect), so Health Connect's daily total does not take in Aurboda's own numbers. Choosing a provider stops these writes from then on only: the records Aurboda already wrote to Health Connect, and the entries already queued, stay, so Health Connect's totals for earlier days can still contain Aurboda's numbers.

## Zone-METs Model

For each minute of HR data:

1. Look up METs at the average HR by linear interpolation between anchors placed at the user's HR zone boundaries:

   | Boundary HR (bpm)   | METs |
   | ------------------- | ---- |
   | ≤ `resting_hr`      | 1.0  |
   | `hr_zone_start[1]`  | 2.0  |
   | `hr_zone_start[2]`  | 4.0  |
   | `hr_zone_start[3]`  | 6.0  |
   | `hr_zone_start[4]`  | 8.5  |
   | `hr_zone_start[5]`  | 11.0 |
   | ≥ `observed_hr_max` | 13.0 |

2. Convert METs to kcal/min by scaling against BMR/min: `kcal_total = max(BMR/min, METs × BMR/min)`. The `max` clamps very low HR readings to the BMR floor — at and below `resting_hr`, the user still burns BMR.

3. `kcal_active = kcal_total − BMR/min`. Zero at rest, ramps with intensity.

### Why not Keytel?

Earlier versions used the [Omnicalculator/Keytel HR formula](https://www.omnicalculator.com/sports/calories-burned-by-heart-rate). That formula was empirically calibrated against steady-state exercise data (HR > ~60 % HRmax) and systematically overshoots at resting and light-activity HR — its implicit BMR is higher than reality for most users. Replaying 14 days of intake against a stable-weight user, Keytel + lab BMR + a `resting_hr × 1.2` baseline landed +21 % over intake; replacing that baseline with `BMR/min` (the "physiologically clean" variant) made it +92 %; the zone-METs model landed within +10 %. Zone-METs is anchored on the user's actual physiology rather than a population-fitted exercise formula, so it generalises better to all-day wear.

## BMR Resolution

Priority order:

1. **Lab measurement** — most recent `basal_metabolic_rate` metric within 2 years (e.g. from an InBody scan).
2. **Mifflin-St Jeor estimate** — `10·weight + 6.25·height − 5·age + 5` (males) / `− 161` (females). Requires the `height` metric (looked back up to 10 years).

If neither is available, computation is skipped with `skipped_reason: 'no BMR and no height for fallback'`. The response includes `bmr_source: 'lab' | 'mifflin_st_jeor'` so callers can distinguish.

## Other Required Inputs

| Input              | Source                                                              | Lookback           |
| ------------------ | ------------------------------------------------------------------- | ------------------ |
| Sex                | `sex` user setting                                                  | required           |
| Birth date         | `birth_date` user setting                                           | required (for age) |
| Weight             | `weight` metric                                                     | 90 days            |
| Height             | `height` metric (for BMR fallback only)                             | 10 years           |
| Resting HR         | `resting_heart_rate` metric (else 60 bpm)                           | 90 days            |
| HR zone boundaries | `hr_zone_start` setting (else age-based, then HRR-derived fallback) | live               |
| Observed HR max    | `settings.training_load.observed_hr_max` (else `220 − age`)         | live               |

If the resolved zone-1 start lands at or below the resting HR (user has not set zones and the age-based default is too low for them), zones are re-derived from HRR percentages (50/60/70/80/90 % of `observed_hr_max − resting_hr` above resting).

## Hold-Last-Value Interpolation

For sparse HR data (e.g. Oura's 5-minute intervals), the last HR reading is held forward up to `MAX_HOLD_MINUTES = 5`. Beyond that gap, minutes get no per-minute HR data (and fall back to the BMR floor).

## Full-Day BMR Floor

Because aurboda is the only source counted for `calories_total`, the computation must produce a per-minute row for every minute of every affected day — otherwise daily sums would be missing BMR for the hours without HR coverage.

`computeAndStoreCalories(user, start, end)` therefore expands `[start, end]` to local-day boundaries before any work, fetches HR for the expanded range, computes zone-METs minutes from HR, then walks every minute in the range:

- HR-covered minutes get METs-scaled `calories_total` + `calories_active`.
- Minutes without HR coverage get `calories_total = BMR/min` and no `calories_active` row.

DST is handled via `getLocalDayStart` (re-anchored each chunk iteration to local midnight, not by a constant 24 h step).

## Storage

Both metrics are stored in `time_series` with `source = 'aurboda'`. The `aurbodaOnlyMetrics` / `energySourceOptions` in `packages/api-spec/src/schemas/common.ts` (applied via `getSourceFilter` and `querySplitByCumulative`, with the user's choice from `energySourcesFor` in `apps/backend/src/db/energy-sources.ts`) restrict every read of `calories_active` and `calories_total` to one set of sources: by default `aurbodaOnlySources`, aurboda's per-minute data. Rows from `source = 'garmin'` (written by `apps/backend/src/integrations/garmin/process.ts` from the Garmin Connect daily summary), `source = 'health_connect_aggregate'` (written from the phone's HC aggregate) or `source = 'apple_health_aggregate'` (Health Bridge) are always stored, and read only while the user has chosen that provider. The settings are read only when a query includes a calorie metric. The separate `cumulativeSources` list governs the other cumulative metrics (e.g. steps, distance). See [docs/garmin.md](../garmin.md) for the Garmin-direct caveat.

## Triggers

Calorie computation runs in three places:

| Trigger                                                    | Range passed by caller      | Effective range after day-expansion |
| ---------------------------------------------------------- | --------------------------- | ----------------------------------- |
| Health Connect HR sync (`POST /sync/health-connect/...`)   | HR-batch window (≈ minutes) | The whole local day(s) it overlaps  |
| Oura sync (sleep / session HR samples)                     | Sample range                | Whole local day(s)                  |
| Manual recompute (`recalculate_calories` MCP tool or REST) | User-provided, or full      | Whole local day(s)                  |

Each call is authoritative for the day(s) it touches: it deletes any prior aurboda rows in the expanded range, and any `aurboda_gap_fill` rows, and re-writes from scratch. There is no incremental "skip already-computed minutes" optimisation any more — the operation is fast enough at one day at a time and avoids the partial-day inconsistency the prior incremental path could create.

## Outbound Sync to Health Connect

Per-minute `calories_active` rows (HR-derived only — minutes that fell back to the BMR floor have no active row) are queued, while `energy_source` is unset or `aurboda`, for outbound sync to Health Connect as `ActiveCaloriesBurnedRecord`, so other phone apps see the same active-calorie estimate Aurboda uses. `calories_total` is not synced back — Health Connect derives its own total from `Active + Basal`.

A recompute offers every minute it touched, but a minute whose latest queue row (pending or synced) already carries the same payload is not queued again — only new and changed minutes get a row ([#1241](https://github.com/fiddur/aurboda/issues/1241)). The daily prune job (`services/audit-log-prune-queue.ts`) deletes `synced` queue rows older than 14 days (pending and failed rows stay, as does each activity's newest row with a Health Connect record id, which a later delete or update of that activity needs), so the sync history only reaches back two weeks.

### Legacy `aurboda_gap_fill` rows

Earlier versions wrote a baseline for minutes without HR under its own source, `aurboda_gap_fill`, so that a gap-fill run before the day's HR arrived (common with out-of-order syncs) could not block the HR-based computation for those minutes. The full-day BMR floor above replaced it; `aurboda_gap_fill` is still one of `aurbodaOnlySources`, so old rows are read until a recompute of their day deletes them.

## Migration

After deploy, run a full recompute via the MCP tool `recalculate_calories` (or `POST /api/metrics/recalculate-calories` with empty body). It walks every day with HR data, deletes prior `aurboda` / `aurboda_gap_fill` rows for both metrics, and writes the new per-minute series. Older days without HR data are left untouched.

## Key Files

| File                                               | Purpose                                                                                |
| -------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `apps/backend/src/services/calories.ts`            | Zone-METs formula, BMR estimator, MAX_HOLD_MINUTES, types                              |
| `apps/backend/src/services/calorie-computation.ts` | Orchestration: BMR/zones resolution, day-aligned recompute                             |
| `apps/backend/src/db/time-series.ts`               | DB read/write, source filtering for aurbodaOnly metrics                                |
| `apps/backend/src/db/energy-sources.ts`            | The user's `energy_source` as the sources calories are read from                       |
| `apps/backend/src/db/cumulative-query.ts`          | Routes cumulative metrics to the aurbodaOnly source filter                             |
| `packages/api-spec/src/schemas/common.ts`          | `aurbodaOnlyMetrics`, `aurbodaOnlySources`, `energySourceOptions`, `cumulativeMetrics` |
