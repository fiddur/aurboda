# Search engines and robots

Aurboda tells robots what each page is, so a search engine indexes only the pages meant for it and
never learns that the signed-in app's pages exist.

## What robots see

| Pages                                                                        | Robots                                                                                                                                                                               |
| ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Information pages: `/`, `/blog`, `/help`, `/changelog`, `/privacy`, `/terms` | Indexable only when the site's information pages are ([below](#the-site-rule)). Each then has its own title, description and a canonical link to itself. Otherwise `noindex`.        |
| Public user pages under `/u/`                                                | Crawlable. Indexable only when the item is public and its owner turned on the switch for its kind ([below](#the-owners-switches)); otherwise `noindex`. An unknown user answers 404. |
| `/login`, `/signup`, `/tags/<tag>`                                           | Crawlable, because public pages link to them, and `noindex`.                                                                                                                         |
| The feed, timeline, settings and every other signed-in page                  | Not in `robots.txt`'s allow list, so a robot is never told they exist. The static app shell nginx serves for them carries `X-Robots-Tag: noindex, nofollow`.                         |
| The API, MCP, OAuth, oEmbed and federation endpoints                         | Every backend response carries `X-Robots-Tag: noindex`, except an indexable information page or user page.                                                                           |

`/blog` is indexable only when the official feed is on as well; without it the page has nothing of
its own to show.

A page that is not indexable gets `<meta name="robots" content="noindex">` and the
`X-Robots-Tag: noindex` header, and no canonical link: Google advises against combining the two. It
keeps its `og:url`, so link previews still work.

## The owner's switches

Each user chooses which kinds of their public pages search engines may index, under **Search engines
and AI** on the Settings page (`/settings#search`), or through `search_indexing` in the user settings
(`PATCH /api/user/settings`, the `update_user_settings` MCP tool). There is one switch per kind, all
off by default, and an update may name any of them and leaves the rest as they are:

| Page                                                     | Switch                                    |
| -------------------------------------------------------- | ----------------------------------------- |
| `/u/<user>`                                              | `profile`                                 |
| `/u/<user>/articles`                                     | `articles`                                |
| `/u/<user>/posts/<id>` of an article                     | `articles`                                |
| `/u/<user>/posts/<id>` of any other post                 | `posts`                                   |
| `/u/<user>/<slug>` of a dashboard, challenge or exercise | `dashboards`, `challenges` or `exercises` |

A page is indexable only when its item is public and its switch is on. An unlisted, followers-only or
private item never is, whatever the switches say. An indexable page loses the `noindex` meta and
header and gets a canonical link to itself; nothing else about it changes. The setting is read only
once a public item has resolved, and a failure to read it serves the page as `noindex`.

The pages are cached for five minutes (`max-age=300`), so turning a switch off reaches robots within
that time. Search engines then take days or weeks to drop the pages.

The Open Graph cards and the public chart and picture endpoints stay `noindex` even for an opened
page, since a card or chart on its own in image search has no context.

An opened page is also listed in the [sitemap](#the-sitemap) and allowed by name to AI crawlers in
[`robots.txt`](#robotstxt). Both read a list gathered at most every ten minutes, so a switch turned
off, or an item made unlisted or deleted, leaves them within about ten minutes, plus the hour a
crawler may keep its copy of `robots.txt`.

## The site rule

Every install serves the same welcome and help text, so only the project's own site should have it
in search engines. The information pages are indexable when the hostname of `WEB_HOST` is
`aurboda.net`, and nowhere else.

`INDEX_INFO_PAGES` overrides that, for a fork with its own text or a test server:
`true`, `1`, `yes`, `on` make the pages indexable, `false`, `0`, `no`, `off` keep them out
(case-insensitive). Any other value keeps them out and logs a warning. The backend reads it once at
startup and logs the outcome next to the `WEB_HOST=` line. There is no admin setting.

## `robots.txt`

The backend serves `/robots.txt` (nginx proxies it), cached for an hour. It is an allow list that
ends in `Disallow: /`, so it names no signed-in page. It has two groups.

The first is for crawlers that collect for AI models and answers: `GPTBot`, `OAI-SearchBot`,
`ClaudeBot`, `Claude-SearchBot`, `anthropic-ai`, `Google-Extended`, `Applebot-Extended`, `CCBot`,
`PerplexityBot`, `meta-externalagent`, `Bytespider`, `Amazonbot`, `cohere-ai`, `Diffbot`,
`DuckAssistBot` and `Google-CloudVertexBot`. They honour `robots.txt` but not `noindex`, so they get a
group of their own. It allows:

- `/sitemap.xml`;
- the information pages, only where they are indexable;
- each user page an owner opened ([above](#the-owners-switches)) as an exact path, such as
  `Allow: /u/alice/posts/<id>$`, where the `$` keeps the allow from reaching anything below it. The
  newest come first and at most 5,000 are listed; the backend logs when it leaves some out. Paths
  are percent-encoded as in the pages' canonical links;
- the static files those pages need, when it allows any page.

It never allows `/u/` as a whole, nor `/api/`. If the list of opened pages cannot be gathered, the
file is served without them.

The second, `User-agent: *`, is the same whatever the site rule says, because `noindex` decides
indexing there and a robot must be allowed to fetch a page to see its `noindex`. It allows:

- `/sitemap.xml`, the information pages, `/login` and `/signup`;
- `/u/`, `/tags/` and `/oembed`;
- `/api/`, because Google runs a page's JavaScript and needs the public API to render a public page.
  `/api/welcome-page` and `/api/info-pages/` stay disallowed, so the HTML pages are not fetched a
  second time under their backend address;
- `/.well-known/`, `/nodeinfo/` and `/users/`, for fediverse crawlers that honour `robots.txt`;
- the static files a page needs: `/assets/`, `/config.js`, `/screenshots/`, the favicons and icons,
  `/logo.svg` and `/og-default.png`.

After the `*` group comes a `Sitemap:` line naming `<WEB_HOST>/sitemap.xml`. The AI crawler group
is last in the file because it is the one that grows: a crawler that reads only the start of a long
file still gets the `*` group.

## The sitemap

The backend serves `/sitemap.xml` (nginx proxies it), cached for ten minutes. It lists, as absolute
URLs on `WEB_HOST`:

- the information pages, where they are indexable ([the site rule](#the-site-rule)), `/blog` only
  when the official feed is on;
- each page an owner opened with their switches: `/u/<user>` for `profile`, `/u/<user>/articles`
  and each public article for `articles`, each other public post for `posts`, and each public
  dashboard, challenge and exercise for its switch. An item's `<lastmod>` is when it last changed.

The information pages come first, then each user's profile and article list, then the items newest
first. One file holds at most 50,000 URLs; past that the oldest are left out and the backend logs
it. There is no sitemap index. With nothing to list it is an empty `<urlset>`. Like every backend
response that is not a page, it carries `X-Robots-Tag: noindex`: it is read, not indexed.

The list is gathered by a pass over the users: each user's switches are read, a user with every
switch off is skipped at once, and only the kinds whose switch is on are listed, public items only.
A user whose database is missing or cannot be read is left out and logged. The pass runs at most
once every ten minutes per backend process, shared by every request that arrives meanwhile, and
`robots.txt` reads the same list. A request that arrives after those ten minutes waits for a new
pass, so it is never answered with an older list. A pass that fails keeps the last good list; if no
pass has succeeded yet, the sitemap answers 503.

## Unknown users under `/u/`

The backend answers 404, with the app shell as the body so the web app shows its own not-found
state, for:

- an invalid or unknown username on any `/u/<user>...` page;
- `/u/<user>/posts/<id>` with a malformed id.

A slug or post id that resolves to nothing public under a known user keeps 200 with the generic
meta, whether the item is unlisted, followers-only, private or missing. Two things need that. A
private item must answer exactly like a missing one on every public path, so the status cannot tell
them apart. And its owner opens it at that address, in the Android app too, whose web view replaces
a 404 page with its own error screen. Such a page is always `noindex`.

A 404 for unknown paths outside `/u/` is not built: nginx would need the web app's route table, and
with the allow list a robot never asks for such a path.

## Behind your own reverse proxy

The bundled nginx sends `/robots.txt`, `/sitemap.xml`, `/`, `/blog`, `/u/` and the four information
pages to the backend. An install whose own reverse proxy serves the web app's files itself must do
the same: `/robots.txt` and `/sitemap.xml` to the backend's `/robots.txt` and `/sitemap.xml`, `/` to
`/welcome-page`, and `/help`, `/changelog`,
`/privacy` and `/terms` to `/info-pages/help` and so on (not to `/changelog`, which is the backend's
JSON API). Without it robots get no `robots.txt` or sitemap and those pages lose their own title
and meta.

## What crawlers read on a page

The pages are the web app's shell, filled in by JavaScript. Google runs it and sees the whole page;
most AI crawlers and some search engines do not, so they see only the title and description in the
page's head.
