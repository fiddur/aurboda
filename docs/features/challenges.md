# Challenges (federated competitions)

Start a challenge to compete with friends: most steps this week, most kilometres this month, most
hours of strength training, most push-ups in one set, who gets the most stronger in three months, or who
gains the most on a whole fitness assessment.
Everyone who joins, on this server or on another Aurboda server, shows up on a live race chart and
leaderboard, and the only thing a member shares is that one measure over the challenge's dates. A
challenge scored by [improvement](#improvement-in-percent) also shares your start value, which can be up
to 90 days older than the challenge, and your value now; an [assessment challenge](#assessment-challenges)
shares your points on each test. Create, join and share challenges from
**Challenges** in the sidebar; [Using it in the web app](#using-it-in-the-web-app) has the details,
and the rest of this page describes how it works.

A **challenge** is hosted by one user and measures a single built-in metric or
activity type — as a cumulative total — over a date span. Other users **join**,
including from a **different Aurboda instance**, and the challenge page shows a race
chart + leaderboard of each member's running total.

Challenges build directly on the [sharing](./sharing.md) foundation: the same
public `/u/:username/:slug` namespace, slugged public-or-unlisted visibility, the
base-URL federation identity, and the bucketed-data engine behind dashboards.

## Model

- **Spec (v1):** one `metric` (e.g. `steps`, summed) or `activity_type` (e.g.
  strength-training hours, summed) over `[start_ts, end_ts)` in a chosen timezone.
  Scoring is the cumulative total. Chart buckets (days, weeks, hours) follow the
  **challenge's** timezone — the host's choice, copied into each member's
  participation — not each member's own, so every member's days line up. An unknown
  timezone falls back to UTC.
- **Measure spec:** an `activity_type` spec can instead score a
  [list-item measure](./activity-types.md#exercises-and-measures) of each session
  (`spec.measure`), optionally over one item value (`filter_field` = an item path such as
  `sets.exercise`, `filter_value` = `Push-ups`, compared trimmed and case-insensitively).
  Each bucket is the measure aggregated over the bucket's sessions by `aggregation`.
  "Most push-ups in a month" is `total_reps` with `sum` (the score is the summed reps, as
  for any cumulative challenge); "most push-ups in one set" is `max_reps` with `max`.
  `max` needs a measure, and scores a member by their **best bucket** rather than the
  sum, so the race chart plots the running best instead of a running total. A session
  without the filtered exercise is not data: it adds nothing and does not move
  `last_updated`.
- **Improvement:** `aggregation: "pct_change"` scores how much each member improved, in
  percent of their own start; see [Improvement in percent](#improvement-in-percent).
- **Assessment:** `source_type: "scorecard"` with `aggregation: "change"` scores the points a member gains
  on the tests of a [fitness scorecard](fitness-scorecard.md) copied into the spec; see
  [Assessment challenges](#assessment-challenges).
- **Spec, dates and timezone frozen once a remote member joins:** a member from another
  instance keeps the spec, start, end and timezone it joined with in its participation and
  scores over that window, so a host may not change them under it (#1324, #1573). Once the
  challenge has an active remote member, `PUT /challenges/:id` and the `update_challenge`
  MCP tool refuse a `spec`, `start_ts`, `end_ts` or `timezone` that differs from the
  stored one (REST `409`, _"The scoring can't change…"_ or _"The dates and timezone can't
  change…"_); an unchanged value in the body passes. Name, visibility, `announce_winner`
  and the banner stay editable, and a host can still fix the dates before anyone remote
  joins. The check is part of the `UPDATE` itself (`WHERE NOT EXISTS` an active remote
  member), so a member joining between reading and writing the challenge cannot slip
  past it. Members on the host's own instance are scored from the current challenge, so
  they do not freeze it.
- **A participation follows its host** (#1737). A joined challenge is kept as a copy in
  the joiner's participation; the copy follows the host's challenge rather than staying as
  joined. On the same instance it follows everything: a successful update pushes the new
  name, spec, dates and timezone to every local member's participation (best effort per
  member), and listing participations (`GET /challenges/participations/mine`, MCP
  `list_challenges` with `kind: "joined"`) repairs any local copy that still differs. For a challenge
  hosted elsewhere only the **name** follows: when the host was not asked in the last six
  hours (`host_checked_at`), listing asks it in the background (at most five per list), so
  a rename shows on the next load (cut to the 120-character name limit); a different
  window or spec from the host is ignored, since it is frozen once a remote member has
  joined. A participation is stored under its canonical challenge URL (no query, fragment
  or trailing slash), and the push compares canonical forms, so a row stored under another
  spelling is still found. The copy keeps following for as long as the participant keeps
  it, also after the host removed them as a member (on this instance through the repair on
  listing, since the push only reaches current members): only the member list differs.
- **Members** are identified by their full public base URL
  (`https://host/u/user`). The host is always a member. A member contributes data
  through a capability **data endpoint** on their own instance.
- **Same instance is just an optimization:** when a member's host is this instance,
  the aggregator reads their data in-process instead of over HTTP. One join protocol,
  one data shape.
- **Visibility:** the `visibility` field is the shared `ShareVisibility` vocabulary
  (`public`/`unlisted`) also used by shared dashboards and the feed (see
  [Sharing](./sharing.md)). `public` challenges are listed on the host's `/u/<user>`
  profile; `unlisted` ones are reachable only by their slug. Stored as an `is_public`
  boolean and mapped at the API boundary.
- **Chart granularity (`spec.bucket_size`):** controls only the race chart's
  resolution — never the score (the cumulative total is bucket-size-independent).
  `auto` (default) adapts to the window so short challenges show intraday progress and
  long ones stay readable/cheap: ≤1d → 5-minute, ≤3d → 15-minute, ≤14d → 1-hour,
  ≤120d → daily, else weekly. A creator can instead fix a coarser bucket
  (`1d`/`1w`/`1M`) for very long challenges. The resolved size is exposed to viewers as
  `effective_bucket_size` on the public challenge; because it derives purely from the
  window, every instance resolves the same size, so members' series stay aligned.
- **Banner (optional):** the host can set one banner image per challenge. It is
  normalised to a 1200×630 WebP (cropped to cover, metadata stripped) and stored in
  the host's DB (`challenge_banner`, one row per challenge, apart from `challenges` so
  listing never loads image bytes; deleted with the challenge). It becomes the
  background of the challenge's Open Graph card (text drawn over a darkening overlay,
  in place of the themed gradient) and the hero at the top of the public challenge
  page. Removing it brings back the themed card.

## Improvement in percent

A challenge with `aggregation: "pct_change"` (unit `%`) ranks members by how much they improved since
their own start, so a beginner and an experienced lifter can compete.

**What it can measure** (anything else is refused with a message saying so):

- a metric: the overall [strength score](strength-score.md) (`strength_score`), one muscle group's
  (`strength_score_<group>`), or `vo2_max` (`improvementMetrics` in `packages/api-spec`);
- a record on one exercise: an activity type with `measure` `e1rm`, `max_weight`, `max_time` or
  `max_reps`, and `filter_field` `sets.exercise` with the exercise as `filter_value`.

**The score** is `(level − baseline) / baseline × 100`, stored with two decimals and shown with one:

- The **baseline** is the start value: the latest reading (a metric) or the best record (an exercise) in
  the 90 days before the challenge starts. Someone without one gets the level at the end of their first
  day with a reading or session after the start, whenever that comes; that day never counts as a gain. A
  value of 0 is no baseline.
- The **level** is the latest reading for a metric, so the score can fall, also below 0. For a record it is
  the best so far, never below the baseline.
- A stored strength score counts from the end of its day, so a workout on the first day of the challenge is
  a gain and not part of the start value. For a member in another time zone their day counts as the challenge's
  day of the same date.
- The **overall strength score** is the mean of the muscle groups the member had a score for at the baseline.
  A group that gets its first score later does not count, so a first curl cannot lower anyone.
- **Someone without a baseline** has no score: they rank after everyone who has one, also after someone below
  0, and the leaderboard shows "—" and "No result yet". `total` is then 0 and `baseline` null; `standingScore`
  in `packages/api-spec` is the one place that decides it.

**Buckets are increments.** Each bucket holds the change of the score in that bucket, in percentage points, so
the buckets add up to the score as they do for `sum`, and every chart that adds them up draws the right line.

**Matching the exercise.** Names are matched through the exercise catalogue: when the challenge's exercise
resolves to a catalogue entry, all of a member's names that resolve to the same entry count, whatever they are
called. A name is resolved by the entry's own name, its aliases, or the member's own link to it; any other name
has to match as written. `sum`, `count` and `max` challenges keep matching by name only.

**What a member shares.** `baseline` and `current`, in the measured value's own unit, are part of the public
standings next to `total`, so everyone who can open the challenge sees "62 → 71" under "+14.5%". The page you
join from says so before the Join button, and the form says so to you who create one. A challenge on the overall strength score also shares the points of
each muscle group, at the start and now (`breakdown`), for the [comparison](#the-comparison-table).

## Assessment challenges

A challenge on a fitness scorecard, such as Galpin's 8 areas of tests: everyone takes the same tests, and the
one who gains the most points from their own start wins. Nobody has to have a scorecard to join.

**The spec** has `source_type: "scorecard"`, `pattern: "scorecard"`, `unit: "points"`, `aggregation: "change"`
and `scorecard`, a copy of the scorecard's definition. The copy is the challenge's own: changing the scorecard
it came from changes nothing. It needs at least one test with a `reference`, holds at most 60 tests, and drops
the reminders. Because it has to mean the same on every server, a test that reads a custom metric (neither
built in nor in the [metric catalogue](metric-catalog.md)) or an exercise given by name is refused with a `400`
that names the tests; the computed scorecard marks them `local_only`, and the web form leaves them out and says
which. A card from another server is checked in the same way before its challenge is shown or joined, and the
join page says why it is refused.

**What counts, per test.** The points are those of the [Fitness page](fitness-scorecard.md#the-score), whole
numbers by the sex, height and bodyweight at that moment, and count with at most 125:

- The **start value** is the result the test has when the challenge starts, inside the test's own window.
  Without one it is the level at the end of the first day, in the challenge's timezone, that has a result.
  That day never counts as a gain, whenever it comes, and neither does a weighing on it.
- After that a `best` test and a strength record keep the best so far, never below the start value; a `latest`
  test follows the latest result. A result does **not** expire inside the challenge.
- A `latest` test with at least three readings in the seven days up to the last one is read as their mean, so
  that one good night of resting heart rate or one odd weighing decides nothing. The bodyweight a level is
  relative to is read in the same way. The points can therefore differ a little from the Fitness page.
- For a left/right test the weaker of the sides that have a start value counts. A side first tested later is
  left out.

**The score** is the mean over the areas of the mean gain over the area's tests, stored with two decimals. A
test without a start value counts as no gain, so a new test never costs anything and a skipped one never helps.
Tests without a `reference` are not part of it. `baseline` is the same mean of the start points and `current`
is `baseline` + `total`; the leaderboard shows "+4.2 points" and under it "+12% · 14 of 19 tests", without the
percent when the start is 0. Someone without any result has a null `baseline`, ranks last and shows "—".
`assessmentTotals` in `packages/api-spec` is the one implementation, used for the score and for the areas on
the page.

**What a member shares.** The points of each test, at the start and now, as `breakdown`:
`[{ "id", "baseline", "current" }]`, where `id` is the test's id in the scorecard. The result itself is never
sent, but it can be worked out from the points, and so can the height, bodyweight or sex a level depends on:
two tests on the same metric, one with a fixed level and one relative to bodyweight, give the bodyweight. The
join page names all of it. The names of the tests are the host's, so the page shows beside each name what the
test reads, both sides of a left/right test, and the level its points are counted against. A test limited to
certain data sources says so there and under "Your tests", as a member with another device gets no result on it. A
host keeps only ids its spec has and finite numbers, clamped to 0 to 200, whatever a member's server sends.

**Your own tests** (`GET /challenges/own-tests?challenge_url=`, MCP `get_challenge` with `challenge_url` and
`view: "own_tests"`) are your computed rows for a challenge you host or have joined, with values, units,
`start_points`, `current_points`, `missing` and `expired`. Only you are ever shown them. A challenge without a
scorecard answers `400`, one you are not in `404`.

**Cost.** Scoring reads the results from the longest test window before the start. The standing of a member on
the host's own server is kept in `challenge_members` (`cached_total`, `cached_breakdown`) with a stamp of what
went into it (`cache_stamp`) and reused until the data, the sex setting, the spec or the day changes. A new
result therefore shows at once. A change to which data sources are trusted shows the next day.

### The comparison table

Under the leaderboard of an assessment challenge, and of one on the overall strength score, the challenge page
sets the members side by side (`CompareTable.tsx`, `compareModel.ts`): you first, then in leaderboard order.
There is a row per test, under areas that open and close (closed at first on a phone), or per muscle group. A
cell is the points now and the gain ("92 +24"), "—" without a result, and "counts as 125" above the cap. The
highest points and the largest gain of a row are marked unless everybody has the same. **Differences** leaves
out the rows where nobody has a result, or where all are level and none moved. More than eight members show the
first eight and **Show all**. The table is there once somebody has a result; a member whose server predates
`breakdown` has a column of "—".

## URLs & storage

- A challenge lives at `<public-base>/u/<username>/<slug>` — the **same namespace**
  as shared dashboards. The public resolver `/public/:username/:slug` returns a
  `type` (`dashboard` | `challenge`); slugs are unique across both per user.
- The banner is served at `<public-base>/u/<username>/<slug>/banner.webp` for public
  **and** unlisted challenges (anyone with the link sees the page that shows it); 404
  when there is none. `banner_url` carries a `?v=<updated-at>` version, and a request
  whose `v` matches the stored banner's is cached `immutable` for a year (a missing or
  stale `v`: 5 minutes).
- Challenges + members live in the **host's** per-user DB; a joiner's
  _participations_ live in the **joiner's** DB, each backed by an unguessable
  `data_token`. No central-DB tables.

## Federation protocol

Aurboda serves two shapes side by side. The current one is the HTTP half of the
[QuantPub Challenges](../fep/quantpub-challenges.md) draft, advertised by
`"challenges": true` in `/.well-known/quantpub`; its documents are lowerCamelCase, as
QuantPub's are. The legacy one is Aurboda's own vendor protocol, served for instances
that predate the QuantPub shape. A joining instance prefers the QuantPub shape and falls
back to the legacy one, and a host reads a member's data in either shape.

QuantPub Challenges endpoints (under each instance's API base; discovery at the web base):

| Endpoint                                            | Auth               | Purpose                                                                                     |
| --------------------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------- |
| `GET /.well-known/quantpub`                         | none               | Discovery: `{ product, version, quantpub, apiBase, challenges: true }`                      |
| `GET /public/:username/challenges`                  | none               | `{ kind: "challengeList", items }`: public challenges, without `joinToken` and `members`    |
| `GET /public/:username/challenges/:slug`            | none (slug-gated)  | `kind: "challenge"` document, incl. `joinToken` and the member list (`no-store`)            |
| `POST /public/:username/challenges/:slug/members`   | none (`joinToken`) | HTTP join: `{ joinToken, name, url, actor?, entryUrl, currentEntryUrl? }`                   |
| `DELETE /public/:username/challenges/:slug/members` | none (entry URL)   | Leave: `{ entryUrl }` removes the member that registered it                                 |
| `GET /public/:username/challenges/:slug/standings`  | none (slug-gated)  | `kind: "standings"`; cached a minute for a public challenge, `no-store` for an unlisted one |
| `GET /public/:username/challenge-entries/:token`    | none (token)       | A member instance serves its `kind: "challengeEntry"` for one challenge (`no-store`)        |

The challenge's metric is a QuantPub key: a built-in metric with a RECOMMENDED key
([FEP-302f §2.1](../fep/quantpub.md)) is published under it in its canonical unit
(`steps` → `1`, `distance` → `m`, `sleep_score` → `sleepScore`, `1`); any other metric
is `aurboda:<metric>`, an activity type `aurboda:activityDuration`, and a measure
`aurboda:<measure>` (`aurboda:totalReps`), each in the spec's own unit. `scoring` is the
spec's `aggregation` (`pct_change` as `percentChange`, whose `unit` is `%`; `change` as itself), `bucket` the
resolved chart size (`1w` as `7d`, `1M` as `30d`). An assessment challenge is
`aurboda:scorecard` with `scoring: "change"`, and the `breakdown` rides in the `aurboda` block of its entry
and of each standings member. The
document also carries `aurboda.spec`, the exact spec, so an Aurboda joiner scores the
challenge the same way; other implementations ignore it.

**Servers from before improvement challenges** refuse a whole list of challenges over one scoring they do not
know. `GET /public/:username/challenges` and the challenges in `GET /public/:username/dashboards` therefore leave
`percentChange` and `change` challenges out unless the reader names them:
`?scoring=sum,count,max,percentChange,change`, which discovery and the web app send. Discovery now reads a list
item by item and skips a challenge it cannot read. Such a server cannot join one either: it cannot read the
challenge, and tells its user so. A server that reads it but answers with data that does not echo the scoring is
refused with `409` _"Your instance does not support challenges scored by improvement; update Aurboda to join"_, or
for an assessment challenge _"Your instance does not support assessment challenges; update Aurboda to join"_.

Legacy endpoints (served for instances that predate the QuantPub shape):

| Endpoint                                | Auth              | Purpose                                                                                  |
| --------------------------------------- | ----------------- | ---------------------------------------------------------------------------------------- |
| `GET /.well-known/aurboda`              | none              | Discovery: `{ product, version, federation, api_base }`                                  |
| `GET /public/:username/:slug`           | none              | Resolve a slug → dashboard or challenge spec (incl. `join_token`, public member list)    |
| `POST /public/:username/:slug/members`  | none              | Register-back: a joining instance adds itself as a remote member                         |
| `GET /public/:username/:slug/standings` | none (slug-gated) | Host-aggregated standings (`?refresh=1` busts the cache)                                 |
| `GET /challenge-data/:username/:token`  | none (token)      | A member instance serves its own series for one challenge                                |
| `GET /public/:username/dashboards`      | none              | Public profile listing: public dashboards + public challenges (name, link, window, spec) |

**Join (canonical: "join by challenge URL on your own instance B", host = A):**

1. B reads `<A-base>/.well-known/quantpub`. With `"challenges": true` A is a QuantPub
   Challenges host and `apiBase` is its API; otherwise (no document, no flag) B reads
   `<A-base>/.well-known/aurboda` and takes the legacy path below. A transient failure
   (no answer, a 5xx, a 429) fails the join rather than falling back.
2. B fetches `<A-api>/public/<user>/challenges/<slug>` and takes the spec from its
   `aurboda.spec`, or, from another implementation, builds one from a bare RECOMMENDED
   metric key (`steps` summed, say). A key B cannot score (an unknown extension key)
   refuses the join: _"This instance cannot score …"_.
3. B records a local participation (spec snapshot + random `data_token`), making
   `GET <B-api>/public/<user>/challenge-entries/<token>` live.
4. B joins with `POST <A-api>/public/<user>/challenges/<slug>/members`: `url` (its
   profile, the identity), `name`, `actor` (its ActivityPub actor), `entryUrl` and the
   `joinToken`.
5. A validates the token, refuses a closed or full challenge, probes the entry, and
   stores the member with its `actor`. The entry echoes `metric` and `scoring`, and for
   a measure challenge an `aurboda` block (`measure`, `aggregation`, `filterField`,
   `filterValue`); A requires both to match its spec and otherwise refuses with `409`,
   so B rolls its participation back.

On the legacy path B fetches the spec from `<A-api>/public/<user>/<slug>`, serves
`GET <B-api>/challenge-data/<user>/<token>`, and registers back to
`<A-api>/public/<user>/<slug>/members` with `identity_base_url`, `display_name`,
`data_endpoint_url` and `join_token`; the data endpoint echoes `aggregation`, and
`measure`, `filter_field`, `filter_value` when the spec has them, and A refuses a
mismatch with `409` _"Your instance does not support this challenge's measure (…);
update Aurboda to join"_. A also refuses with `409` once the challenge has ended, and when
the identity is already a remote member whose registered endpoint is not the posted one's
own: the origin and the path up to the last segment must match, so a rejoin with a new
token works while another user's or server's endpoint, or an entry registered through
QuantPub, is not replaced.

**Leave:** leaving a challenge on a QuantPub host also sends
`DELETE <A-api>/public/<user>/challenges/<slug>/members` with the entry URL, best
effort: a host that is down or speaks only the legacy protocol is logged and the leave
goes ahead. Either way the participation is deleted, so its entry 404s. A
participation joined over the legacy protocol sends nothing. Leaving a challenge hosted
on the same instance removes you from the host's standings directly. Deleting your account
leaves every challenge you joined in the same way. The tombstone
keeps the left participation's data token, so a rejoin after a leave the host never
heard presents the old entry URL as `currentEntryUrl` and reclaims the registration
instead of being refused as a second one.

An instance must know a challenge's measure to join it. One that predates measures
drops the unknown `measure` field from the spec and would score plain duration under
the challenge's name; it does not echo the measure, so step 5 refuses it. One that
knows measures but not this one refuses at step 2, with the same message.

The same-server "Join" button and the challenge page's "enter your host" prompt both
funnel into this. When B === A, steps 1–5 collapse to a direct local membership.

**Standings:** the host pulls each remote member's entry or data endpoint (5-minute TTL
cache, persisted per member; a failed fetch falls back to last-known data flagged
`stale`) and computes local members in-process: one whose account is deleted is left out,
and one whose data cannot be read is flagged `stale` with no score. An entry's samples are read back as
buckets at `startTime + offset`, its values converted back to Aurboda's stored unit.

Each standing carries a **`last_updated`** — when that member's _contributing_ data
last changed. For a metric it is the newest `updated_at` among the contributing points
(the moment a point's value last changed; daily aggregates such as steps keep one row
per day at local midnight and are rewritten in place all day, so their `time` would
always read 00:00), falling back to the point's `time` for rows stored before
`updated_at` existed. A metric worked out from another series (time in a heart rate zone, HRV during sleep,
activity or awake) goes by the newest reading of that series, also one that falls outside the zone or
the context and so does not count toward the total. For an activity type it is `MAX(start_time)` of the matching
activities. The same source filter bounds it as bounds the total. A point stamped
exactly at `end_ts` is outside the window, so the daily aggregate for the day after the
last day (stored at that local midnight) never counts toward the total or `last_updated`.
A member with no data yet reports `null` (rendered as "—"), never the request time — so
members on 0 don't all share a bogus "just now". Remote members report their own
`last_updated`; the host persists it (distinct from `last_fetched_at`, which is when the
host fetched) and surfaces it in standings.

**Discovery — open challenges from people you follow:** `GET /challenges/discover`
(MCP `list_challenges` with `kind: "open"`) walks the user's accepted ActivityPub followees. A followee
whose actor id has the `<base>/users/<name>` shape is a _candidate_ Aurboda peer
(Mastodon mints the same shape); the well-known documents decide (`/.well-known/quantpub`
with `challenges: true`, else `/.well-known/aurboda`), remembered per
instance for an hour so a Mastodon followee costs one probe, not one per page load (and
one probe per instance even on a cold round: concurrent followees share the in-flight
one). Only a _definite_ answer is remembered — a 404 for the well-known document, a body
that isn't Aurboda's, a refused private address. Anything that says nothing about the
host (no answer at all, a 5xx, a 429 or 403, a DNS failure or a timeout) is transient:
it is not cached, the peer is retried next round, and it is counted instead in
`peers_unreachable`. Within the round it is remembered, though: once a probe or listing
of an instance has failed transiently, its other followees are skipped rather than each
asking it again.

A QuantPub peer's public challenges are read from its `GET …/public/<name>/challenges`
listing (an item this instance could not score is left out), a legacy Aurboda peer's
from its public-profile listing (a followee on the same instance in-process); ended ones, anything the user hosts, joined or left,
and any link that doesn't point into the host's own `/u/<name>/` space are dropped.
Leaving a challenge hard-deletes the participation row, so the "don't offer this again"
fact is kept as a tombstone in `challenge_left`, keyed by the canonical challenge URL
(query string and fragment dropped, trailing slashes trimmed, scheme and host
lowercased — the same spelling a joined participation is stored under, so the same
challenge pasted two ways is one challenge). Joining again clears the tombstone. The
result is ongoing first (soonest to end), then upcoming, plus `peers_unreachable` — how
many followed _instances_ didn't answer this round (three followees on one dead host
count once). Unlisted challenges are not discoverable, by design; a peer from before the
listing carried windows lists name + link only and is skipped rather than shown as
"ongoing".

## The challenge as an ActivityPub object

Every hosted challenge also resolves as an ActivityStreams object at
`<public-base>/users/<username>/challenges/<slug>` (QuantPub Challenges §2), served by
Fedify to a request that asks for ActivityPub (a wildcard or absent `Accept` counts);
a browser asking for HTML is redirected (`302`) to the page `/u/<username>/<slug>`.
The object is an `Event` dual-typed `quant:Challenge` carrying `name`, `startTime`,
`endTime`, `published`, `updated`, `attributedTo` (the host actor), `url` (the page), a
short `content` (name, what is measured, the dates, the page link), the FEP-8a8e
`timezone` and `joinMode` (`free`, or `none` once the challenge has ended), and
`quant:metric`, `quant:unit`, `quant:scoring`, `quant:bucket` and `quant:structuredUrl`
(the §3 document), all taken from the same functions as the HTTP document. The
FEP-8a8e terms are defined inline in `@context`, so nobody has to fetch the FEP's
context to read them.

Both public and unlisted challenges resolve, exactly like the HTTP document: anyone
holding the slug can read it. Only a public one is addressed `to` the public
collection, and the object carries no member names, counts or standings. The HTTP
document's `id` is this object's id. A public challenge's page links it with
`<link rel="alternate" type="application/activity+json">`; an unlisted one's does not.

The object is only served for now: joining and leaving are still HTTP (§4.2), and no
`Create{Event}` is delivered, nor are `Join` / `Leave` accepted in the inbox, nor
`attendees` or `replies` published.

## Join from your own app

Any app can join a challenge hosted on an Aurboda instance; it does not need to run
Aurboda or ActivityPub. It takes one public JSON URL and one `POST`, in the shape of the
[QuantPub Challenges](../fep/quantpub-challenges.md) draft (§4.2 and §5). The host pulls
your numbers from that URL; you never push.

The examples use a challenge at `https://aurboda.net/u/fiddur/november-steps`. Replace
the host, user and slug with the ones in the link you were given.

**1. Find the API and read the challenge.**

```sh
curl https://aurboda.net/.well-known/quantpub
# {"product":"aurboda","quantpub":"0.2","challenges":true,"apiBase":"https://aurboda.net/api",...}

curl https://aurboda.net/api/public/fiddur/challenges/november-steps
```

The second answer is the `kind: "challenge"` document: `startTime` and `endTime` (the
window, end exclusive), `timezone` (the host's; days are counted in it), `metric`
(`steps`), `scoring` (`sum`), `unit` (`1`), `bucket` and `joinToken`.

This recipe is written for metric challenges such as steps, whose `metric` is a bare
QuantPub key. A challenge with an `aurboda:` key (an activity type, a measure such as
`aurboda:totalReps`, a metric without a QuantPub key) is scored the way its `aurboda.spec`
says, and a measure challenge also needs your entry to carry
`"aurboda": { "measure", "aggregation", "filterField", "filterValue" }` copied from that
spec; without it the join is refused with a `409`. A `percentChange` challenge needs `baseline`
(your start value) and `current` in your entry, in the metric's own unit; `total` is the change in
percent, and each sample's `sum` the change of that day in percentage points. With `change` they are all in the
challenge's unit. Without a `baseline`
you are listed as having no result yet.

**2. Publish your entry at a public URL.** Any URL that answers `GET` with JSON works,
including a static file regenerated by a nightly job. The minimum is your total for the
window so far, echoing the challenge's `metric` and `scoring`:

```json
{
  "kind": "challengeEntry",
  "challenge": "https://aurboda.net/u/fiddur/november-steps",
  "metric": "steps",
  "scoring": "sum",
  "total": 123456
}
```

For a line on the race chart, add a `series` with one sample per day:

```json
{
  "kind": "challengeEntry",
  "challenge": "https://aurboda.net/u/fiddur/november-steps",
  "metric": "steps",
  "scoring": "sum",
  "total": 123456,
  "lastUpdated": "2026-11-03T21:40:00+01:00",
  "series": {
    "metric": "steps",
    "unit": "1",
    "bucket": "1d",
    "samples": [
      { "offset": 0, "sum": 8412, "count": 1 },
      { "offset": 86400, "sum": 11230, "count": 1 }
    ]
  }
}
```

- `offset` is seconds from the challenge's `startTime` to the start of the sample's day
  in the challenge's `timezone`: the local midnight, so a 23- or 25-hour day moves the
  next offset by 23 or 25 hours, not 24.
- `total` is what ranks you. Without it the host scores your samples by `scoring`: their
  `sum`s added for `sum` and `count`, the best `max` for `max`.
- `lastUpdated` is when your data last changed; the leaderboard shows it. Leave it out or
  `null` rather than sending the current time.
- Daily samples match the chart of a challenge between two weeks and four months long,
  such as a month; the document's `bucket` says which width the host draws. Other widths
  still score correctly; only your line looks different.

**3. Join.**

```sh
curl -X POST https://aurboda.net/api/public/fiddur/challenges/november-steps/members \
  -H 'Content-Type: application/json' \
  -d '{
    "joinToken": "<joinToken from step 1>",
    "name": "you",
    "url": "https://you.example/",
    "actor": null,
    "entryUrl": "https://you.example/steps/9f2c41d7.json"
  }'
```

The host fetches `entryUrl` right away and accepts you only if it answers with an entry
for the same `metric` and `scoring`. `{"status": "member"}` means you are on the
leaderboard, shown as `name · <host of url>`. `url` is your identity: to change your
`name` or `entryUrl` later, post again with the same `url` and your current entry URL as
`currentEntryUrl`. `actor` is your ActivityPub actor, if you have one.

| Status | Meaning                                                                                                                                         |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| 200    | `{ "status": "member" }`                                                                                                                        |
| 400    | A malformed body, or your URL did not answer with a `challengeEntry`                                                                            |
| 403    | Wrong `joinToken`                                                                                                                               |
| 404    | No such challenge                                                                                                                               |
| 409    | The challenge has ended or is full (200 members), your entry scores another metric, or `url` is a local member or registered with another entry |

**Rules for the entry URL.**

- It must be `http` or `https` on a public address: localhost and private networks are
  refused (checked again at the moment of connecting), redirects are not followed, the
  answer must come within 8 seconds and be under 1 MB.
- Make it unguessable. Only the host learns it, it never appears in any public
  response, and it is both what guards your numbers and what proves you are you when
  you change or leave, so put a random token in the path.
- The host reads it at most every 5 minutes, when someone opens the standings, and once
  more when the winner is announced, 6 hours after the window closes. Have your last day
  published by then.

**Leaving.**

```sh
curl -X DELETE https://aurboda.net/api/public/fiddur/challenges/november-steps/members \
  -H 'Content-Type: application/json' \
  -d '{ "entryUrl": "https://you.example/steps/9f2c41d7.json" }'
```

`{"status": "left"}` removes you from the standings; `404` means no member registered
that entry URL. Make the URL answer `404` too.

**Standings.** `GET https://aurboda.net/api/public/fiddur/challenges/november-steps/standings`
answers `kind: "standings"`: every member's `rank` (equal totals share one), `total`,
`lastUpdated`, `stale` and `samples`.

**Trust.** Numbers are self-reported, as for every member (see _Security & trust_). This
is meant for friendly competitions.

**Not supported yet.** The ActivityPub half of the draft (the challenge as an `Event`,
`Join` / `Leave` in the inbox), `joinMode: restricted`, pushed entries and teams. An
Aurboda instance joins another app's challenge only when its `metric` is a bare QuantPub
key Aurboda has as a metric (`steps`, `distance`, `sleepScore`). The winner announcement
tags winners as ActivityPub mentions by mapping `<base>/u/<name>` to
`<base>/users/<name>`, so a winner whose app has no actor there is named in the post but
not notified.

The older Aurboda-only shape (`/.well-known/aurboda`, `POST /public/<user>/<slug>/members`
with a `{ total, buckets }` data URL) still works; see the legacy table above.

**Notifications.** The host gets a `challenge_joined` notification for every new member,
whichever way they joined: from this server, by an Aurboda server registering them, or by a
QuantPub join, once per person: a re-registration raises nothing, and neither does a leave and
rejoin. When the challenge ends, the host's server tells only its own users (`challenge_finished`);
a member on another server hears of the end from that server, if it is Aurboda. See [Notifications → Challenges](notifications.md#challenges).

## Comment thread

A challenge hosted here has one comment thread, kept in the host's database
(`challenge_thread_entries`, deleted with the challenge). Its entries are comments and
replies, the personal note of a share of the challenge (a share without a note is not an
entry) and the host's result post. Every entry has an **audience**:

- **`public`** — read by anyone who can see the challenge, signed in or not. Only a
  public challenge has public entries.
- **`participants`** — read and written only by the host and the challenge's active
  members. Every entry of an unlisted challenge is `participants`.

The rules:

1. Who may comment: the host and members with either audience on a public challenge,
   anyone else signed in with `public` only; on an unlisted challenge the host and
   members with `participants` only. Anything else is refused (`403`).
2. Replies nest one level: a reply to a reply hangs under the same top-level entry. A
   reply may not be wider than the entry it answers (`400`): a reply to a
   `participants` entry is `participants`.
3. A comment is a feed post of its author (kind `reply`, visibility `unlisted` for a
   public comment and `participants` for a participants one, see
   [Feed posts](./feed.md#feed-posts)), so it is edited and deleted through
   `PATCH`/`DELETE /feed/{postId}` (and `update_feed_post` / `delete_feed_post`) and the
   thread follows. Its audience cannot change after posting (`400`), and an edit always
   reaches the thread, also after its author left the challenge. A public comment is
   delivered like any reply; a participants one goes only to the host and the members on
   other servers (see _Members on other servers_), never to followers. Deleting a
   top-level entry takes its replies out of the thread with it, other people's included;
   their own feed posts stay.
4. The host or an admin can **hide** an entry: it is then shown only to the host and
   admins, and a hidden entry hides the replies under it. Hiding is undone by unhiding.
5. A thread holds at most 2,000 entries, hidden ones included (`409` after that).
6. A new top-level comment raises `challenge_comment` (see
   [Notifications](./notifications.md)) for the host and every local member except its
   author. A new reply raises `challenge_reply` only for those of them who **follow** the
   top-level post it hangs under (see _Following a post_).
7. A challenge hosted on another server is read and commented on from here by its
   members (see _Members on other servers_). Anyone else gets `403`.

**Comments from other servers.** A `Note` delivered to any local user's inbox enters the
thread of a challenge hosted here when it replies to the challenge object, to a local post
of its thread (a comment, a share or the result), or to an entry of a thread that user
hosts. Its author is the signature-verified sender, and the Note must be on the sender's
server and attributed to them. A Note addressed to `Public` is a `public` entry; any other
is a `participants` entry, and only when its `context` names the challenge and its author
is a participant. The rules above apply as for a local comment (an unlisted challenge
takes nothing from a non-member), and someone who is not a participant adds at most 30
entries a day to one thread. An `Update` of the Note rewrites the entry and a `Delete` from
its author removes it. The same Note may also become a timeline card for the recipient; it
then raises no second notification beside the thread's (`challenge_comment`, or
`challenge_reply` for a follower of the post). A participant who does not follow the post
gets no reply notification for a reply under it, but a Note that mentions them (and does
not answer a post of their own, which is a reply) still raises one `feed_mention`. A reply to a commenter on
another server only reaches the thread when it is delivered to the host's inbox (Mastodon
does so when the reply keeps the host's mention).

Every comment and share of a challenge hosted here that Aurboda federates names the challenge
object as its `context`.

**Members on other servers.** A member reads and writes a remote challenge's thread from
their own server, through the same routes and tools, with the challenge's page URL on the
host.

- **What the member's server keeps.** It keeps a copy of the host's thread
  (`challenge_thread_copies`, deleted with the participation). It remembers, on the
  participation:
  - the thread URL, the challenge object id and the host actor, all from the challenge
    document at join, or fetched on first use for an older participation;
  - the audiences the member may post with;
  - the thread's attendees.
- **The pull.** The member's server pulls the thread document, signed as the member, right
  after joining. It pulls again when the copy is more than five minutes old.
  - The host stamps the member it matches by the signature as **verified**, and answers
    with every visible entry.
  - When the pull fails, the last copy is shown. With no copy yet, the answer is `502`.
- **The push.** A comment the member writes is a feed post like any other: it enters the
  copy, and is delivered to the host and the attendees. A participants comment is
  addressed to them alone. Editing or deleting it pushes the `Update` or `Delete`.
  - The host delivers every comment written, edited or deleted on its side to its verified
    members.
  - A Note from someone who is not the host or an attendee is not taken into the copy; it
    marks the copy for a fresh pull instead, at most once a minute.
  - A comment of the member's own that the host has not taken in yet stays in the copy
    through a pull for ten minutes; after that it goes (the host refused or removed it).
  - A top-level comment pushed into the copy raises `challenge_comment`, linking to the
    member's page for the challenge. A reply raises `challenge_reply` only when the member
    follows its top-level post, judged from the copy: the post the reply's chain leads to,
    or, when that post is not in the copy, the reply's direct parent (followed when the
    member wrote it or chose to follow it). A reply under a post the member does not follow
    that mentions them raises one `feed_mention` instead, as for a hosted thread.
- **What is not pushed.** A fediverse reply or a share (or the result) the host took in is
  not pushed itself: the host sends its verified members an `Add` of the entry, which marks
  the copy for a fresh pull, so it arrives with the next read. A fediverse reply's `Update`
  sends no second `Add`: only an entry new to the thread does. A share (or the result) that
  leaves the thread — its post deleted, or a share edited to `followers` or `participants` or
  to no note — sends the verified members a `Remove` of the entry, as hiding does.
- **Hiding.** Hiding and unhiding happen on the host's server only (`403` elsewhere). Hiding
  sends the verified members a `Remove` of the entry: it leaves the copy at once, and the
  copy is marked for a fresh pull (which drops the replies under it too). Unhiding sends an
  `Add`, and the entry is back with the next read. An `Add` or `Remove` is taken only from
  the host of the challenge it names.

The member's page for a joined challenge reads `GET /challenges/participations/:id`
(MCP `get_challenge` with `participation_id`). It answers the participation, `host_page_url` and, when the
host can be read, the challenge and standings as the host's page shows them. When the host
cannot be read, those two are left out.

**Following a post.** Like on Facebook, replies notify the people who follow the
top-level post they are under, not everyone in the challenge. You follow a top-level post
(a comment, a share's note or the result) when:

- you chose to, with the bell on the post, `PUT /challenges/thread/entries/:entryId/following`
  or `set_challenge_post_follow`: your choice wins, either way;
- otherwise, when you wrote it or a visible reply under it.

The choice is kept on your own server (`challenge_post_follows`, keyed by the post's Note
id, which is the same on the host's server and in a member's copy) and never federates. It
is the host's or a member's only (`403` for anyone else); only a top-level entry can be
followed (`400` for a reply). The author of a reply is never notified of it. A reply under
a post you do not follow raises no reply notification, not even through the timeline; only a
mention of you in it raises one `feed_mention`. "Replied under" counts every reply of yours
under the post that is not hidden, not only the ones a page shows, so the bell and the
notifications agree on a long chain.

A page lists 20 top-level entries newest first, each with up to 200 replies oldest first
(of those the viewer sees: hidden replies do not count),
with an opaque `next_cursor`, the `total` the viewer can see and `viewer`: the viewer's
`role` (`host`, `member` or `visitor`), the audiences they may comment with and
`can_comment`. An entry the viewer wrote carries `own_post_id` and `message` (the markdown
source). For the host and members each top-level entry carries `following`, whether they
follow it (their choice, else whether they wrote it or replied under it); visitors and
replies have none.

API: `GET /challenges/thread?challenge_url=<page url>[&cursor=]`,
`POST /challenges/thread/comments` (`{ challenge_url, audience, message, in_reply_to_id? }`,
`201` with the entry), `POST /challenges/thread/entries/:entryId/hidden` (body
`{ challenge_url }`), `DELETE /challenges/thread/entries/:entryId/hidden?challenge_url=` and
`PUT /challenges/thread/entries/:entryId/following` (body `{ challenge_url, following }`,
answering `{ following }`; also for a thread hosted on another server that you joined).
The logged-out view is `GET /public/<user>/challenges/<slug>/thread[?cursor=]` (public
entries only). MCP: `get_challenge_thread`, `add_challenge_comment`,
`set_challenge_comment_hidden` (`hidden`), `set_challenge_post_follow`.

On the web, the challenge page (`/u/<user>/<slug>`, embedded as is by the Android app)
shows the thread in a **Comments** section (`#comments`, where notifications link) under
the leaderboard: a composer, then the top-level entries newest first with "Show more",
each with its replies indented under it. An entry shows its author, time, an "edited"
mark, a "🔒 People in the challenge" badge on `participants` entries (public ones carry
none) and a label on a share or the result; Reply, Edit and Delete (own entries) and Hide
/ Unhide (the host, who sees a hidden entry dimmed) act on it. For the host and members a
top-level entry also has a bell, "Follow replies" or "Following replies", which switches
following the post at once (and switches back if the server refuses). The composer offers both
audiences only when the viewer has both, defaulting to _People in the challenge_ and
remembering the account's last choice in the browser; with one, it says which. A reply to a
`participants` entry is `participants`. Signed out, a "Sign in to comment" link stands in
for the composer; a signed-in visitor of an unlisted challenge is told only people in the
challenge can comment. The author's own feed card of a comment reads "in <challenge>".

A member of a challenge hosted on another server follows it on their own server, at
`/challenges/joined/<participation id>`, where the _Joined_ rows of `/challenges` link
(a challenge hosted here keeps linking to its own page). The page shows the same banner,
race chart and leaderboard as the host's page, or, when the host could not be read, the
challenge's name and window with a note that the standings are on the host's page. Its
actions are "Open on <host>" (the host's page, in a new tab) and Leave; under them is the
same **Comments** section, read and written as the signed-in member.

## Updates in the thread

In a challenge scored by improvement (`pct_change` or `change`) a member can have what they get better at
posted in the comment thread, as a comment of their own: "Improved Dead hang from 68 to 92 points (+24) and
Push-ups from 70 to 78 points (+8). +3.4 points in total since the start." It is one `participants` comment,
whatever the visibility of the challenge, so it goes to the host and the members, who are notified as for
any comment, and to no followers. It is edited and deleted as any comment, and is not changed or taken back
by later data.

**On or off** is each member's own choice, the host's included: `announce_updates` on creating, updating or
joining a challenge and on `PATCH /challenges/participations/:id`. Left out it is off, and it has no effect
in a challenge scored by a total. In the web app it is a checkbox, "Post in the challenge's thread when I
improve", in the form and on the join page, checked for an unlisted challenge and unchecked for a public
one. The challenge's page has the same switch over the comment box (so not where the host's server takes no
comments), and the row of a hosted challenge on `/challenges` has it as "Post when I improve". Leaving or
deleting the challenge forgets the choice.

**What counts:** a test, a muscle group of the overall strength score, or the one measure of any other
challenge, that beats the best value announced or already there when the posts were switched on, by at least

| What improved                                                                           | Least gain        |
| --------------------------------------------------------------------------------------- | ----------------- |
| A test, a muscle group, or a metric such as VO2 max                                     | 1 point (or unit) |
| A test whose latest result is the mean of a week's readings, such as resting heart rate | 3 points          |
| The record of an exercise                                                               | any gain          |

The result must be from the last 48 hours. Older results that are imported or synced late raise the best
value and are not posted; so does the first result of a test, and a weighing that makes a result from before
it worth more points. A value that goes down and up again is not posted twice. When an announced value is
corrected downwards, the next gain is measured from the corrected one.

What is posted is a change of the points, as the standings show them, and those can rise without a new result.
A muscle group's score is the mean of up to three lifts from the last 90 days, for example, so it can rise on
the day the weakest of them is too old, and a weighing that is synced late or corrected gives the results
after it other points.

**When:** once an improvement has stood unchanged for 20 minutes, so two tests of one session are one post
and a typing mistake that is corrected is none. At most one post per challenge and day, in the member's
time zone; what comes after it that day is posted from 08:00 the next, also a set that is added to a session
from before the post. The last results are posted up to 12 hours after the end of the challenge. A post names
at most five rows, the largest gain first, "and 2 more". When the thread of a challenge on another server has
never been read and the server does not answer, it is tried again every hour, for a day. Later the post is
stored like any comment and delivered through the same queue.

**How:** `services/challenge-updates.ts` runs last in the refresh of the computed metrics, seconds after
an activity is saved and every five minutes, in the member's own server, for hosted and joined challenges alike.
The table `challenge_updates` in the member's database, by the challenge's address, has the choice
(`enabled_at`), the best values, and what waits since when, so a restart loses nothing. A post is claimed
there before it is sent, so two processes post it once. The waits, limits and least gains are constants in
`services/challenge-milestones.ts`.

## Completion & winner announcement

When a challenge's window closes, the **host's instance** announces the result: a
`challenge` post on the host's feed (see [feed.md](feed.md#feed-posts)) carrying the
frozen **final standings** — the podium (everyone ranked 1–3; competition ranking, so
equal totals share a rank and a tie for first means several winners) plus the member
count — with each **winner tagged** as an ActivityPub `Mention` (and addressed in
`cc`, delivered to their inbox), so the winner's own instance notifies them even when
they don't follow the host (a post mentioning you is one you're _involved_ in, see
[feed.md](feed.md#home-timeline-inbound)). A `public` challenge announces publicly; an
`unlisted` challenge is link-only by the host's choice, and even an `unlisted` post is
world-readable and would publish the slug (which hands out the join token + member
list), so its result goes to **followers only** — the tagged winners still get it in
their inbox. Only members who scored make the podium; a challenge nobody scored in
announces nothing.

- **Host setting:** `announce_winner` on the challenge (default **true**). In the web
  app: the "Announce the winner to my feed when it ends" checkbox when creating, and an
  "Announce winner" toggle on each hosted row while `announcement_pending` is true —
  the announcement has not been made or skipped (`result_published_at` unset) and the
  challenge has not ended, or ended within the 3-day announce window; older ones are
  never visited by the sweep, so the toggle disappears rather than promising nothing
  (#1078). Over the API the field is on `POST`/`PUT /challenges` and the
  `create_challenge` / `update_challenge` MCP tools.
- **Timing:** a scheduled sweep (pg-boss cron, every 10 minutes, over every user's
  hosted challenges) announces a challenge once it has been over for a **6-hour grace
  period**, so members' last-day data has had time to sync before the podium is
  frozen. Standings are re-fetched (remote members included) at that moment. A
  **stale** member — their instance couldn't be reached, so the host only has
  last-known (or zero) data — holds the announcement back to the next sweep rather
  than freezing a podium on cached totals; once the challenge has been over for
  **24 hours** (`STALE_ACCEPT_AFTER_MS`) last-known data is accepted so an instance
  that is gone for good can't block the result forever.
- **Once only, never retroactively:** `result_published_at` on the challenge is stamped
  when the announcement is made (or deliberately skipped), so a challenge never
  announces twice. Only challenges that ended within the last **3 days** are ever announced
  (`MAX_ANNOUNCE_AGE_MS`) — the column backfills `announce_winner = true` onto
  pre-existing challenges, and without that bound the first sweep after deploy would
  fan out every challenge that ever finished (federated deliveries can't be recalled).
  A sweep also publishes at most **20** posts (`MAX_ANNOUNCEMENTS_PER_SWEEP`); the rest
  wait for the next tick. Switching `announce_winner` off before the sweep runs
  suppresses the post; switching it back on later (still inside the window) re-arms it.
  `result_published_at` and the derived `announcement_pending` are exposed on the
  hosted `Challenge`.
- **Finish notices:** the same sweep raises `challenge_finished` for the host and every
  active local member, with their placing, whether or not `announce_winner` is on, with the
  same timing and stale-member deferral (`finish_notified_at` on the challenge keeps it to
  once). A member's own server does the same for a challenge hosted elsewhere, from the
  participation's end time, with the placing from the host's public standings when the host
  is an Aurboda server. See [Notifications → Challenges](notifications.md#challenges).
- **Result payload** (`ChallengeResult` on the post's `challenge.result`): a snapshot
  of names, identities, ranks and totals as of the announcement. A winner's identity
  (`<base>/u/<user>`) maps to their actor id (`<base>/users/<user>`) for the `Mention`,
  and to their `@user@host` handle for its name; the federated HTML links the winner
  Mastodon-style (`h-card` / `u-url mention`).

The public challenge page medals the podium as soon as the window has closed (🏆/🥈/🥉
in the rank column), and the Android widget shows a result banner (see below). Both are
**provisional until the announcement**: the host's post freezes the podium only after
the grace period (up to 24 h with a stale member), and a member's last-day data syncing
in the meantime can still reorder the page (#1076). The page says so rather than
calling the standings final.

## Security & trust

- The unguessable slug + capability tokens are the gates; data endpoints are
  **host-only secrets** (never in any public response).
- `join_token` proves a joiner actually fetched the spec; the host probes the data
  endpoint before accepting and can remove members. Leaving deletes the participation
  so the endpoint 404s.
- On the QuantPub path a member's `url` is its identity and its registered entry URL the
  proof: a `joinToken` holder can join, but changing or removing a member takes that
  member's current entry URL. On the legacy path, re-registering an existing remote member
  takes an endpoint of the same owner (the registered one with another token).
- **Trust model:** a member's instance is trusted to report honest numbers
  (Strava-style). A malicious self-hoster could serve fabricated values — accepted
  for now; instance-key signed requests are a future hardening.

## Deployment note

`GET /.well-known/quantpub` and `GET /.well-known/aurboda` must be reachable at the
**web base URL** an operator gives out (e.g. `https://aurboda.net/.well-known/quantpub`). Route `/.well-known/*`
to the backend in the reverse proxy (standard for federation). Dev instances that hit
the backend directly need no extra config.

## Using it in the web app

- **Manage** at `/challenges` ("Challenges" under the sidebar **Sharing** section): create a challenge with
  **+ New challenge** at the top, which opens the form under the header (name,
  metric or activity type, sum/count — or for a type with list items a measure, an
  exercise and sum/max — or improvement where it can be scored, unit, date range with
  This-week/This-month quick-sets, public/unlisted), copy its link, delete it, and **Set / Replace / Remove
  banner** (PNG, JPEG, WebP or GIF up to 10 MB; a thumbnail shows on the row once one
  is set); see challenges you've
  joined; and **join by URL** (paste any challenge link — local or remote).
- **Starting points:** a row at the top of the form fills it in. **Fitness assessment** (your own scorecard,
  when you have one, or a template) makes an [assessment challenge](#assessment-challenges). **Strength score** (overall or one
  muscle group) and **An exercise** (the exercise and the record to improve: best e1RM or most reps in a
  set, the longest hold for a timed one) make an improvement challenge. All three run three months from today and
  have a name, so only **Create challenge** is left to press. **Custom** shows every field.
- **Challenge friends** in a chart's ⋮ menu opens the form filled in: on the strength score's chart (overall or
  the chosen muscle group), on the fitness score's chart and on each record of a strength exercise's page. The
  prefill comes in the URL (`/challenges?new=assessment`, `?new=strength`, `?new=strength&group=chest`,
  `?new=exercise&exercise=Bench%20Press&measure=e1rm`), which the page drops once read
  (`components/challengePrefill.ts` writes and reads it).
- **From people you follow:** open challenges hosted by followed users (any Aurboda
  instance) that you haven't joined, each with a one-click **Join** — see _Discovery_
  above. For an improvement or assessment challenge **Join** opens the join page below, which says what is
  shared first; so does a pasted link to one. The section is hidden while there is nothing to show; a note says when a
  followed instance couldn't be reached.
- **View** at `/u/<username>/<slug>`: a cumulative **race chart** (one line per
  member) + a **leaderboard** (rank, colour dot matching the member's chart line,
  `@member · host`, total, freshness), under the host's banner when one is set. An
  improvement challenge shows the change ("+14.5%") over the start value and the value now
  ("62 → 71"), and its chart has a line at 0 that a member can go below. An assessment
  challenge also has **Your tests** for a signed-in member until it ends: the tests without a
  result yet, each with the links the Fitness page has to log it, and what is missing to score
  the rest (sex, height, weight). Below is the [comparison table](#the-comparison-table). A
  member's colour follows the order of joining (the standings' `join_order`), so it
  stays put as places change; from a host that predates `join_order` it follows the
  leaderboard position. This is
  the same `/u/:username/:slug` page as shared dashboards — the server returns a
  `type` and the page renders the right view.
- **Join buttons:** logged-in users on the host instance get a one-click **Join** (for an
  improvement or assessment challenge a link to the join page), and a member sees **✓ Joined** instead;
  anyone can **Join from another instance** (enter your Aurboda host → you're sent
  to your own instance's `/challenges/join`, which does the federated join once you
  click **Join** there too: one click on the host's page, one on your own instance).
- **Join page** `/challenges/join?challenge=<url>`: shows the challenge — name, host,
  what it counts and its window, and for an improvement challenge that your start value is
  shared. For an assessment challenge it lists the areas and tests and says that your points on each are
  shared; someone without a scorecard can also press **Join and use this as my scorecard**, which joins and
  then saves the copy as their own (if that fails the join stands, and the page says so). Both have the
  checkbox for [updates in the thread](#updates-in-the-thread). It is read with
  `GET /challenges/preview` — and joins only
  on its **Join** button, never on load, since any site can link to it. It then stays on
  your instance (the challenge's page when hosted here, else `/challenges`): the app's
  WebView would hand another instance's page to the browser, where you are not logged in.
  Logged out, it links to login and comes back to the same page. Older links carry
  `&confirm=1`, which is ignored.
- **Share to feed** (#994): every row on `/challenges` — hosted **and** joined — has a
  **Share to feed** button that publishes an invitation to the federated feed: an
  optional personal note (markdown, previewed in the dialog) plus the challenge's
  canonical link, with the usual `public`/`unlisted`/`followers` audience. The server
  resolves the linked name/URL from the challenge (or the joined participation) itself,
  and never embeds a join token. Federates as a `Note`; Mastodon shows
  the link with the challenge page's OG preview card; an Aurboda peer fetches the post's
  structured payload (the challenge document plus a standings snapshot) and renders the
  race chart and leaderboard natively on its timeline. **Attach standings chart image**
  (on by default, `include_chart`) also attaches the race as a PNG rendered from the
  standings at fetch time, for Mastodon and other apps that cannot draw it (see
  [feed.md](feed.md#images)). Also available as the `share_challenge` MCP tool /
  `POST /feed/challenges`. See [feed.md](feed.md#feed-posts) for the post model.
- **On a dashboard:** the [Challenge card](dashboard.md#challenge) shows one challenge's race chart and
  leaderboard, the web counterpart of the Android widget below and keyed by the same challenge URL; it keeps
  showing an ended challenge rather than moving on.

## Android widget

The Android app has a home-screen **Challenge widget** (2×2 and up): pick a
hosted or joined challenge when placing it and it shows the race chart and
leaderboard (same member colours as the web page), refreshed after each sync;
tapping it opens the challenge in the app. Standings are read from the hosting
instance's public standings endpoint, so it works for challenges hosted elsewhere
too. Once the challenge has ended the widget shows the **final standings**: a
banner with a big 🏆 "You won!" when you won (🥈 / 🥉 "You came 2nd/3rd" with the
winner named when you made the podium; otherwise who won and where you finished),
and medals in the leaderboard's rank column. An improvement challenge shows each
member's change ("+14.2%", or "+4.2" in points for an assessment, or "—" without a result), and its chart goes below 0 when a
line does.

Reconfiguring a widget is awkward on some launchers, so a day after its challenge
ends the widget **moves on by itself**: to the running challenge of yours that ends
soonest, else the upcoming one that starts soonest (a challenge that vanished from
your lists — left, or deleted by its host — is replaced right away). With nothing
of your own open it **suggests** the first discovered challenge (see _Discovery_)
— "Join a challenge?" with its name, host and window; a tap opens your own
instance's join page, which shows the challenge with a Join button. Without a
suggestion the finished challenge's result stays up.

With more than one account on the phone, each picks its own challenge for a widget. Signed out, the widget shows no
standings.
See `docs/android-app.md` → _Home-screen widgets_.

The dashboard's [Challenge card](dashboard.md#challenge) is the web counterpart, keyed by the same challenge
URL the widget stores; it does not auto-advance, since editing a card is easy.

## API surface (authed, owner/joiner)

`/challenges` — `GET` (list hosted), `POST` (create), `GET/PUT/DELETE /:id`,
`GET /:id/standings`, `GET /:id/members`, `DELETE /:id/members/:memberId`,
`GET /challenges/participations/mine`, `GET /challenges/discover`,
`GET /challenges/preview?challenge_url=<url>`, `GET /challenges/own-tests?challenge_url=<url>`, `POST /challenges/join`,
`GET /challenges/participations/:id` (one joined challenge, with the host's challenge
and standings when they can be read), `PATCH /challenges/participations/:id` (`announce_updates`),
`DELETE /challenges/participations/:id`. The same
CRUD + join is available over MCP (`create/list/get/update/delete_challenge`,
`remove_challenge_member`, `join_challenge`, `leave_challenge`); `update_challenge` takes the `id` of a
hosted challenge, or a `participation_id` with `announce_updates`. `list_challenges` lists the
`hosted`, `joined` or `open` ones by `kind`, and `get_challenge` reads one: hosted by `id`, with
`view` for its `standings` or `members`, joined by `participation_id`, or any by `challenge_url`,
which is the preview, or your own tests with `view: "own_tests"`. The comment thread has its own routes and tools (see _Comment thread_). A preview reads the challenge the way a join would — in-process for
this instance, else from the host's QuantPub document or Aurboda public resolver — and
answers its name, host (`host_identity`, `host_handle`), window, timezone, spec and, when the host says it, visibility without
joining; it fails with the join's statuses (400 not a challenge link, 404 no such challenge
here, 502 host unreadable or not scorable here). A hosted challenge carries
`announce_winner` (create/update/read; see _Completion & winner announcement_), and both it and a
participation carry `announce_updates` (see _Updates in the thread_). An update
that changes the spec, dates or timezone of a challenge with a remote member is refused
(`409` over REST; see _Spec, dates and timezone frozen once a remote member joins_ under
_Model_).

Banner: `POST /challenges/:id/banner` (multipart, field `banner`; 400 for a missing,
unsupported or undecodable file, 404 for a challenge that isn't yours) and
`DELETE /challenges/:id/banner` both answer with the `Challenge`; the removal is also
the MCP tool `remove_challenge_banner`. `banner_url` (absolute, versioned; `null` when
none) is on `Challenge` (REST and the MCP `list/update_challenge` output) and on the
public `PublicChallenge`. There is no MCP tool for the upload itself: a binary upload
has no MCP counterpart, as with the profile avatar.

## Out of scope (v1) / future hardening

- Background polling, goals/consistency/teams.
- **Signed instance-to-instance requests** (instance keypairs) — would bind a
  registering member's identity to the instance that vouches for it, closing the
  register-back gaps below.
- Register-back is capped per challenge (`MAX_CHALLENGE_MEMBERS`) to bound growth,
  but a slug+`join_token` holder can still register an identity that is not a member yet
  as its own.
- Standings has no in-flight de-duplication, so concurrent requests on a cold/expired
  cache each fan out to every remote member (thundering herd, bounded by the TTL +
  8s per-fetch timeout). A shared in-flight promise per challenge would remove it.
