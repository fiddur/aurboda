# Deduction Rules

Deduction rules automatically create activities when data conditions are met, or [enrich](#enrich-mode) or [retype](#retype-mode) existing ones. Define rules like "when I have a sauna tag, create a sauna activity" or "when I'm meditating and listening to Holosync, create a binaural meditation activity."

## How It Works

Each rule has one or more **conditions** that resolve to time ranges. When all conditions overlap in time (AND logic), an activity is created for the overlapping period.

```
Rule: "Binaural Meditation"
  Conditions:
    - activity type "meditation" exists
    - tag "Holosync" exists
  Output: activity type "binaural_meditation"

Timeline:
  meditation:  |------9:00--------10:00------|
  Holosync:         |---9:15--------10:15---|
  result:           |---9:15--------10:00---|  <-- intersection
```

## Condition Types

| Kind                  | Description                                                                                                                                                           | Example                                                                                                          |
| --------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `activity`            | Matches time ranges of an activity type, optionally filtered by data fields and title                                                                                 | `{kind: "activity", activity_type: "meditation"}`                                                                |
| `activity_data`       | Matches activities of a type whose data field matches (`eq`, `neq`, `exists`, `not_exists`)                                                                           | `{kind: "activity_data", activity_type: "run", field: "route", operator: "exists"}`                              |
| `screentime_category` | Matches screentime in a hierarchical category                                                                                                                         | `{kind: "screentime_category", category: ["Work", "Programming"]}`                                               |
| `location`            | Matches visits to a named location                                                                                                                                    | `{kind: "location", location_name: "Gym"}`                                                                       |
| `after_date`          | Restricts matches to after a date                                                                                                                                     | `{kind: "after_date", date: "2024-06-01"}`                                                                       |
| `scrobble`            | Matches Last.fm scrobbles by artist/track, each covering `duration_seconds`                                                                                           | `{kind: "scrobble", artist: ["Holosync"], duration_seconds: 210}`                                                |
| `media`               | Matches [media plays](../media.md) (MPRIS pushes and non-duplicate Last.fm scrobbles) — see below                                                                     | `{kind: "media", url_host: ["truenakedyoga.com"], min_played_secs: 600}`                                         |
| `activity_feature`    | Matches activities of a type whose computed [feature](routes-and-segments.md#phase-3-run-features-and-categories) compares (`gte`, `gt`, `lte`, `lt`) against `value` | `{kind: "activity_feature", activity_type: "running", feature: "low_hr_fraction", operator: "gte", value: 0.85}` |

An `activity` condition's `title` matches case-insensitively, per `match_mode`: `contains` (the default) or `exact`.

### Media plays

A `media` condition matches plays whose fields satisfy every matcher given (unset matchers match anything):

| Field              | Match                                                                                                                                                                                          |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `url_host`         | Any of these hosts, or a subdomain of one (`www.truenakedyoga.com` matches `truenakedyoga.com`). Plays without a parsable URL (all Last.fm plays) never match                                  |
| `title`            | Per `match_mode` (`contains`, the default, or `exact`), case-insensitive                                                                                                                       |
| `artist`           | Any of these, per `match_mode`                                                                                                                                                                 |
| `player`           | Any of these, exact and case-insensitive (`firefox`, `mpv`)                                                                                                                                    |
| `min_played_secs`  | `played_secs` at least this. Plays without `played_secs` (Last.fm) never pass                                                                                                                  |
| `min_played_ratio` | `played_secs / track_secs` at least this (0–1). **Skipped** when the track length is unknown (Last.fm, some mpv files) — combine it with `min_played_secs` for a threshold that always applies |

A matching play covers `started_at`–`ended_at`; a Last.fm play (no end) covers one minute.

## Enrich Mode

With `mode: "enrich"`, a rule creates nothing: it patches data onto existing activities of `output_activity_type`
that overlap the matched ranges. `output_data` keys are only filled when missing, and `data._enriched_by` records
the rule id. Data is written in place on the matched rows; [`output_title_field`](#copying-a-data-field-into-the-title-output_title_field)
can also set their title. An activity without an end time counts as one hour long, so one that started long before a
match is not enriched by it.

### Copying a play title (`output_media_field`)

In enrich mode, a rule with at least one `media` condition can copy the title of a matching play into a data field:

```json
"output_media_field": { "field": "session_name", "strip_pattern": "\\s*—\\s*True Naked Yoga$" }
```

- For each enriched activity, the plays matching **every** `media` condition within the activity's matched span are
  considered, and the one with the most `played_secs` wins (ties: the earliest). Several videos in one session
  therefore give the longest one's title.
- `strip_pattern` is a JavaScript regular expression (flags `giu`, at most 200 characters); every match is
  removed, then whitespace is collapsed and trimmed. An empty result writes nothing. An invalid pattern is
  refused when the rule is saved; one that takes too long on a play title makes the rule fail for that
  evaluation, with an entry in the audit log, and writes nothing; it is not tried again for ten minutes.
- The field is filled when missing, and **overwritten only while it still holds the value this rule wrote**
  (`_enriched_by` is this rule and `_enriched_values` records what it wrote), so re-evaluating after editing the
  pattern updates old values. A value set by anyone else, or edited by hand after the rule wrote it, is never
  overwritten. Unchanged values are not rewritten. An activity enriched before `_enriched_values` existed has no
  record: the rule adopts the field when it already holds what the rule would write, and otherwise keeps it.
- `_enriched_by` holds a single rule id: the last rule that enriched the activity. If another enrich rule later
  touches the same activity, this rule no longer recognises the value as its own and falls back to fill-only there —
  it never overwrites a value it did not write. To refresh such a value, clear the field on the activity and
  re-evaluate.
- The API rejects `output_media_field` outside enrich mode, without a `media` condition, or with a pattern that does
  not compile.

See [Media plays](../media.md) for a full example.

### Copying a data field into the title (`output_title_field`)

In enrich mode, `output_title_field` names a data field whose value becomes the title of each activity the rule
enriches — for example the `session_name` an `output_media_field` rule writes, so a Garmin yoga session titled
"Yoga" becomes "Heart-Opening Yin Yoga with Jade":

```json
{
  "name": "Yoga title from session",
  "mode": "enrich",
  "conditions": [
    {
      "kind": "activity",
      "activity_type": "yoga",
      "data_filters": [{ "field": "session_name", "operator": "exists" }]
    }
  ],
  "output_activity_type": "yoga",
  "output_title_field": "session_name"
}
```

- The rule only replaces a title nobody chose: a blank one, the type's name (its display name or prettified key,
  case-insensitive), or the title the rule wrote itself (`data._titled_by` is the rule and `data._titled_value` is
  still the current title). So the title **follows the field** as it changes, until someone types another title —
  then that title is kept for good.
- The value is trimmed; a missing, blank or non-string field never clears or blanks a title.
- The title is written through the same update path as a manual edit, after the rule's data enrichment (so a field
  filled in the same pass is used). A synced activity (Garmin, Health Connect, …) therefore gets an aurboda override
  carrying the title, and a re-sync of the source row — which resets the source row's own title — leaves it alone.
  The override takes the synced row's data at that moment; later enrichment writes onto both rows. A synced row
  that already has an override is left alone whatever its `superseded_by` mark says: the override is read as its
  own activity and judged by its own title and data, so a title typed by hand on it is kept.
- It may stand alone, or join `output_data` / `output_media_field` in one rule; a rule with only
  `output_title_field` changes nothing but titles.
- Like any rule it runs when the rule is created or updated and then on new mutations (a synced or enriched
  activity); to re-run it over all history, use the evaluate endpoint (`POST /deduction-rules/evaluate`, MCP
  `evaluate_deduction_rules`).
- A preview counts the larger of the activities whose data and whose title would change, from the data stored now.
- The API rejects `output_title_field` outside enrich mode; switching a rule's mode away from enrich in the web UI
  clears it. Feed posts of a retitled activity show the new title (see [Feed](feed.md)).

### Categorising runs (`output_category`)

In enrich mode, `output_category` (snake_case, e.g. `low_hr`) gives each activity of `output_activity_type` the
rule matches a **run category**. Categories live in the activity's data:

```json
{
  "run_categories": [
    {
      "category": "low_hr",
      "reasons": ["time at or below the low-HR ceiling 91.2% ≥ 85.0%"],
      "rule_id": "…"
    },
    { "category": "race", "reasons": [] }
  ],
  "run_categories_excluded": ["tempo"]
}
```

- **Ownership.** A rule only ever touches the entry carrying its own `rule_id`. Entries without a `rule_id` were
  set by hand and are never changed; when one already names the rule's category, the rule adds no entry of its
  own (and removes one it had), so a category never shows twice. Other rules' entries are left to those rules. Two rules may give the same
  category (the seeded "Long run" pair below) without interfering.
- **Which row.** Only the row the merged view shows carries a category: an activity of the type (or a descendant)
  that is not superseded and has no live override. When a synced run has an override, the override gets the
  category and the synced row never does (an entry left on it is removed).
- **Removal.** Every evaluation looks at those rows in the window, and at any row in the window that still holds
  the rule's entry: the entry is added or updated where the row overlaps a match and removed everywhere else, so a
  re-tuned rule takes its category back from runs it stopped matching, and a run retyped to another type loses it.
  This also runs when nothing matches in the window.
- **Concurrent edits.** The rule writes `run_categories` only if it is still what the rule read; when someone
  changed it meanwhile, the rule reads the row again and decides once more, then gives up with an audit-log
  warning.
- **Exclusions.** A category in `run_categories_excluded` (the user removed it) is never added, and the rule's own
  entry for it is removed.
- **Reasons.** One line per `activity_feature` condition of the rule, with the activity's value when its features
  are there (`"time in zone 4 2.6% ≤ 3.0%"`): fractions as percentages with one decimal, durations as `N s`, `N min` or `h:mm`, ratios
  with two decimals. A synced run retyped through an override is categorised on the override, and its reasons read
  the features stored under the synced row.
- An entry is only written when it changes (reasons included), so a settled window writes nothing. A preview
  counts the activities whose categories would change.
- The API rejects `output_category` outside enrich mode; switching a rule's mode away from enrich in the web UI
  clears it.
- **Deleting** a rule removes its entries from every activity's `run_categories` (manual and other rules' entries
  stay). **Editing** a rule so that it no longer categorises — clearing `output_category` or leaving enrich mode —
  removes them too (REST `PATCH` and MCP `update_deduction_rule` alike). **Disabling** a rule keeps them as they
  are; it just stops updating them.
- A rule that fails to evaluate (a database error, say) is logged to the audit log and counted as 0; the rules
  after it still run.

#### Default run-category rules

The first time run features are computed for a **running** activity (`running` or a descendant type), these
enrich rules on `running` are created once; features of other activities seed nothing. Seeding is all-or-nothing:
the settings flag `run_category_rules_seeded` is claimed and every rule inserted in one transaction, so concurrent
jobs cannot seed twice, a failed insert (logged to the audit log) rolls the whole seed back for a later run to
retry, and once seeded a deleted default rule is never re-created. They are ordinary rules — edit, disable or
delete them like any other.

| Name                | Category    | Conditions                                                                 |
| ------------------- | ----------- | -------------------------------------------------------------------------- |
| Low-HR run          | `low_hr`    | `low_hr_fraction ≥ 0.85`, `zone4_fraction ≤ 0.03`, `zone5_fraction ≤ 0.02` |
| Interval run        | `intervals` | `interval_count ≥ 3`, `work_block_cv < 0.4`, `work_rest_pace_ratio ≥ 1.12` |
| Long run            | `long`      | `moving_s ≥ 5400`                                                          |
| Long run (vs usual) | `long`      | `duration_vs_median_90d ≥ 1.5`                                             |
| Tempo run           | `tempo`     | `zone4_fraction ≥ 0.5`, `pace_cv ≤ 0.15`                                   |
| Hard run            | `hard`      | `zone5_fraction ≥ 0.4`                                                     |

"Low-HR" stands for "≤ 5 % in zones ≥ 4": there is no combined zone-4+5 feature, so it caps zone 4 at 3 % and
zone 5 at 2 %, which together are never looser than 5 %.

## Retype Mode

With `mode: "retype"`, a rule changes the type of existing activities to `output_activity_type`. The rule needs
exactly one `activity` condition, which selects the activities to change; the other conditions only narrow it down
in time (an activity is retyped when it overlaps their intersection). For example, to turn Garmin activities recorded
with a custom "Sex" profile — which Garmin reports as its base sport, `other` (stored as `other_workout`), titled
"Sex" or "`<place> Sex`" — into the `sex` type:

```json
{
  "name": "Sex from Garmin",
  "mode": "retype",
  "conditions": [{ "kind": "activity", "activity_type": "other_workout", "title": "sex" }],
  "output_activity_type": "sex",
  "output_title": "Sex"
}
```

- A synced activity (Garmin, Health Connect, …) gets an aurboda override carrying the new type, exactly like a manual
  type change, so the next sync of the source row does not undo it. An aurboda activity is changed in place.
- `output_title`, when set, replaces the title; `output_data` only fills fields that are missing. `data._retyped_by`
  records the rule id.
- Activities already overridden are reached through their override, rows produced by rules are never retyped, and an
  activity already of the target type is skipped, so re-evaluation changes nothing twice.
- The new type's data schema applies, as for a manual type change: if it has required fields the activity lacks,
  that activity is not retyped and an audit-log warning names it. Supply them in `output_data`.
- Deleting or disabling the rule does not change retyped activities back; edit them like any other activity.
- Changing `output_activity_type` does not move the activities retyped earlier: they keep the old type, and the rule
  no longer finds them.

## Adding people (`output_people`)

In every mode, `output_people` (person ids, 1 to 20, unique) adds those [people](people.md) to the
**With** field of each activity the rule creates, enriches or retypes. Use it with a free-text field naming who an
activity was with: an enrich rule with an `activity_data` condition on that field and only `output_people` is a valid
rule, and links the person to every matching activity, old and new.

```json
{
  "name": "Fika with Anna",
  "mode": "enrich",
  "conditions": [
    {
      "kind": "activity_data",
      "activity_type": "fika",
      "field": "with_whom",
      "operator": "eq",
      "value": "Anna"
    }
  ],
  "output_activity_type": "fika",
  "output_people": ["<Anna's person id>"]
}
```

- The rule never removes anyone. Removing a person from the rule (or clearing `output_people`) does not take them
  off the activities it already enriched or retyped. Activities the rule _created_ are deleted and re-created when the
  rule is edited, so they carry the rule's people as they are after the edit.
- A rule adds each of its people to an activity **once**. It records each person it has considered for an activity,
  whether it added them, found them already there or skipped them, so a person taken off by hand stays off.
- A rule adds nobody to an activity whose people were **set by hand**: one with a person no rule added. People added
  by rules do not count, so two rules can each add their own person to the same activity. The first evaluation
  decides: an activity skipped because its people were set by hand is not filled later when it is emptied.
- Taking a person a rule added off by hand clears the rule's "added" mark for them, so putting them back by hand
  later makes the activity's people set by hand. Taking off a person the rule has no record for (one added before
  rules kept records) records them as considered for every rule that names them, so no rule adds them back.
- A person added to the rule later is still added to the activities it handled before, under the same two rules.
- "The activity" is what the activity list shows as one: a synced row and its override, or the rows of a merge. A
  person set by hand on any of them protects all of them.
- Deleting the rule drops its record; the people it added stay.
- Enrich links the people to the rows the data enrichment reads (every row of `output_activity_type` overlapping a
  match, synced or not); a link never creates an override, as with a manual people-only edit. Retype links them to
  the activities it retypes in that run and, on every run, to the activities of `output_activity_type` in the
  window that it retyped earlier (marked `_retyped_by` with the rule's id), which no longer match its activity
  condition: a person added to a retype rule later reaches them too, even on a run with no match. Those earlier
  activities are found by the mark _and_ the rule's current `output_activity_type`, so once the output type is
  changed, the activities retyped under the old type no longer gain people added later.
- Saving a rule with an unknown, deleted or malformed id is a `400` naming it. A person deleted after the rule was
  saved is skipped when it runs; the rule keeps the id, and the rule list shows it as "a removed person".
- Re-running a rule on activities that already have its people changes nothing and counts nothing; the preview
  (`would_affect`) counts the activities that would gain at least one person. Adding people fires no change
  notification, and `output_people` does not change which activity types a rule references, so it never re-triggers
  rule evaluation.
- The web rule editor has a **With** picker (the one the activity forms use) in every mode; the rule list shows
  "with Anna, Bo" after the output type.

## Merge Gap

When `merge_gap_seconds` is set, nearby matching time ranges are coalesced into a single activity. For example, with a 10-minute merge gap, two sauna tags 5 minutes apart produce one sauna activity spanning the full period.

## Rule Chaining

Rules are evaluated in **priority order** (0 first, then 1, then 2). Activities created by priority-0 rules are visible to priority-1 rules, enabling chaining:

- **Priority 0:** Tag "sauna" -> `sauna` activity
- **Priority 1:** `sauna` activity + tag "cold_plunge" -> `contrast_therapy` activity

Maximum chain depth is 2 (priorities 0, 1, 2).

## Retroactive Evaluation

When a rule is created or updated, it is immediately evaluated against the last 90 days of historical data. Existing activities produced by the rule are cleaned up and re-created.

## Examples

**Simple tag-to-activity conversion:**

```json
{
  "name": "Sauna sessions",
  "conditions": [{ "kind": "tag", "tag_name": "sauna" }],
  "output_activity_type": "sauna"
}
```

**Multi-condition with merge gap:**

```json
{
  "name": "Binaural Meditation",
  "conditions": [
    { "kind": "activity", "activity_type": "meditation" },
    { "kind": "tag", "tag_name": "Holosync" }
  ],
  "output_activity_type": "binaural_meditation",
  "merge_gap_seconds": 300
}
```

**Screentime-based activity:**

```json
{
  "name": "Coding sessions",
  "conditions": [{ "kind": "screentime_category", "category": ["Work", "Programming"] }],
  "output_activity_type": "coding",
  "merge_gap_seconds": 600
}
```

## API

- `GET /deduction-rules` -- List all rules
- `POST /deduction-rules` -- Create a rule (triggers retroactive evaluation)
- `PATCH /deduction-rules/:id` -- Update a rule (re-evaluates retroactively)
- `DELETE /deduction-rules/:id` -- Delete a rule and its generated activities
- `POST /deduction-rules/evaluate` -- Manually trigger full re-evaluation

- `POST /deduction-rules/preview` -- Dry-run a rule definition over the last 90 days. When editing a saved rule,
  pass its id as `rule_id` (an unknown id is a `404`): the dry run then reads what that rule already decided, so an
  activity whose person it added and someone took off by hand is not counted again. Without it the dry run is a new
  rule's. The web rule editor sends the id when previewing a saved rule.

MCP tools: `list_deduction_rules`, `add_deduction_rule`, `preview_deduction_rule`, `update_deduction_rule`, `delete_deduction_rule`, `evaluate_deduction_rules`.

## Technical Details

- Generated activities use `source: "deduction-rule"` and store the rule ID in `data.rule_id`
- The unique constraint `(source, activity_type, start_time)` prevents duplicate activities
- Stale activities (from previous evaluations that no longer match) are automatically cleaned up
- Rule evaluation is debounced per-user (5-second window) when triggered by data syncs
- A change to an activity re-evaluates only the rules whose conditions (`activity`, `activity_data`,
  `activity_feature`) or `output_activity_type` reference its type or an ancestor of it, plus every rule
  with a `screentime_category` condition. Sync completions, media-play pushes, Strava imports (which
  also write GPS locations), an OwnTracks location push (for that point's hour), a Home Assistant sync
  that stored new locations (over its sync window) and creating, changing or deleting a named location
  (the last 90 days) re-evaluate all rules
- A rule's output re-triggers evaluation of the other rules (and auto-share) only when it actually
  changed an activity. Re-evaluating a window whose generated activities are already in place writes
  nothing and triggers nothing, so rules that match the same history settle instead of re-running each
  other.
- Each evaluation records a run per rule (`deduction_rule_runs`). Its `activities_created`, like the
  audit log's, counts only the activities the pass actually wrote, so a settled window records 0; runs
  older than 30 days are deleted by the daily prune job, together with the audit log
- The `output_activity_type` must reference an existing [custom activity type](activity-types.md)
