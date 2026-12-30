# Screentime Categories

Screentime Categories let you organize your screen time data into a meaningful hierarchy. Instead of seeing a flat list of apps and websites, you define categories like "Work > Programming" or "Media > Social Media" and assign apps to them using regex patterns. Categories are shared across all screen time sources (RescueTime, ActivityWatch Desktop, ActivityWatch Android).

## How Categories Work

Each category has:

- A **hierarchical name** (e.g., "Work > Programming > IDE"). The path determines the parent-child relationship.
- A **regex pattern** that matches against app names and window titles, and for [browser time by site](#browser-time-by-site) also the site and path. For example, `GitHub|Stack Overflow|vscode` matches any of those.
- A **productivity score** from -2 (Very Distracting) to +2 (Very Productive). Children inherit their parent's score unless overridden.
- A **color** for display on the Timeline and elsewhere. Also inherited from parent if not set.
- An optional **exclude from screentime** flag that hides matched records from the Timeline and summaries (useful for system processes like window managers).

When a screen time record comes in, it's tested against all category regex patterns. If multiple match, the **deepest** (most specific) category wins. A record matching both "Work" and "Work > Programming" is categorized as "Work > Programming".

A pattern is a JavaScript regular expression of at most 2000 characters; one that does not compile is refused when saved. Matching runs outside the server's main thread with a time limit. A rule that takes too long on some text, or a stored one that is invalid, is skipped for that sync or recategorization while the other rules still apply, and the audit log gets a warning naming the skipped categories, the same one at most every six hours. A rule that took too long is not tried again for ten minutes, and while it is skipped a record or site that already has a category keeps it unless another rule gives one at least as deep. A text longer than 16,384 characters is matched on its first 16,384.

Categories with no regex pattern serve as grouping containers -- they organize subcategories but don't match anything directly.

### Browser time by site

On a device that [captures browser tabs](../activitywatch.md#browser-tabs), one foreground browser event can hold several sites: an hour in Firefox may be 15 minutes on one site and 45 on another. Each tab's stretch of the event is categorized on its own. A rule is tested against the app name, the tab's title (or the window title when the tab has none), the site's hostname, its path, and hostname and path together (`github.com/aurboda`); the time no tab covers stays with the window title. The deepest matching category wins, so a site category nested under the browser's category (`Browsing > Code` for `github\.com` under `Browsing` for `Firefox`) beats it; on the same depth the first category wins.

These stretches are stored next to the records (`productivity_segments`, derived from each record's tabs and the rules). They are written when a device uploads the event and rebuilt by [recategorization](#background-recategorization), which is also what builds them for browser time stored before this existed; until then such an event counts as a whole. The category charts, Top Apps, the screen time spans and the lists of uncategorized and matched apps read them, so those lists show the site (`github.com`) under the browser for that time instead of the window title, and **Categorize** on it offers **Site**, which adds the whole site, escaped, as a term. An app's count says _sites_ when every entry listed under it is a site, _titles_ when none is, and _titles and sites_ when both are. Under **Matched apps** an app matched by a site shows _matched by site:_ `github\.com`; a browser app whose rule matched only a tab's title or path, which the list does not carry, shows _matched by a tab's title or path_.

## Managing Categories

The management page at `/screentime-categories` is in the menu under **Setup → Screen time**. It starts with the [uncategorized apps](#uncategorized-apps), then shows your category tree with indented hierarchy. Each category displays its name, regex pattern, color, and score. From here you can:

### Uncategorized apps

The screen time no category matches, for a period you pick (last 7, 30 or 90 days, last year or all time; 30 days at first), grouped by app with the most time first. A line above the list gives the uncategorized total and the number of apps; the first ten apps show, **Show all** reveals the rest, and with more than ten a search box filters on the app name and its window titles. An app with window titles has a toggle that lists its most used titles, each with its own time.

**Categorize** on an app or on one of its titles opens a dialog where you pick the category (any existing one, by its path, or **New category…** with a name, created at the top level) and what to match:

- **App name** matches all of the app's usage.
- **Title keyword** (offered, and preselected, for a title) matches windows whose title contains a keyword suggested from that title, such as `Inbox` from `Inbox - Proton Mail — Mozilla Firefox`.
- **Site** (in its place, and preselected, for a [site](#browser-time-by-site)) matches browser time on that whole site.
- **Custom term** matches whatever you type.

The term is escaped and appended to the category's rule as a new `|` alternative; the rest of the rule is left exactly as it was written. The dialog closes as soon as the rule is saved, and what the new term matches drops out of the list, and out of the total above it, at once; the records are then [recategorized in the background](#background-recategorization) and the list refreshes when that is done. The dialog remembers the category you used last.

### Create a category

Choose a parent (or top level), give it a name, set a regex pattern, and optionally pick a color and score. Creating a category with a regex automatically recategorizes all existing screen time records.

### Edit a category

Change the name, regex, color, score, case sensitivity, or the "exclude from screentime" flag. Saving triggers automatic recategorization.

### Delete a category

Removes the category and all its children. Triggers recategorization.

### Load defaults

Pre-built categories compatible with ActivityWatch:

- **Work** (green, Very Productive) -- with subcategories for Programming, Image, Video, Audio, 3D
- **Media** (red, Distracting) -- with Games, Video, Social Media, Music
- **Comms** (cyan, Neutral) -- with IM and Email

Defaults are appended to existing categories, not replacing them.

### Import from ActivityWatch

Enter the URL of an ActivityWatch server to import its category configuration. Categories are converted from ActivityWatch format and inserted. Optionally replace all existing categories; a replacing import drops the icons of the categories it deletes, since the imported ones get new ids. A rule that is not a valid JavaScript regular expression (ActivityWatch also accepts inline flags such as `(?i)`) is imported too, but matches nothing and is named in the audit log until you edit it.

The Aurboda server fetches that URL, not your browser, so by default only public addresses work. The default `http://localhost:5600` is the Aurboda server itself: it only works when Aurboda and ActivityWatch run on the same machine and the server admin has set `ACTIVITYWATCH_ALLOW_PRIVATE_ADDRESSES=true` ([docker.md](../docker.md)), which also allows addresses on the local network. Without that setting the request connects directly, never through an egress proxy set in `HTTP_PROXY` / `HTTPS_PROXY`.

## Category Detail Page

Clicking a category name opens its detail page showing:

- **Time trend**: An EMA chart showing hours spent in this category over time, with adjustable lookback period.
- **Sub-categories**: Cards for each child category with total time.
- **Recent entries**: The category's (and its subcategories') screen time records of the last seven days, newest first, each linking to the record.
- **Matched apps**: The apps resolved to this category itself, with their time and records. **Remove** takes the app's name out of the rule; an app matched by another term instead, such as a window title keyword, shows that term (_matched by title: Inbox_) and no button, since taking its name out would change nothing. The page loads only this category's apps and its subcategories' (`GET /api/productivity/apps?category_id=…`), which also give the totals.
- **Uncategorized apps**: the same [uncategorized apps](#uncategorized-apps) section as on the overview, with this category fixed: each app and title has an "Add here" button, and the dialog has no category choice. You can match by app name, a keyword from the window title, or a custom term.
- **Icon**: An emoji or image you can assign to the category (shown on the Timeline).

## Screen Time as Activities

Categorized screen time is stored as activity spans: consecutive records in the same category are merged into one activity whose type is the category's own activity type (shown on the category as its activity type name), with the category path kept on the activity (`data.category_path`). Excluded categories produce no spans. A category can reuse an existing activity type instead of minting its own; charts by category path then count only the screen time spans, not other activities of that type.

Older screen time spans were stored under a single `screentime` activity type. On the first login after the upgrade they are retyped, once, to the activity type of the category whose path they carry; a span that already has a per-category twin is soft-deleted instead, and spans whose category no longer exists, or sits under an excluded category, stay `screentime`. Deleting a category keeps its activity type; its spans are re-derived on the next rebuild under whatever category the records now resolve to.

Changing a rule recategorizes the raw records **and rebuilds the screen time activities** (spans) from them: spans are upserted from the records' new categories (a soft-deleted span the records produce again comes back), and spans no record produces any more are soft-deleted, including those of a deleted category. Spans are derived data: to get rid of one for good, delete the underlying records. Only the records whose category, or the category of one of their [sites](#browser-time-by-site), changed are written, and the recategorize call reports their number as `records_updated`. The rebuild runs when some record's category changed, when a category's exclusion or score was edited, and always for the explicit recategorize call (`POST /api/screentime-categories/recategorize` and the `recategorize_screentime` MCP tool, which report the counts as `spans_upserted`, `spans_removed` and `spans_deduplicated`), so it also repairs span state on demand. Rebuilds run one at a time per user. Retyped legacy spans still carry their old identity (source, start and category path); the first rebuild folds them into the per-category identity, soft-deleting any that already have a per-category twin.

### Background recategorization

A rule change (adding a term, editing, moving or deleting a category, loading the defaults, importing from ActivityWatch) returns at once; the recategorization it starts runs in the background on the server. Runs are one at a time per user: a change made while one runs waits for it, and all changes made meanwhile share a single follow-up run (loading the 13 default categories queues one run, not 13), so a newer rule is never overwritten by an older run. While a run is going, the overview and category pages show a small notice at the bottom, _Recategorizing screen time in the background…_, and refresh their lists when it is done. They learn this from `GET /api/screentime-categories/recategorization`, which answers `{ "running": true | false }` for a run going or waiting on any server process: each run holds a lock in the user's database for its whole length, which also keeps runs on different processes (say, during a deploy) one at a time, and which goes with the process if it stops. What a page hid at once stays hidden until its lists have refetched after the run. The explicit recategorize call (`POST /api/screentime-categories/recategorize`, MCP `recategorize_screentime`) still waits for its run and returns the counts.

## Where Categories Appear

### Charts

The Chart Explorer (`/chart`) reaches a category through its activity type: pick it under **Activity Type**, with **Sum (hours)** aggregation for time spent. Old links using `source_type=productivity_category&pattern=<path>` open on the matching activity type. The API and MCP `query_chart_data` / trends still accept `source_type=productivity_category` with a category path, which counts that category's screen time spans including sub-categories.

### Top apps

`GET /api/productivity/top-apps?start=<iso>&end=<iso>&limit=<1-50, default 10>` (MCP: `query_screen_time` with `view: "top_apps"`)
sums the screen time per app over the range: `total_hours`, `distinct_apps` and `items` (`name`,
`hours`), most used first. Records in a category marked as excluded from screen time, or in one of its
sub-categories, are left out; uncategorized records count. It is behind the dashboard's
[top list card](dashboard.md#top-list-card).

### Uncategorized apps API

`GET /api/productivity/uncategorized-apps?start=<iso>&end=<iso>&limit=<1-500, default 50>&titles=<0-50, default 5>`
(MCP: `query_screen_time` with `view: "uncategorized_apps"`) groups the screen time over the range that no category matches
(records with no resolved category) by app: `total_duration_sec` and `distinct_apps` for all of it, and
`items`, most time first, cut to `limit`. Each item has `activity`, `total_duration_sec`, `record_count`,
`last_seen`, `title_count` (its distinct window titles in the range) and `titles`, its `titles` most used
window titles (`title`, `total_duration_sec`, `record_count`, `last_seen`), most time first. For
[browser time by site](#browser-time-by-site) the title is the site, and the entry carries `is_site: true`
(absent for a window title). `GET /api/productivity/apps` marks its entries the same way. The
[uncategorized apps](#uncategorized-apps) section reads it.

### Timeline

Screen time blocks on the Timeline are colored by their category color. Excluded categories are filtered out entirely. In horizontal mode, screen time appears as stacked bar charts bucketed by top-level category.

### Correlations

The Correlations page includes a "Productivity Categories" table showing how each category correlates with your HRV and heart rate, including Pearson correlation coefficients.

### Trends

You can create trend charts for any screentime category, tracking hours spent over time with EMA smoothing.

### Detail view

When clicking a screen time record, the detail page shows the resolved category path with links to each level. For a record with [browser time by site](#browser-time-by-site), each tab under **Browser activity** shows the category of its stretch, or _Uncategorized_; the page reads them from `parts` on `GET /api/productivity/:id` (each with `offset_sec` from the record's start, `duration_sec`, the site as `context`, `title` and `resolved_category`), present when the record has stored parts. A record whose parts were not built yet shows no category per tab.

## What Data It Needs

Screen time data from at least one source:

| Source                    | What it provides                                                                                       |
| ------------------------- | ------------------------------------------------------------------------------------------------------ |
| **RescueTime**            | App and website usage with built-in productivity scores. Categories override RescueTime's own scoring. |
| **ActivityWatch Desktop** | Window-level app usage from desktop. Pushed via agent script.                                          |
| **ActivityWatch Android** | App usage from Android phone.                                                                          |

Categories apply equally to data from all sources.

## Known Limitations

- Category matching is **regex-based**, which is powerful but can be tricky for complex patterns. Most users just need pipe-separated app names (e.g., `Slack|Discord|Teams`).
- Recategorization runs in the background after rule changes, one run at a time per user, so on a large dataset the lists can take a few seconds to catch up (the page shows a notice meanwhile). Only records whose category changed are written, so a rule change that moves few records is quick; `records_updated` counts those records.
- The "exclude from screentime" flag filters records from the Timeline and daily summaries, but the data is still stored and accessible via the API.
- Multi-device overlap (e.g., desktop and phone active simultaneously) is handled by capping total time to the bucket duration, but within a single category the overlap isn't deduplicated.
