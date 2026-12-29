## Repository structure

See README.md for general setup. Specific docs in docs/ directory.

- Backend API and MCP: apps/backend (typescript)
- Frontend Web: apps/web (typescript)
- Android App: apps/android (kotlin)
- Shared typing and OpenAPI spec: packages/api-spec (typescript and generated yaml/kotlin)
- Database: PostgreSQL
- Post-merge tryouts: tryouts (the rig, the recipes and the routine — see
  [tryouts/AGENTS.md](tryouts/AGENTS.md))

## API and MCP Parity

The REST API and the MCP tools should have the same capabilities. The shape of the interface is
fitted to each protocol:

- Whatever can be done over REST should work over MCP, and the other way around. The exceptions
  are protocol plumbing (`describe_tools`, whose REST equivalent is the OpenAPI document) and
  part of what needs a signed-in session: some of those operations have no tool, and the tools
  of the others answer only a session token (`docs/mcp-server.md`, "What needs a signed-in
  session")
- REST follows RESTful conventions: a resource per path, a method per operation (GET for queries,
  POST for mutations, etc.)
- An MCP tool covers a task, not an endpoint: an assistant reads the whole tool list, so every
  tool costs all of them. Before adding a tool, extend one that exists, with a parameter or one
  more value of a parameter (a new data source is a value, not a tool). `MCP_TWINS` maps each
  tool to the operations it covers, and `MCP_TOOL_COUNT` holds how many there are
- A tool only reads or only changes, and stays within one token scope: annotations, the read-only
  gate and API token scopes are decided per tool. See `docs/mcp-server.md`, "Shaping a tool"
- Shared business logic lives in `apps/backend/src/services/` and is used by both API and MCP
- Type definitions and schemas live in `packages/api-spec/`

When adding new features, make them available over both.

## Native (Android) and Web Parity

The Android app should offer the same functionality as the web app. To avoid
maintaining (and testing) two implementations of the same UI, the app is a
**hybrid**: it embeds web pages in a WebView for read/config-heavy screens and
implements screens natively only when device APIs require it (Health Connect
sync, BLE/live heart rate, background sync, notifications). See
`docs/android-app.md`.

Rules:

- **Prefer embedding the web page** (via `EmbeddedWebScreen`, `/<path>?embed=1`)
  over reimplementing it natively. Build a native screen only when it needs
  device APIs or must work offline / logged out (e.g. the login and server-URL
  screens).
- **Keep native and web counterparts in sync.** When you change a web page that
  has a native equivalent (e.g. settings), or vice versa, update both in the
  same change — same fields, same behavior, backed by the same `@aurboda/api-spec`
  schemas and `apps/backend/src/services/`. If you can't update both at once,
  file a GitHub issue tracking the gap rather than letting them silently diverge.
- A native screen that duplicates web functionality is a candidate to **replace
  with an embedded web view** unless it has a device-API reason to stay native.
- **The menu is one definition**, `packages/api-spec/src/menu.ts`, read by the web
  menu and (through `pnpm generate`) the Android More tab; change it there.
- **Every home-screen widget has a dashboard card**, but a card gets a widget only
  where a glance or one tap without opening the app pays: a widget cannot host a
  web page, so it is a second, native implementation. A widget and its card share
  one settings schema in `packages/api-spec`, so the widget's picker and the card
  editor offer the same choices. See `docs/android-app.md`, "Home-screen widgets".

## Shared Schemas and Types (`packages/api-spec`)

`@aurboda/api-spec` is the single source of truth for validation schemas and type definitions. All layers import from it — never duplicate schema definitions.

### Schema location

Zod schemas live in `packages/api-spec/src/schemas/`, organized by domain (tags, metrics, activities, locations, correlations, sync, settings, trends, etc.). All schemas are re-exported from the package root.

Use `.meta({ id: 'SchemaName', description: '...' })` on schemas — the `id` drives OpenAPI model names and the `description` is used by both OpenAPI docs and MCP tool discovery.

### Naming convention

All field names use **snake_case** everywhere: schemas, REST API, MCP tools, DB columns, JSONB keys, frontend types. The only exception is Kotlin, which uses camelCase properties internally with `@SerialName("snake_case")` for serialization.
The QuantPub wire payload schemas (`packages/api-spec/src/schemas/feed-structured.ts`'s activity payload and `wellKnownQuantpubSchema`), the QuantPub Challenges schemas (`packages/api-spec/src/schemas/challenges-quantpub.ts`) and the service that maps to them (`apps/backend/src/services/challenge-quantpub.ts`) are lowerCamelCase because the specs (`docs/fep/quantpub.md`, whose `0.2` Aurboda implements while the draft now describes `0.3`, and `docs/fep/quantpub-challenges.md`) define them so; Aurboda converts to and from them at the boundary.

### How each layer uses api-spec

**REST API routers** (`apps/backend/src/routes/`) — use `typedRouter()` with fully typed route definitions:

```typescript
import { type AddTagBody, addTagBodySchema, type TagResponse } from '@aurboda/api-spec'
import { typedRouter } from '../typed-router.ts'

const router = typedRouter()

// All 4 generic params: <PathParams, ResponseBody, RequestBody, QueryParams>
router.post<Record<string, never>, TagResponse, AddTagBody>(
  '/',
  authMiddleware,
  validateBody(addTagBodySchema),
  async (req, res) => {
    // req.body is typed as AddTagBody, res.json() expects TagResponse
  },
)

// Route with path params:
router.get<{ id: string }, TagResponse>('/:id', authMiddleware, async (req, res) => { ... })

// Route with query params (GET — no request body):
router.get<Record<string, never>, TagsResponse, unknown, TagsQuery>(
  '/',
  authMiddleware,
  validateQuery(tagsQuerySchema),
  async (req, res) => { ... },
)

return router as unknown as Router
```

**Routing conventions:**

- Always use `typedRouter()` (never plain `Router()`)
- Handlers are inline in the route definition (not separate `const handleX` functions)
- `PathParams`: `Record<string, never>` for no params, `{ id: string }` for `/:id`. Never `Record<string, string>`.
- `ResponseBody`: Must be an api-spec response type. Never `unknown`, `any`, or inline `{ success: boolean; data: unknown }`.
- `RequestBody`: api-spec body type for POST/PUT/PATCH. `unknown` for GET/DELETE (no body).
- `QueryParams`: api-spec query type when the route accepts query params.
- No `as Type` casts on `req.body` — set the `ReqBody` generic instead.
- No `// GET /path - description` comments above routes — the method and path are already visible in the code.
- DB types with `Date` must be serialized to ISO strings before responding (use a serializer function at the boundary).

**MCP tools** (`apps/backend/src/mcp/`) — use `.shape` to extract the flat field record that `server.tool()` expects:

```typescript
import { addTagBodySchema } from '@aurboda/api-spec'
server.tool('add_tag', 'Description', { ...addTagBodySchema.shape }, async (params) => { ... })
// To add extra fields: { id: z.string().uuid(), ...updateBodySchema.shape }
// To override a field: { ...bodySchema.shape, field: z.string().optional() }
```

Keep simple 1-field tools (delete by id) inline — import overhead exceeds duplication savings.

**Web frontend** (`apps/web/src/`) — import types only (no runtime schemas):

```typescript
import type { Tag, TagsQuery, TagsResponse } from '@aurboda/api-spec'
```

The frontend extends API types where Date objects are needed (API uses ISO strings):

```typescript
export interface Tag extends Omit<ApiTag, 'start_time' | 'end_time'> {
  start_time: Date
  end_time?: Date
}
```

**Android app** (`apps/android/`) — uses generated Kotlin models from OpenAPI:

```kotlin
// Generated at packages/api-spec/generated/kotlin/src/main/kotlin/net/aurboda/api/models/
@Serializable
data class Tag(
    @SerialName(value = "start_time") val startTime: OffsetDateTime,
    @SerialName(value = "tag") val tag: String,
)
```

**DB layer** (`apps/backend/src/db/`) — imports types for type safety, not schemas:

```typescript
import type { ActivityType, MetricType, DataSource } from '@aurboda/api-spec'
```

Row mappers in `db/row-mappers.ts` use type guards with api-spec constants (e.g. `activityTypes`).

**Services** (`apps/backend/src/services/`) — import types for function signatures. Services contain the shared business logic used by both REST API and MCP.

### Adding a new feature

1. Define the Zod schema in `packages/api-spec/src/schemas/` with `.meta({ id, description })`.
2. Export it from `schemas/index.ts`.
3. Build: `pnpm --filter @aurboda/api-spec build`
4. Import in the REST API router (for validation) and in the MCP tool (via `.shape`): a new one, or a
   parameter of an existing one (see [API and MCP Parity](#api-and-mcp-parity)).
5. Document the route in the OpenAPI spec: in its domain module under
   `packages/api-spec/src/openapi-paths/` (joined into `src/openapi-document.ts` by `mergePaths`;
   `errorResponse()` in `responses.ts` for error statuses). `src/route-coverage.test.ts` fails on a
   backend route the spec does not document; `undocumented-routes.json` lists the routes from
   before that check and only shrinks.
6. Regenerate: `cd packages/api-spec && pnpm generate` (updates OpenAPI YAML/JSON and Kotlin models).
7. Use the generated Kotlin models in the Android app.

## Git workflow

- Base branch is `develop`. `main` holds released state: a release is a `develop → main`
  PR from `scripts/release-pr.sh`, merged with a merge commit. Pushes to `main` build
  `fiddur/aurboda:latest` and the stable Android release; `develop` builds `:develop` and
  the `beta` Android pre-release. Each image carries the Android app of its own commit
  (see `docs/docker.md`, "Cutting a release").
- **Never push directly to `develop`.** Always a PR.
- **Never alter already-pushed commits.** No amend after push, no force push.
- **Never rebase. Always merge.**
- Merge the latest `origin/develop` into the branch before pushing a PR update.
- Branch naming: `feat/<issue>-<slug>`, `fix/<issue>-<slug>`, `docs/<slug>`.
- Commit and PR titles use conventional-commit style: `feat(feed): ...`.

## Working an issue: merge on approval

This project works **merge on approval**: once an issue is ironed out and assigned,
take it end to end, up to the merge. A claude.ai routine reviews every PR that carries
the `needs-review` label, so getting one reviewed, approved and ready needs nobody's
attention. The label is the whole protocol: the routine fires on the PR event, swaps
`needs-review` for `reviewing` while it owns the PR, posts its review as a `COMMENTED`
review on the head commit, and removes `reviewing` when done. A PR with neither label
has either not asked for a review or already got one.

**For a PR into `develop`, "merge on approval" is standing: no go-ahead is needed.**
`main` holds the released state and a release is its own `develop → main` PR, so a
merge into `develop` is not a release. Once the four gates in step 10 hold, merge
without asking — asking per PR is the confirmation step this rule removes. A PR into
`main` is the one that still needs the go-ahead: take it to `✅ Approved` with every
thread resolved and CI green, then stop and say it is ready. The rule is spelled out
here in full because a cloud session has no `~/.claude` to find it in: this file is
the whole rulebook wherever the session runs.

1. Sync: `git checkout develop && git fetch origin develop && git reset --hard
origin/develop`. Reset rather than pull, so local `develop` is exactly
   `origin/develop` whatever was left on it. Where `develop` cannot be checked out
   (another worktree holds it) or
   is not there at all (a fresh cloud clone), skip the local branch: `git fetch
origin develop` and branch from `origin/develop`.
2. Branch off `develop`.
3. Plan, then implement, tests first where reasonable — see
   [Plan first, then an Opus implementer](#plan-first-then-an-opus-implementer).
4. `pnpm fix && pnpm check` and the tests all green locally: backend
   (`pnpm --filter aurboda-backend test`, which includes the testcontainers
   integration suites and so needs a Docker daemon), web
   (`pnpm --filter aurboda-web test`), and Android (`pnpm test:android`) when the
   change touches `apps/android` or `packages/api-spec` and an Android SDK is
   available.
5. Open a **Draft** PR against `develop`, body containing `Closes #<issue>`.
6. Watch CI — all of it, not one named check. Red → fix and push. Green → mark the
   PR ready for review, **then put the `needs-review` label on it**. The label is what
   asks for the review; ready alone asks for nothing. On Fredrik's machine that is
   `gh pr ready <n> && gh pr edit <n> --add-label needs-review`; in the cloud it is
   `update_pull_request` with `draft: false`, then `issue_write` (method `update`)
   carrying the label — the GitHub MCP tools, see
   [Running in the cloud](#running-in-the-cloud).
7. Wait for the review. It arrives by itself, as a `COMMENTED` review, a few
   minutes after the label goes on. GitHub is the only signal, everywhere: there is
   no log file to watch. It has landed when the newest review's commit is the PR's
   current head sha — `gh pr view <n> --json reviews,headRefOid` on Fredrik's
   machine, `get_reviews` against `get` in the cloud (see
   [Running in the cloud](#running-in-the-cloud)). A review on an older commit is
   stale, whatever it says. Poll a minute or two apart, and bound the wait: forty
   minutes with the label still `needs-review` means the routine never fired, forty
   minutes in `reviewing` means it died mid-run. Say which rather than ending
   silently.

8. Read the review body **and every inline comment**. Fix genuine
   correctness/security findings; for trivial or subjective nits, resolve the
   thread with a brief rationale. Resolve every inline thread: the GraphQL
   `resolveReviewThread` mutation on Fredrik's machine, the `resolve_review_thread`
   tool in the cloud, with the thread id `pull_request_read` (`get_review_comments`)
   lists.
9. A push does not start a fresh review round by itself: **add `needs-review` again**
   after every push that should be re-read — the label is the request, and putting it
   on once more is how a re-review is asked for. Then repeat from step 7.
10. **Merge, without asking**, once all four gates hold:
    - the latest review body starts with `✅ Approved` — the service puts a space
      after the ✅, so match the mark and not the spelling — **and** it is on the
      current head commit (a `✅ Approved` left on an older commit is stale),
    - every inline review thread is resolved,
    - **every** check is green — not a named one. `CI Gate` is the rollup of the
      Node and Android jobs, but naming only it would let any other check through.
      Check the whole rollup: `gh pr view <n> --json statusCheckRollup` on Fredrik's
      machine, `pull_request_read` with `get_check_runs` in the cloud — every run
      `completed` and `success`.
    - `mergeStateStatus` is `CLEAN` (`mergeable_state` is `clean` on the
      `pull_request_read` `get` answer).
      Then `gh pr merge <n> --merge`, or `merge_pull_request` with
      `merge_method: merge` and the head sha as `expectedHeadSha`. Never `--admin`.
      Avoid `--auto` — a push clears it and the PR sits `BLOCKED`.
11. If `BEHIND`: `git fetch origin develop && git merge origin/develop
--no-edit`, re-run `pnpm check`, push, and re-confirm the gate from step 7.
12. After merge: `git checkout develop && git fetch origin develop && git reset
--hard origin/develop`, delete the merged branch, and pick up the next
    assigned issue.

The gate is not optional. "Merge on approval" removes the human confirmation
step, not the review — never merge an unapproved PR, and never merge with open
threads or red CI. It stands for every PR into `develop`: asking before one is the
same failure as merging without the review.

**What the platform enforces lives in repository settings, not here.** GitHub will
not let an author approve their own pull request, and every commit and review here
is authored by the same account, so a required-approval rule would deadlock rather
than protect: the `✅ Approved` gate is discipline, and this document is the only
thing enforcing it. The review routine's verdicts are `COMMENTED`, not `APPROVED`.
A green rollup means the tests passed and the branch is mergeable; it does not mean
anything reviewed the change. Check the ruleset rather than trust a description of
it:

```sh
gh api repos/:owner/:repo/rules/branches/develop --jq '.[] | "\(.type): \(.parameters // {} | tojson)"'
```

That is a check for Fredrik's machine: the GitHub MCP tools have no rules endpoint, so
in the cloud a merge the ruleset refuses is the signal that something changed.

## Plan first, then an Opus implementer

The session model plans; an Opus subagent writes the code. Planning is where the
strongest model earns its cost, and an implementer that starts from a finished plan
has nothing to spend context on but the change. Trivial edits — a line or two, a doc
tweak — skip the round trip.

1. **Plan in the main session.** Read the code, settle the design, and resolve every
   open question with Fredrik — or in the issue, which is where a cloud session finds
   the answers — before any implementation starts. The implementer cannot ask.
2. **Write the plan to a file outside the repo** (the session scratchpad, else a
   `mktemp -d`), `PLAN.md`, one file per independent part. A fresh agent has none of
   the conversation, so the file is its whole brief: the goal, the decisions already
   made and why, the files and functions to touch by name, the steps in order, the
   tests to write, the checks to run, and what is out of scope. For a feature that
   crosses layers, the plan names the api-spec schema, the service, the REST route,
   the MCP tool and the web (and native) surfaces — see
   [Adding a new feature](#adding-a-new-feature).
3. **Delegate.** Use the `implementer` agent where the session lists one. Where it
   does not — the cloud, which has no `~/.claude/agents` — start a general-purpose
   agent with the Agent tool's `model: "opus"` and put the implementer's rules in the
   prompt: read the plan in full first; follow its decisions and, where it is silent,
   this file; stay inside its scope; where the plan is wrong, do what is unaffected
   and say exactly what blocked the rest rather than redesigning it; run `pnpm fix &&
pnpm check` and the affected package's tests; do not stage, commit, push or open a
   PR; report the steps done and not done, every file changed, the exact commands run
   with failing output verbatim, and anything decided that the plan did not specify.
   Never a fork: it inherits the session model, which defeats the point. Beyond those
   rules the prompt is three things: the absolute plan path, the repo path, the
   branch.
4. **Parallelise only independent parts**, one implementer per plan file, only where
   they touch disjoint files, and two or three at a time at most.
5. **Review before committing.** Read the report and the whole diff (`git diff`, and
   `git status` for new files), and run the checks yourself where the report is
   unclear. Send fixes back to the same agent so it keeps its context, or make small
   ones directly. Then commit and carry on from step 4 of _Working an issue_.

## Running in the cloud

A session started from claude.ai/code runs in a fresh VM with a fresh clone.
`CLAUDE_CODE_REMOTE=true` says so. Nothing of Fredrik's machine exists there — no
`~/.claude`, no memory, no review log — so everything above applies as written and
this section is the difference.

- **Node 26, and check it before believing a check or test run.** The image ships
  Node 20–22 and puts `/opt/node22/bin` first, and the tool shell is a non-login
  `bash -c` whose `PATH` was fixed when the session launched, so nothing an
  environment setup script exports, and no `/etc/profile.d` file, ever reaches it.
  What does reach it is `CLAUDE_ENV_FILE`, which every tool shell sources:
  `.claude/hooks/session-start.sh` runs at session start and resume, installs Node 26
  into `/opt/node26` if it is not there (from `nodejs.org`, checksum verified) with
  the pinned pnpm, and writes the `PATH` line to that file. Run `node --version`
  first anyway. Anything but `v26` means the hook did not run — a clone from before
  it merged, or a failure in its output — so run it by hand,
  `CLAUDE_CODE_REMOTE=true .claude/hooks/session-start.sh`, and prefix every command
  with `export PATH="/opt/node26/bin:$PATH"` for the rest of the session.
- **No permission prompts for the toolchain.** `permissions.allow` in `.claude/settings.json`
  pre-approves `git`, `pnpm`, `node`, `npx`, `docker`, the shells and the usual file and text
  utilities, so a cloud thread never halts on them: Fredrik's standing rule (2026-11-04) is that
  git, bash and node work in the cloud runs without asking. The list applies in a project with
  one repository, which this is, and, being the checked-in project settings, to sessions on
  Fredrik's machine as well. When a command still prompts, add its `Bash(<cmd>:*)` rule
  there in the next PR rather than answering the prompt by hand each time.
- **Commits are authored as `Fredrik Liljegren <fredrik@liljegren.org>`.** The clone has no
  git identity, so set it once per session before the first commit, never to the account's
  gmail address:
  `git config user.name "Fredrik Liljegren" && git config user.email fredrik@liljegren.org`.
- **The hook is checked in, so there is nothing to paste** into the environment's
  settings, whose setup script stays empty. It reads the major from `.nvmrc` and the
  pnpm version from `packageManager`, so moving either moves the hook with it. It runs
  from the clone as it is at session start, which is `develop`: a change to it reaches
  sessions once merged, never from its own PR. Outside the cloud it exits at once.
- **The hook also runs `pnpm install --frozen-lockfile` and builds
  `@aurboda/api-spec`**, because the clone has no `node_modules` and the backend and
  web import the package's `dist`. Those and the Node download are the only things
  there that need the network: `registry.npmjs.org` and `nodejs.org`, both on the
  _Trusted_ network level's default list. Every dependency comes from the npm
  registry — the Garmin client is our fork published as `@fiddur/garmin-connect`,
  not a `github:` dependency, so nothing is fetched from `codeload.github.com`. If
  the install fails (a 403 from `registry.npmjs.org`, say), the hook says so and
  exits 1. That is the environment's policy, not something to route around — do
  not hand-build tarballs or install only the packages that happen to resolve: say
  so and stop, rather than splitting the work into what can be done without it.
- **Backend integration tests need a Docker daemon** (`testcontainers` starts
  `postgis/postgis`), and the VM has `dockerd` installed but not running. The hook
  starts it in the background when it can; `docker ps` tells. Without it every
  `*.integration.test.ts` fails at container start, whatever the code does. To run
  only the unit suites, pass `--exclude '**/*.integration.test.ts'` to `vitest run`,
  and say which suites were skipped.
- **No Android SDK.** `pnpm test:android` and `pnpm build:android` cannot run in the
  cloud; CI's Android job is the check for `apps/android`. `packages/api-spec`
  installs and builds on its own (`pnpm --filter @aurboda/api-spec install`, as CI's
  Android job does), so the spec can still be regenerated; the app itself only
  builds in CI. To see the app run, put the `emulator` label on the PR (or start the
  _Android emulator_ workflow for the branch): it runs the instrumented tests on an
  emulator against a backend built from the same commit and uploads a screenshot per
  step and the logcat as the `emulator-output` artifact — see `docs/android-app.md`,
  "Emulator runs".
- **There is no `gh` there, and no GraphQL. GitHub is the GitHub MCP tools**, the
  `mcp__github__*` set, whose schemas load through `ToolSearch` when only their names
  are listed. The whole workflow is six of them: `create_pull_request` (draft, against
  `develop`), `update_pull_request` (`draft: false` to mark it ready), `issue_write`
  (method `update`, the PR's number as `issue_number`, `labels` carrying
  `needs-review` — it sets the whole list, so name every label the PR should keep),
  `pull_request_read` (`get_check_runs`, `get_reviews`, `get_review_comments`, and
  `get` for `head.sha` and `mergeable_state`), `resolve_review_thread` and
  `merge_pull_request`. `subscribe_pr_activity` on the PR right after opening it, so
  reviews and check suites arrive as events rather than only by polling. Git itself
  goes through a proxy, and a push is accepted for the session's own branch only,
  which is all this workflow needs.
- **The board is read through its own MCP server**, `github-projects` in the repo's
  `.mcp.json`, which points at GitHub's hosted server's Projects toolset
  (`https://api.githubcopilot.com/mcp/x/projects/`) and authenticates with
  `GITHUB_PERSONAL_ACCESS_TOKEN` from the environment's variables. Its three tools are
  `projects_list` (`list_projects`, `list_project_items` with `field_names` for
  `Status` and `Priority`, `list_project_fields`, `list_project_views`), `projects_get`
  and `projects_write` (`update_project_item` with `updated_field` to move an item
  between columns, `add_project_item`). The kanban is user `fiddur`'s project 2; its
  items come back in the board's manual order. This is the only route to it: the
  session proxy replaces the `Authorization` header on `api.github.com` with its own
  repository-scoped token and refuses GraphQL and every non-repository REST path, so
  neither `/users/fiddur/projectsV2` nor a GraphQL query reaches GitHub with that token.
  The token must be a classic one with `read:project` (`project` to move items); a
  missing or scope-less token shows as "Resource not accessible by personal access
  token" from `projects_list`, not as a proxy error.
- **Waiting for CI and for the review is a bounded poll of GitHub** between events, a
  minute or two between reads and a deadline on the loop. CI: `pull_request_read` with
  `get_check_runs`, every run `completed` and `success`. The review: `get_reviews`, and
  it has landed when the newest review's `commit_id` is the head sha that `get`
  reports — its body's first line opens with ✅ when the gate's first part holds. A
  review on an older commit is stale, whatever it says. The PR's labels say where the
  routine is (`issue_read`): still `needs-review` after forty minutes and it never
  fired, `reviewing` that long and it died mid-run; say which.
- **Threads still have to be resolved.** `get_review_comments` lists them with their
  ids; `resolve_review_thread` closes one. If the proxy refuses either, answer every
  thread in a reply, and report that the threads need resolving by hand — that is a
  stop, not a reason to look for another way past the gate.
- **Post-merge tryouts run here too**, as a separate routine driven from
  [`tryouts/`](tryouts/AGENTS.md): it boots the image CI built for the merge commit and
  exercises what the PR promised. Its environment is the **one exception** to the
  empty-setup-script rule above, and the exception is for a browser, not the toolchain —
  `tryouts/setup-environment.sh` caches puppeteer's Chrome into the environment image.
  [`tryouts/routine.md`](tryouts/routine.md) holds its settings and instructions.

## Code style

- Prefer code that is testable without heavy mocking.
- Prefer functional style, no classes.
- No unnecessary code comments. The reader is a person or an agent who reads the code,
  the types and the tests faster than prose about them, so a comment that restates what
  the code does, narrates PR history, or labels a section is noise. Reserve comments for
  the genuinely non-obvious: a subtle invariant, a non-local consequence, or why an
  obvious alternative was rejected. Existing comments that fail this test are cleaned up
  in later refactoring, not in unrelated PRs.
- Store data in normalized form: reference entities by ID, not by duplicating names or other mutable fields. Resolve names at query time (e.g. in the API response layer) so data stays consistent when referenced entities are renamed.

## Testing

- Make unit test first (when reasonable), prompting a more testable code with clear dependency injection.
- Backend should be well covered with tests.
- All database functions in `apps/backend/src/db.ts` must have integration tests in `db.integration.test.ts`.
- Integration tests use testcontainers to run against a real PostgreSQL instance.
- The backend's vitest config (`apps/backend/vitest.config.ts`) has three projects.
  `unit-shared` runs the unit files that use no module mocking in shared workers
  (`isolate: false`), which is most of the speed; `unit-isolated` runs the files that call
  `vi.mock`, `vi.doMock`, `vi.unmock`, `vi.resetModules`, `vi.stubGlobal`, `vi.stubEnv`,
  `vi.hoisted` or `vi.useFakeTimers`, since those registries and faked globals would leak
  into every file sharing a worker. The
  split is computed from the file contents (`apps/backend/vitest.projects.ts`), so a file
  moves by itself when it starts mocking. `integration` runs `*.integration.test.ts`.
- Only the `integration` project has the global setup (`apps/backend/src/test/global-setup.ts`):
  one PostGIS container per run, started exactly when integration files are selected, and each
  file gets its own database copied from a schema template (`apps/backend/src/test/db-test-helper.ts`).
  A run of unit files alone starts no container.

For typescript:

- `pnpm fix` to apply lint fixes (`oxlint --fix`) and then format (`oxfmt`); on a clean tree it changes nothing
- `pnpm check` to check formatting (`oxfmt --check`, also its own always-run CI job), typescript and lint
- Nothing is merged to `develop` without passing CI checks. If you see errors after merging from `origin/develop`, dependencies need to be reinstalled and packages rebuilt — do NOT assume they are pre-existing.

## Documentation

- Keep documentation in `docs/` up to date when changing related code.
- When adding or modifying a data source, update `docs/data-sources.md` and the relevant per-source doc (e.g., `docs/oura.md`).
- When changing APIs, sync behavior, admin/user setup, or data models, update the corresponding docs to reflect the new behavior.
- Documentation should stay well structured: the overview page (`docs/data-sources.md`) links to per-topic docs, each covering what data is synced, admin setup, user setup, and how sync works.

## Changelog

`CHANGELOG.md` is written per release, by whoever cuts it, in a PR to `develop` before
`scripts/release-pr.sh`; feature PRs leave it alone. One `## YYYY-MM-DD` section per release (`.2`
for a second the same day), one bullet per change, most important first:
`- **Headline.** At most one more sentence. [Read more](docs/…)`.

- User-facing only: what someone using the app would notice. Small fixes are folded into one line
  or left out; refactoring, tests and CI get none.
- A bold headline of at most 80 characters, at most one more plain sentence of at most 200, and at
  most one link, last, to a doc under `docs/` (or an `https://` URL).
- A contributor from outside may be thanked by handle in the sentence.

`changelog.test.ts` enforces the format. See [docs/features/changelog.md](docs/features/changelog.md).

## Deployment

- https://aurboda.net (backend at `/api`, web at `/`) runs the released image, `fiddur/aurboda:latest`,
  which only moves when a release PR merges `develop` into `main`. A merge into `develop` builds
  `fiddur/aurboda:develop` and does not reach aurboda.net: say it is on `develop`, not that it is
  live or deploying, until the release that carries it has merged.
- Deploys overlap: the new version starts against the same databases before the old one stops, so schema changes must be expand-only — never drop or rename a column in the release that stops writing it (see `docs/docker.md`).
