# Changelog and What's new

`CHANGELOG.md` at the repository root says what changed in each release, for the people who use
Aurboda: newest first, one section per release, very short. The server reads it at startup, serves
it to the **What's new** page and to MCP, and notifies every user once when a new section arrives.

## The file

Everything before the first `## ` heading is the file's own preamble, for whoever reads it on
GitHub; the server ignores it. Then one section per release:

```markdown
## 2026-12-03

- **ActivityWatch on Android syncs again.** The app now uses ActivityWatch's local API key. [Read more](docs/activitywatch.md)
- **A headline on its own is fine.**
```

- **Sections are named by date**, `## YYYY-MM-DD`, the day the release is cut. A second release the
  same day is `## YYYY-MM-DD.2` (then `.3` … `.9`). Version numbers are not used: `v1.0.<n>` is only
  known once the release PR merges. Ids compare as plain strings, newest first, strictly descending.
- **One bullet per change**: a bold headline first (its trailing full stop is not part of the title),
  at most one more sentence of plain text (no markdown in it), and at most one link, last. The link's
  label is ignored; its target is a path under `docs/` that exists (a `#fragment` is allowed) or an
  absolute `https://` URL.
- A bullet may wrap onto continuation lines indented by two spaces; they are joined with one space.
- **Limits**: a title of at most 80 characters, a sentence of at most 200. They are what keeps it
  short.
- A section has at least one bullet, and holds nothing but bullets and their continuations.

`apps/backend/src/services/changelog.test.ts` validates the real file with `validateChangelog`, so CI
fails on an entry that breaks any of these rules or links a doc that does not exist.

### What gets a line

What someone using the app would notice: a new feature, a changed screen, a fixed bug people ran
into. Most important first. Small fixes are folded into one line or left out; refactoring, tests and
CI get none. A contributor from outside may be thanked by handle in the sentence.

## How it is served

The backend parses the file once at startup (`apps/backend/src/services/changelog.ts`;
`/app/CHANGELOG.md` in the image). A missing file logs one warning and serves an empty changelog.

| REST             | MCP             | Notes                                                                                                                                         |
| ---------------- | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /changelog` | `get_changelog` | Public, no authentication. `limit` (1–100, default 30), `before` (a release id) for older ones; `next_before` is the id to pass next, or null |

Each release is `{ id, date, items: [{ title, text, link }] }`. A `docs/…` link comes back as an
absolute URL on GitHub (`https://github.com/fiddur/aurboda/blob/main/docs/…`), keeping its fragment.

The web page **What's new** (`/changelog`) lists the releases with their dates written out, and a
**Show older** button while there are more. It opens logged out too, and shares a tab strip with
**Help** (`/help`) and **Blog** (`/blog`, while the server has an official feed). The Android app shows
it through its embedded web view.

## The announcement

After the server starts listening it compares the newest section's id with the `changelog_announced`
server setting. When the setting is unset or older, every user gets one `release` notification
("What's new in Aurboda", the first three headlines, a link to `/changelog`), and the setting is then
set to that id. Only the newest section is announced, however many arrived since. On a fresh install
there are no users to notify; on an existing server the first start with this feature announces the
current section.

The notification is raised before the setting is stored, and carries `dedupe_key` `release:<id>`, so
when two instances start at once during a deploy, or a crash comes in between, nobody gets it twice.
`release` is in the **Aurboda** group of Settings → **Notifications**, in-app on and push off by
default (see [Notifications](notifications.md)).

## Writing the section for a release

Whoever cuts a release writes its section first, in a PR to `develop`; feature PRs leave
`CHANGELOG.md` alone, so there is no "Unreleased" heading. Then `scripts/release-pr.sh` puts the
lines `CHANGELOG.md` gained since the last release at the top of the release PR body, under
**What's new**, and `scripts/release-notes.sh` carries that section into the GitHub release notes
ahead of the list of merged PRs. A release with nothing a user would notice gets no section. See
[Cutting a release](../docker.md#cutting-a-release).
