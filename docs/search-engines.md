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

AI crawlers are still kept out of `/u/` by `robots.txt` (below), switches or not.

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
group of their own. Where the information pages are indexable it allows those pages and the static
files they need; otherwise it allows nothing. It never allows `/u/` or `/api/`.

The second, `User-agent: *`, is the same whatever the site rule says, because `noindex` decides
indexing there and a robot must be allowed to fetch a page to see its `noindex`. It allows:

- the information pages, `/login` and `/signup`;
- `/u/`, `/tags/` and `/oembed`;
- `/api/`, because Google runs a page's JavaScript and needs the public API to render a public page.
  `/api/welcome-page` and `/api/info-pages/` stay disallowed, so the HTML pages are not fetched a
  second time under their backend address;
- `/.well-known/`, `/nodeinfo/` and `/users/`, for fediverse crawlers that honour `robots.txt`;
- the static files a page needs: `/assets/`, `/config.js`, `/screenshots/`, the favicons and icons,
  `/logo.svg` and `/og-default.png`.

There is no `Sitemap:` line yet.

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

The bundled nginx sends `/robots.txt`, `/`, `/blog`, `/u/` and the four information pages to the
backend. An install whose own reverse proxy serves the web app's files itself must do the same:
`/robots.txt` to the backend's `/robots.txt`, `/` to `/welcome-page`, and `/help`, `/changelog`,
`/privacy` and `/terms` to `/info-pages/help` and so on (not to `/changelog`, which is the backend's
JSON API). Without it robots get no `robots.txt` and those pages lose their own title and meta.

## Not built yet

A sitemap of the opened pages, and letting AI crawlers into exactly those pages in `robots.txt`.
