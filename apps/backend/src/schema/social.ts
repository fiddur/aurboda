/**
 * `shared_dashboards` holds a user's published dashboards. It lives in the
 * user's own database (the config is the user's data); the `slug` is globally
 * disambiguated by the `username` in the public URL, so per-DB uniqueness is
 * sufficient.
 */
export const socialTables: Record<string, string> = {
  shared_dashboards: `
    CREATE TABLE IF NOT EXISTS shared_dashboards (
      id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      slug        VARCHAR(32) NOT NULL UNIQUE,
      name        TEXT NOT NULL,
      config      JSONB NOT NULL,
      is_public   BOOLEAN NOT NULL DEFAULT false,
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `,
  shared_dashboards_indexes: `
    CREATE INDEX IF NOT EXISTS idx_shared_dashboards_public
      ON shared_dashboards (is_public, created_at DESC)
  `,
  shared_dashboards_private_column: `
    ALTER TABLE shared_dashboards ADD COLUMN IF NOT EXISTS is_private BOOLEAN NOT NULL DEFAULT false;
  `,
  shared_dashboards_period_lock_columns: `
    ALTER TABLE shared_dashboards ADD COLUMN IF NOT EXISTS period_lock VARCHAR(12) NOT NULL DEFAULT 'latest';
    ALTER TABLE shared_dashboards ADD COLUMN IF NOT EXISTS period_fixed TEXT;
    ALTER TABLE shared_dashboards ADD COLUMN IF NOT EXISTS period_from TEXT;
  `,

  // One item value of one activity type (an exercise) published by this user.
  shared_exercises: `
    CREATE TABLE IF NOT EXISTS shared_exercises (
      id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      slug          VARCHAR(32) NOT NULL UNIQUE,
      activity_type VARCHAR(100) NOT NULL REFERENCES activity_type_definitions(name) ON UPDATE CASCADE ON DELETE CASCADE,
      field         TEXT NOT NULL,
      value         TEXT NOT NULL,
      name          TEXT NOT NULL,
      is_public     BOOLEAN NOT NULL DEFAULT false,
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CONSTRAINT shared_exercises_item_key UNIQUE (activity_type, field, value)
    )
  `,
  shared_exercises_indexes: `
    CREATE INDEX IF NOT EXISTS idx_shared_exercises_public
      ON shared_exercises (is_public, created_at DESC)
  `,

  // Challenges hosted by this user (federated competitions).
  challenges: `
    CREATE TABLE IF NOT EXISTS challenges (
      id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      slug             VARCHAR(32) NOT NULL UNIQUE,
      name             TEXT NOT NULL,
      is_public        BOOLEAN NOT NULL DEFAULT false,
      source_type      VARCHAR(20) NOT NULL,
      pattern          TEXT NOT NULL,
      activity_type_id UUID,
      aggregation      VARCHAR(10) NOT NULL,
      unit             TEXT NOT NULL,
      bucket_size      VARCHAR(4) NOT NULL DEFAULT 'auto',
      measure          VARCHAR(20),
      filter_field     VARCHAR(100),
      filter_value     TEXT,
      start_ts         TIMESTAMPTZ NOT NULL,
      end_ts           TIMESTAMPTZ NOT NULL,
      timezone         TEXT NOT NULL,
      join_token       VARCHAR(64) NOT NULL,
      created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `,
  challenges_indexes: `
    CREATE INDEX IF NOT EXISTS idx_challenges_public ON challenges (is_public, created_at DESC)
  `,
  // Winner announcement: whether the host wants the final standings posted to
  // their feed when the window closes, and when that (or a deliberate skip) was
  // done — the sweep's idempotency marker. Additive (idempotent).
  challenges_result_columns: `
    ALTER TABLE challenges ADD COLUMN IF NOT EXISTS announce_winner BOOLEAN NOT NULL DEFAULT true;
    ALTER TABLE challenges ADD COLUMN IF NOT EXISTS result_published_at TIMESTAMPTZ;
  `,

  // The comment thread of a challenge this user hosts: one snapshot per entry, keyed by the
  // Note id of the post behind it (the post itself lives in its author's database). Only the
  // same actor_uri may update or delete a row.
  challenge_thread_entries: `
    CREATE TABLE IF NOT EXISTS challenge_thread_entries (
      id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      challenge_id    UUID NOT NULL REFERENCES challenges(id) ON DELETE CASCADE,
      object_uri      TEXT NOT NULL UNIQUE,
      in_reply_to_uri TEXT,
      root_entry_id   UUID REFERENCES challenge_thread_entries(id) ON DELETE CASCADE,
      kind            VARCHAR(12) NOT NULL,
      audience        VARCHAR(12) NOT NULL,
      actor_uri       TEXT NOT NULL,
      handle          TEXT,
      display_name    TEXT,
      avatar_url      TEXT,
      content         TEXT NOT NULL,
      images          JSONB NOT NULL DEFAULT '[]',
      url             TEXT,
      published_at    TIMESTAMPTZ NOT NULL,
      edited_at       TIMESTAMPTZ,
      hidden_at       TIMESTAMPTZ,
      created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `,
  challenge_thread_entries_indexes: `
    CREATE INDEX IF NOT EXISTS idx_challenge_thread_entries_page
      ON challenge_thread_entries (challenge_id, published_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_challenge_thread_entries_root
      ON challenge_thread_entries (root_entry_id);
  `,

  // Members of challenges hosted by this user (local or remote).
  challenge_members: `
    CREATE TABLE IF NOT EXISTS challenge_members (
      id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      challenge_id      UUID NOT NULL REFERENCES challenges(id) ON DELETE CASCADE,
      identity_base_url TEXT NOT NULL,
      display_name      TEXT NOT NULL,
      kind              VARCHAR(10) NOT NULL,
      local_user        TEXT,
      data_endpoint_url TEXT,
      status            VARCHAR(12) NOT NULL DEFAULT 'active',
      joined_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_fetched_at   TIMESTAMPTZ,
      data_last_updated TIMESTAMPTZ,
      cached_total      DOUBLE PRECISION,
      cached_buckets    JSONB,
      last_error        TEXT,
      UNIQUE (challenge_id, identity_base_url)
    )
  `,
  challenge_members_indexes: `
    CREATE INDEX IF NOT EXISTS idx_challenge_members_challenge ON challenge_members (challenge_id)
  `,
  // The member's ActivityPub actor id, given on a QuantPub HTTP join. Additive (idempotent).
  challenge_members_actor_column: `
    ALTER TABLE challenge_members ADD COLUMN IF NOT EXISTS actor TEXT;
  `,
  // When the member's actor last proved itself with a signed thread request; only then is a
  // comment pushed to it. Additive (idempotent).
  challenge_members_actor_verified_column: `
    ALTER TABLE challenge_members ADD COLUMN IF NOT EXISTS actor_verified_at TIMESTAMPTZ;
  `,
  // The start and current value of an improvement (pct_change) challenge. Additive (idempotent).
  challenge_members_improvement_columns: `
    ALTER TABLE challenge_members ADD COLUMN IF NOT EXISTS cached_baseline DOUBLE PRECISION;
    ALTER TABLE challenge_members ADD COLUMN IF NOT EXISTS cached_current DOUBLE PRECISION;
  `,

  // The scorecard of an assessment challenge, with what each member has on its tests and what a local
  // member's cached standing was computed from. Additive (idempotent).
  challenge_scorecard_columns: `
    ALTER TABLE challenges ADD COLUMN IF NOT EXISTS scorecard JSONB;
    ALTER TABLE challenge_members ADD COLUMN IF NOT EXISTS cached_breakdown JSONB;
    ALTER TABLE challenge_members ADD COLUMN IF NOT EXISTS cache_stamp TEXT;
    ALTER TABLE challenge_participations ADD COLUMN IF NOT EXISTS scorecard JSONB;
  `,

  // The host-set banner image of a challenge, apart from `challenges` so listing
  // challenges never loads image bytes.
  challenge_banner: `
    CREATE TABLE IF NOT EXISTS challenge_banner (
      challenge_id  UUID PRIMARY KEY REFERENCES challenges(id) ON DELETE CASCADE,
      content_type  TEXT NOT NULL,
      data          BYTEA NOT NULL,
      updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `,

  // Pictures the user adds to what they write; markdown references them by URL.
  feed_image: `
    CREATE TABLE IF NOT EXISTS feed_image (
      id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      content_type  TEXT NOT NULL,
      data          BYTEA NOT NULL,
      width         INTEGER NOT NULL,
      height        INTEGER NOT NULL,
      byte_size     INTEGER NOT NULL,
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `,

  // Challenges this user has joined on other (or the same) instances.
  challenge_participations: `
    CREATE TABLE IF NOT EXISTS challenge_participations (
      id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      challenge_url    TEXT NOT NULL,
      host_identity    TEXT NOT NULL,
      name             TEXT NOT NULL,
      source_type      VARCHAR(20) NOT NULL,
      pattern          TEXT NOT NULL,
      activity_type_id UUID,
      aggregation      VARCHAR(10) NOT NULL,
      unit             TEXT NOT NULL,
      bucket_size      VARCHAR(4) NOT NULL DEFAULT 'auto',
      measure          VARCHAR(20),
      filter_field     VARCHAR(100),
      filter_value     TEXT,
      start_ts         TIMESTAMPTZ NOT NULL,
      end_ts           TIMESTAMPTZ NOT NULL,
      timezone         TEXT NOT NULL,
      data_token       VARCHAR(64) NOT NULL UNIQUE,
      status           VARCHAR(12) NOT NULL DEFAULT 'active',
      created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `,
  challenge_participations_indexes: `
    CREATE INDEX IF NOT EXISTS idx_challenge_participations_url ON challenge_participations (challenge_url)
  `,
  // Which protocol the host was joined over: 'quantpub', 'aurboda', or NULL for
  // rows from before this column. Leave tells only a QuantPub host. Additive (idempotent).
  challenge_participations_protocol_column: `
    ALTER TABLE challenge_participations ADD COLUMN IF NOT EXISTS protocol VARCHAR(10);
  `,
  // When a remote host was last asked for the challenge's current name, so a dead host is asked
  // at most every few hours. Additive (idempotent).
  challenge_participations_host_checked_column: `
    ALTER TABLE challenge_participations ADD COLUMN IF NOT EXISTS host_checked_at TIMESTAMPTZ;
  `,
  // Where the host's comment thread is and the state of the local copy of it, for a challenge
  // hosted on another server. Additive (idempotent).
  challenge_participations_thread_columns: `
    ALTER TABLE challenge_participations ADD COLUMN IF NOT EXISTS challenge_object_uri TEXT;
    ALTER TABLE challenge_participations ADD COLUMN IF NOT EXISTS host_actor_uri TEXT;
    ALTER TABLE challenge_participations ADD COLUMN IF NOT EXISTS thread_url TEXT;
    ALTER TABLE challenge_participations ADD COLUMN IF NOT EXISTS thread_synced_at TIMESTAMPTZ;
    ALTER TABLE challenge_participations ADD COLUMN IF NOT EXISTS thread_attendees JSONB;
    ALTER TABLE challenge_participations ADD COLUMN IF NOT EXISTS thread_audiences JSONB;
    CREATE INDEX IF NOT EXISTS idx_challenge_participations_object_uri
      ON challenge_participations (challenge_object_uri);
  `,

  challenge_finish_notice_columns: `
    ALTER TABLE challenges ADD COLUMN IF NOT EXISTS finish_notified_at TIMESTAMPTZ;
    ALTER TABLE challenge_participations ADD COLUMN IF NOT EXISTS finish_notified_at TIMESTAMPTZ;
  `,

  // The member's copy of the comment thread of a challenge hosted on another server. Apart from
  // challenge_thread_entries, which holds only threads hosted here.
  challenge_thread_copies: `
    CREATE TABLE IF NOT EXISTS challenge_thread_copies (
      id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      participation_id UUID NOT NULL REFERENCES challenge_participations(id) ON DELETE CASCADE,
      object_uri       TEXT NOT NULL,
      in_reply_to_uri  TEXT,
      kind             VARCHAR(10) NOT NULL,
      audience         VARCHAR(12) NOT NULL,
      actor_uri        TEXT NOT NULL,
      handle           TEXT,
      display_name     TEXT,
      avatar_url       TEXT,
      content          TEXT NOT NULL,
      images           JSONB NOT NULL DEFAULT '[]',
      url              TEXT,
      published_at     TIMESTAMPTZ NOT NULL,
      edited_at        TIMESTAMPTZ,
      created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (participation_id, object_uri)
    )
  `,

  // The user's own choice to follow (or stop following) the replies under a top-level post of a
  // challenge thread, keyed by the post's Note id: the same on the host's server and in a member's
  // copy. Without a row the user follows a post they wrote or replied under.
  challenge_post_follows: `
    CREATE TABLE IF NOT EXISTS challenge_post_follows (
      root_object_uri TEXT PRIMARY KEY,
      following       BOOLEAN NOT NULL,
      updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `,

  // Whether the user's improvements are posted in the thread of a challenge they host or joined, keyed by
  // its canonical URL, and how far that has come. `enabled_at` is null when it is off; `best` holds the
  // value per test already announced (or present when it was switched on), `pending` what waits to be
  // posted since `changed_at`. `spec_key` and `stamp` say what they were computed for and from.
  challenge_updates: `
    CREATE TABLE IF NOT EXISTS challenge_updates (
      challenge_url   TEXT PRIMARY KEY,
      enabled_at      TIMESTAMPTZ,
      spec_key        TEXT,
      best            JSONB NOT NULL DEFAULT '{}',
      pending         JSONB,
      changed_at      TIMESTAMPTZ,
      last_posted_at  TIMESTAMPTZ,
      stamp           TEXT,
      failed_at       TIMESTAMPTZ,
      failed_attempts INTEGER NOT NULL DEFAULT 0
    )
  `,

  // Challenges the user LEFT (#1093). Leaving hard-deletes the participation
  // row, so the "don't suggest this again" fact needs its own record to survive
  // the delete — discovery excludes these the way it excludes joined ones.
  // Keyed by the canonical challenge URL; joining again clears the row.
  challenge_left: `
    CREATE TABLE IF NOT EXISTS challenge_left (
      challenge_url  TEXT PRIMARY KEY,
      left_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `,
  // The left participation's data token, so a rejoin can present the old entry
  // URL to a host that never heard the leave and still holds the member. Additive (idempotent).
  challenge_left_token_column: `
    ALTER TABLE challenge_left ADD COLUMN IF NOT EXISTS last_data_token TEXT;
  `,

  // Federated feed posts: activities the user published to their public feed.
  // `included_metrics` is the shared scalar-summary set; `series_metrics` is the
  // explicit high-resolution opt-in that authorizes the public `/series`
  // endpoint. `activity_id` is a soft reference (no FK): activities are
  // soft-deleted, and the series endpoint re-checks `deleted_at` at query time,
  // so a removed activity simply stops resolving.
  // `image_token` is an unguessable per-post capability token. A `followers`-only
  // post's rendered chart/route image URLs carry it (`?token=…`), so a follower's
  // server can fetch them even though the endpoint is otherwise unauthenticated —
  // the fediverse fetches media without HTTP signatures, so a signed-request gate
  // wouldn't be exercised. `public`/`unlisted` images need no token.
  // `kind` discriminates an `activity` post (shares an activity — the default and
  // the only kind before articles) from an `article` post (long-form prose + inline
  // chart blocks). An article's content — title, default window, ordered blocks —
  // lives in the `article` JSONB and its `activity_id`/metric columns stay empty;
  // an activity post leaves `article` NULL. Modelled as a kind on the same table so
  // articles reuse the whole feed (visibility, federation, timeline, permalinks).
  feed_posts: `
    CREATE TABLE IF NOT EXISTS feed_posts (
      id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      kind              VARCHAR(12) NOT NULL DEFAULT 'activity',
      activity_id       UUID,
      included_metrics  TEXT[] NOT NULL DEFAULT '{}',
      series_metrics    TEXT[] NOT NULL DEFAULT '{}',
      visibility        VARCHAR(12) NOT NULL DEFAULT 'public',
      include_map       BOOLEAN NOT NULL DEFAULT false,
      include_chart     BOOLEAN NOT NULL DEFAULT false,
      include_exercises BOOLEAN NOT NULL DEFAULT false,
      include_exercise_trends BOOLEAN NOT NULL DEFAULT false,
      article           JSONB,
      -- Challenge link payload (name + canonical URL) for kind = 'challenge' (#994).
      challenge         JSONB,
      -- Exercise share pointer (type, item path, value, opt-ins) for kind = 'exercise' (#1398).
      exercise          JSONB,
      -- Shared period and config snapshot for kind = 'dashboard' (#1505).
      dashboard         JSONB,
      message           TEXT,
      image_token       TEXT NOT NULL DEFAULT gen_random_uuid()::text,
      created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `,
  feed_posts_article_columns: `
    ALTER TABLE feed_posts ADD COLUMN IF NOT EXISTS kind VARCHAR(12) NOT NULL DEFAULT 'activity';
    ALTER TABLE feed_posts ADD COLUMN IF NOT EXISTS article JSONB;
  `,
  // The author's personal message on a post (plain text; #995). Additive for
  // pre-existing tables (idempotent).
  feed_posts_message_column: `
    ALTER TABLE feed_posts ADD COLUMN IF NOT EXISTS message TEXT;
  `,
  // Challenge share posts (#994). Additive for pre-existing tables (idempotent).
  feed_posts_challenge_column: `
    ALTER TABLE feed_posts ADD COLUMN IF NOT EXISTS challenge JSONB;
  `,
  // Which auto-share rule created a post (#903): the "via rule" marker AND the
  // hard-dedupe record — an activity/merge-group with ANY referencing post
  // (manual or auto) is never auto-shared again. Additive (idempotent).
  feed_posts_autoshare_column: `
    ALTER TABLE feed_posts ADD COLUMN IF NOT EXISTS autoshare_rule_id UUID;
  `,
  // Whether a post shares the session's exercises (sets, e1RM, volume, records).
  feed_posts_exercises_column: `
    ALTER TABLE feed_posts ADD COLUMN IF NOT EXISTS include_exercises BOOLEAN NOT NULL DEFAULT false;
  `,
  // Reply posts (kind = 'reply'): what this post answers. The target object id
  // and its author's actor URI come from the timeline entry being replied to
  // (never client-supplied); the handle is the `@user@host` snapshot naming the
  // federated `Mention`, same snapshot rule as timeline_entry.handle. Additive
  // for pre-existing tables (idempotent).
  feed_posts_reply_columns: `
    ALTER TABLE feed_posts ADD COLUMN IF NOT EXISTS in_reply_to_uri TEXT;
    ALTER TABLE feed_posts ADD COLUMN IF NOT EXISTS in_reply_to_actor_uri TEXT;
    ALTER TABLE feed_posts ADD COLUMN IF NOT EXISTS in_reply_to_handle TEXT;
  `,
  // Exercise share posts (#1398). Additive for pre-existing tables (idempotent).
  feed_posts_exercise_column: `
    ALTER TABLE feed_posts ADD COLUMN IF NOT EXISTS exercise JSONB;
  `,
  // The object id of the challenge a comment or share belongs to (its thread's root).
  feed_posts_challenge_uri_column: `
    ALTER TABLE feed_posts ADD COLUMN IF NOT EXISTS challenge_uri TEXT;
  `,
  // Dashboard-period share posts (#1505): the shared period and the config snapshot.
  feed_posts_dashboard_column: `
    ALTER TABLE feed_posts ADD COLUMN IF NOT EXISTS dashboard JSONB;
  `,
  // The post's hashtags, lowercase without `#`, computed at create and every edit.
  // The GIN index backs the profile's `?tag=` filter (`tags @> ARRAY[$tag]`).
  feed_posts_tags_column: `
    ALTER TABLE feed_posts ADD COLUMN IF NOT EXISTS tags TEXT[] NOT NULL DEFAULT '{}';
    CREATE INDEX IF NOT EXISTS idx_feed_posts_tags ON feed_posts USING GIN (tags);
  `,
  // The people an activity share mentions, as `[{ actor_uri, handle }]`: the actor and the handle
  // snapshot naming its `Mention`. Never a person id or name: profiles stay private.
  feed_posts_mentions_column: `
    ALTER TABLE feed_posts ADD COLUMN IF NOT EXISTS mentions JSONB NOT NULL DEFAULT '[]'::jsonb;
  `,
  feed_posts_exercise_trends_column: `
    ALTER TABLE feed_posts ADD COLUMN IF NOT EXISTS include_exercise_trends BOOLEAN NOT NULL DEFAULT false;
  `,
  // The connected app that made the post (its OAuth client id) and the `Idempotency-Key` it sent, so
  // a request repeated after a lost answer finds the post it already made. NULL for the user's own.
  feed_posts_app_columns: `
    ALTER TABLE feed_posts ADD COLUMN IF NOT EXISTS app_client_id TEXT;
    ALTER TABLE feed_posts ADD COLUMN IF NOT EXISTS idempotency_key TEXT;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_feed_posts_app_idempotency
      ON feed_posts (app_client_id, idempotency_key)
      WHERE idempotency_key IS NOT NULL;
  `,
  // Unpublished article drafts: private work in progress, kept out of feed_posts
  // so no feed, outbox, timeline or public listing can ever see one. Publishing
  // creates a feed_posts row and deletes the draft.
  article_drafts: `
    CREATE TABLE IF NOT EXISTS article_drafts (
      id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      article     JSONB NOT NULL,
      visibility  VARCHAR(12) NOT NULL DEFAULT 'public',
      created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `,
  // The owner's own replies to one target, for the thread-snapshot merge.
  feed_posts_reply_indexes: `
    CREATE INDEX IF NOT EXISTS idx_feed_posts_in_reply_to
      ON feed_posts (in_reply_to_uri, created_at)
      WHERE in_reply_to_uri IS NOT NULL
  `,

  // Activities whose feed post the user DELETED (#903): auto-share must never
  // republish them. feed_posts rows are hard-deleted, so the "at most one post
  // per activity/merge-group EVER" dedupe needs this record to survive the
  // delete. Populated inside deleteFeedPostWithQuotes's delete statement for any
  // activity-anchored post (manual or auto — a deliberately removed share
  // should not come back by rule either).
  autoshare_suppressions: `
    CREATE TABLE IF NOT EXISTS autoshare_suppressions (
      activity_id  UUID PRIMARY KEY,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `,

  // Auto-share rules (#903): predicate over a settled activity + the share
  // template of the post it creates. Rules start DISABLED; enabled_at gates
  // evaluation so enabling never shares activities ingested before it.
  autoshare_rules: `
    CREATE TABLE IF NOT EXISTS autoshare_rules (
      id                    UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      name                  VARCHAR(255) NOT NULL,
      enabled               BOOLEAN NOT NULL DEFAULT false,
      enabled_at            TIMESTAMPTZ,
      -- predicate
      activity_types        TEXT[] NOT NULL DEFAULT '{}',
      min_duration_seconds  INTEGER,
      max_duration_seconds  INTEGER,
      min_distance_meters   DOUBLE PRECISION,
      source                VARCHAR(64),
      -- share template (mirrors a manual share)
      included_metrics      TEXT[] NOT NULL DEFAULT '{}',
      series_metrics        TEXT[] NOT NULL DEFAULT '{}',
      include_chart         BOOLEAN NOT NULL DEFAULT false,
      include_map           BOOLEAN NOT NULL DEFAULT false,
      include_exercises     BOOLEAN NOT NULL DEFAULT false,
      include_exercise_trends BOOLEAN NOT NULL DEFAULT false,
      visibility            VARCHAR(12) NOT NULL DEFAULT 'followers',
      message               TEXT,
      created_at            TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at            TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `,
  autoshare_rules_data_filters: `
    ALTER TABLE autoshare_rules ADD COLUMN IF NOT EXISTS data_filters JSONB NOT NULL DEFAULT '[]'
  `,
  autoshare_rules_max_age_hours: `
    ALTER TABLE autoshare_rules ADD COLUMN IF NOT EXISTS max_age_hours INTEGER NOT NULL DEFAULT 24
  `,
  autoshare_rules_include_exercises: `
    ALTER TABLE autoshare_rules ADD COLUMN IF NOT EXISTS include_exercises BOOLEAN NOT NULL DEFAULT false
  `,
  // NULL uses the owner's default feed tags; an array replaces them.
  autoshare_rules_tags: `
    ALTER TABLE autoshare_rules ADD COLUMN IF NOT EXISTS tags TEXT[]
  `,
  autoshare_rules_delay_minutes: `
    ALTER TABLE autoshare_rules ADD COLUMN IF NOT EXISTS delay_minutes INTEGER NOT NULL DEFAULT 10
  `,
  autoshare_rules_include_exercise_trends: `
    ALTER TABLE autoshare_rules ADD COLUMN IF NOT EXISTS include_exercise_trends BOOLEAN NOT NULL DEFAULT false
  `,
  // `idx_feed_posts_series` is a GIN index over the shared-series set — the hot
  // path for the public series endpoint's `metric = ANY(series_metrics)` check.
  feed_posts_indexes: `
    CREATE INDEX IF NOT EXISTS idx_feed_posts_created ON feed_posts (created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_feed_posts_series ON feed_posts USING GIN (series_metrics)
  `,
  // The keyset page predicate is row-wise (`(created_at, id) < (…)`), which
  // needs a multicolumn index in the SAME order to seek instead of scanning
  // `idx_feed_posts_created` and filtering (#1023). The timeline has the
  // equivalent one on `(published_at DESC, id DESC)`.
  feed_posts_keyset_index: `
    CREATE INDEX IF NOT EXISTS idx_feed_posts_created_id ON feed_posts (created_at DESC, id DESC)
  `,

  // Tombstones for deleted public/unlisted feed posts. A post row is hard-deleted
  // on unshare, but a remote server may still dereference its object id; AS2 wants
  // a `410 Gone` Tombstone there (a `404` reads as transient/unknown). We record
  // only `public`/`unlisted` deletions — a `followers`-only object id never
  // resolved publicly, so tombstoning it would leak that a post once existed. The
  // pushed `Delete{Tombstone}` still handles timeline retraction; this backs only
  // the direct dereference of an already-known id.
  feed_tombstone: `
    CREATE TABLE IF NOT EXISTS feed_tombstone (
      post_id     UUID PRIMARY KEY,
      deleted_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `,

  // The user's ActivityPub actor keypair. Each per-user database has a single
  // actor (the user), so this is a singleton table: the `singleton` PK + CHECK
  // pins it to one row. The RSA keypair (PKCS#8 private / SPKI public PEM) signs
  // outbound federation traffic and is published in the actor document.
  feed_actor: `
    CREATE TABLE IF NOT EXISTS feed_actor (
      singleton        BOOLEAN PRIMARY KEY DEFAULT true,
      private_key_pem  TEXT NOT NULL,
      public_key_pem   TEXT NOT NULL,
      created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CHECK (singleton)
    )
  `,

  // Remote actors that follow this user's ActivityPub actor. Keyed by the
  // follower's actor URI; we cache their (personal) inbox and optional shared
  // inbox so the delivery slice can fan posts out to them, plus their handle /
  // display name / avatar so a follow-request UI can show who is asking.
  // `accepted` records whether we answered their Follow with an Accept — in
  // manual-approval mode it stays false (pending) until the owner approves, and
  // pending followers are kept out of the followers collection + count and
  // receive no `followers`-only delivery. `follow_activity_uri` is the id of the
  // Follow they sent, echoed back in the deferred Accept/Reject so their server
  // matches it to the original request. `id` is a stable local handle for the
  // approve/reject API + UI (the actor_uri is unwieldy as a path param).
  feed_follower: `
    CREATE TABLE IF NOT EXISTS feed_follower (
      actor_uri           TEXT PRIMARY KEY,
      id                  UUID NOT NULL DEFAULT gen_random_uuid() UNIQUE,
      inbox_uri           TEXT NOT NULL,
      shared_inbox_uri    TEXT,
      handle              TEXT,
      display_name        TEXT,
      avatar_url          TEXT,
      follow_activity_uri TEXT,
      accepted            BOOLEAN NOT NULL DEFAULT false,
      created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `,
  feed_follower_columns: `
    ALTER TABLE feed_follower ADD COLUMN IF NOT EXISTS id UUID NOT NULL DEFAULT gen_random_uuid();
    ALTER TABLE feed_follower ADD COLUMN IF NOT EXISTS handle TEXT;
    ALTER TABLE feed_follower ADD COLUMN IF NOT EXISTS display_name TEXT;
    ALTER TABLE feed_follower ADD COLUMN IF NOT EXISTS avatar_url TEXT;
    ALTER TABLE feed_follower ADD COLUMN IF NOT EXISTS follow_activity_uri TEXT;
    CREATE UNIQUE INDEX IF NOT EXISTS feed_follower_id_key ON feed_follower (id);
  `,

  // Remote (or local) actors this user follows. Keyed by a local `id` (used to
  // build the outbound `Follow`/`Undo{Follow}` activity id and to unfollow from
  // the UI); `actor_uri` is UNIQUE so a re-follow upserts rather than duplicates.
  // We cache the followee's inbox (+ optional shared inbox) so an `Undo{Follow}`
  // can be delivered without re-resolving the actor, plus their handle / display
  // name / avatar for the following list. `accepted` flips to true when the
  // followee's server answers our Follow with an `Accept` (a `Reject` drops the
  // row). Pending (`accepted = false`) rows are shown to the owner but kept out
  // of the public `following` collection until confirmed.
  feed_following: `
    CREATE TABLE IF NOT EXISTS feed_following (
      id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      actor_uri        TEXT NOT NULL UNIQUE,
      inbox_uri        TEXT NOT NULL,
      shared_inbox_uri TEXT,
      handle           TEXT,
      display_name     TEXT,
      avatar_url       TEXT,
      accepted         BOOLEAN NOT NULL DEFAULT false,
      notify_on_post   BOOLEAN NOT NULL DEFAULT true,
      created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `,
  feed_following_notify: `
    ALTER TABLE feed_following ADD COLUMN IF NOT EXISTS notify_on_post BOOLEAN NOT NULL DEFAULT true
  `,
  // A followed hashtag (#1540) is the follow of its tag actor, marked with the
  // normalised tag; NULL on the follow of a person.
  feed_following_tag: `
    ALTER TABLE feed_following ADD COLUMN IF NOT EXISTS tag TEXT;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_feed_following_tag ON feed_following (tag) WHERE tag IS NOT NULL;
  `,

  // The user's home timeline: posts received from actors they follow (inbound
  // `Create`/`Update`/`Delete` on the feed). Keyed by a local `id`; `object_uri`
  // (the remote Note's id) is UNIQUE so a re-delivery / edit upserts. `content`
  // is the remote HTML AFTER server-side sanitisation (untrusted fediverse HTML);
  // `published_at` is the remote post's own timestamp and drives timeline order.
  timeline_entry: `
    CREATE TABLE IF NOT EXISTS timeline_entry (
      id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      object_uri    TEXT NOT NULL UNIQUE,
      actor_uri     TEXT NOT NULL,
      handle        TEXT,
      display_name  TEXT,
      avatar_url    TEXT,
      content       TEXT NOT NULL DEFAULT '',
      url           TEXT,
      published_at  TIMESTAMPTZ NOT NULL,
      received_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      -- Native structured payload (typed metrics + series) fetched from Aurboda
      -- peers on ingest; NULL for Mastodon / non-Aurboda posts. Drives a native
      -- chart instead of the sanitised HTML.
      structured    JSONB,
      -- Image attachments (rendered chart / route map, or a Mastodon photo)
      -- captured from the delivered Note; shown when there's no native chart.
      images        JSONB,
      -- Lazy retro-enrichment bookkeeping (#996). enrich_attempted_at NULL
      -- means eligible: an Aurboda-shaped entry with NULL structured is retried
      -- on timeline read until a DEFINITIVE outcome stamps it (payload stored,
      -- origin answered 404, malformed payload). A transient failure (network,
      -- timeout, 5xx) instead bumps enrich_attempts; hitting the cap stamps
      -- the entry too, so a dead peer can't hold the retry queue forever.
      enrich_attempted_at TIMESTAMPTZ,
      enrich_attempts SMALLINT NOT NULL DEFAULT 0
    )
  `,
  timeline_entry_structured: `
    ALTER TABLE timeline_entry ADD COLUMN IF NOT EXISTS structured JSONB
  `,
  timeline_entry_images: `
    ALTER TABLE timeline_entry ADD COLUMN IF NOT EXISTS images JSONB
  `,
  timeline_entry_tags: `
    ALTER TABLE timeline_entry ADD COLUMN IF NOT EXISTS tags TEXT[] NOT NULL DEFAULT '{}';
    CREATE INDEX IF NOT EXISTS idx_timeline_entry_tags ON timeline_entry USING GIN (tags);
  `,
  timeline_entry_enrich_attempted: `
    ALTER TABLE timeline_entry ADD COLUMN IF NOT EXISTS enrich_attempted_at TIMESTAMPTZ
  `,
  timeline_entry_enrich_attempts: `
    ALTER TABLE timeline_entry ADD COLUMN IF NOT EXISTS enrich_attempts SMALLINT NOT NULL DEFAULT 0
  `,
  // The inReplyTo object id when the received post is a reply (#1060). NULL for
  // top-level posts — the timeline query filters replies-to-others by this.
  timeline_entry_reply: `
    ALTER TABLE timeline_entry ADD COLUMN IF NOT EXISTS in_reply_to_uri TEXT
  `,
  // Whether the post carries a Mention tag for the timeline owner (#1060) —
  // mentioned posts stay visible and notify whatever the reply setting says.
  timeline_entry_mentions: `
    ALTER TABLE timeline_entry ADD COLUMN IF NOT EXISTS mentions_me BOOLEAN NOT NULL DEFAULT false
  `,
  // Lazy backfill bookkeeping (#1060): entries ingested before reply tracking
  // have NULL here; the read path re-fetches a few per read to learn their
  // inReplyTo/Mention state, stamping this whatever the outcome. New ingests
  // stamp it immediately (the Note itself carried the answer).
  timeline_entry_reply_checked: `
    ALTER TABLE timeline_entry ADD COLUMN IF NOT EXISTS reply_checked_at TIMESTAMPTZ
  `,
  // Rows that already carry a reply link (ingested between #1061 and this
  // migration) are KNOWN-correct — stamp them so the backfill never re-fetches
  // (and can never clobber) them. Idempotent: matches nothing after first run.
  timeline_entry_reply_checked_backstamp: `
    UPDATE timeline_entry SET reply_checked_at = NOW()
    WHERE reply_checked_at IS NULL AND in_reply_to_uri IS NOT NULL
  `,
  // A boost card: an `Announce` by a followee of a THIRD-PARTY post. The row's
  // author/content/images/structured columns describe the ORIGINAL post (so the
  // card renders it), `object_uri` is the *Announce activity* id (globally
  // unique, so two followees boosting the same post give two cards and a boost
  // never collides with a direct entry), `boost_of_uri` the announced Note's id,
  // and `boosted_by_*` the followee who boosted. NULL on a direct entry.
  timeline_entry_boost: `
    ALTER TABLE timeline_entry ADD COLUMN IF NOT EXISTS boost_of_uri TEXT;
    ALTER TABLE timeline_entry ADD COLUMN IF NOT EXISTS boosted_by_actor_uri TEXT;
    ALTER TABLE timeline_entry ADD COLUMN IF NOT EXISTS boosted_by_handle TEXT;
    ALTER TABLE timeline_entry ADD COLUMN IF NOT EXISTS boosted_by_display_name TEXT;
  `,
  // A post several followed tags announce is one card (#1767). NULL is a card with its one
  // original carrier (`object_uri` + `boosted_by_*`); otherwise every carrier in arrival order,
  // `{ actor_uri, announce_uri, handle, display_name }`, the shown booster among them. The card
  // goes when its last carrier is undone or unfollowed.
  timeline_entry_boost_carriers: `
    ALTER TABLE timeline_entry ADD COLUMN IF NOT EXISTS boost_carriers JSONB;
    CREATE INDEX IF NOT EXISTS idx_timeline_entry_boost_carriers
      ON timeline_entry USING GIN (boost_carriers jsonb_path_ops)
      WHERE boost_carriers IS NOT NULL;
  `,
  // A post the user opened by its URL (`/authorize_interaction`): stored so it can be liked,
  // boosted and answered, kept out of the home timeline until it arrives from someone followed.
  timeline_entry_looked_up: `
    ALTER TABLE timeline_entry ADD COLUMN IF NOT EXISTS looked_up BOOLEAN NOT NULL DEFAULT false
  `,
  // Who the Note was addressed to (`public`, `unlisted` or `private`) and when its author last
  // edited it. A row from before these columns has a NULL visibility, which is unknown, not public.
  timeline_entry_visibility: `
    ALTER TABLE timeline_entry ADD COLUMN IF NOT EXISTS visibility VARCHAR(12);
    ALTER TABLE timeline_entry ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ;
  `,
  // Timeline ordering / keyset pagination is by (published_at DESC, id DESC).
  timeline_entry_indexes: `
    CREATE INDEX IF NOT EXISTS idx_timeline_entry_published
      ON timeline_entry (published_at DESC, id DESC)
  `,
  // Partial index for the lazy retro-enrichment candidate query (#996): once
  // the backlog drains it is empty, so the common no-work case on every
  // timeline read is a cheap lookup instead of a walk of the full index.
  timeline_entry_unenriched_indexes: `
    CREATE INDEX IF NOT EXISTS idx_timeline_entry_unenriched
      ON timeline_entry (published_at DESC, id DESC)
      WHERE structured IS NULL AND enrich_attempted_at IS NULL
  `,
  // Comments under the owner's own posts: both the per-post listing and the
  // batched count for a feed page filter on the reply target, so give them a
  // partial index instead of a scan of the whole timeline per feed read.
  timeline_entry_reply_target_indexes: `
    CREATE INDEX IF NOT EXISTS idx_timeline_entry_in_reply_to
      ON timeline_entry (in_reply_to_uri, published_at, id)
      WHERE in_reply_to_uri IS NOT NULL
  `,
  // Partial index for the lazy reply/Mention backfill's candidate query
  // (#1062), like the retro-enrichment one above: once the legacy backlog
  // drains it is empty, so the no-work case on a timeline read stays cheap.
  timeline_entry_reply_unchecked_indexes: `
    CREATE INDEX IF NOT EXISTS idx_timeline_entry_reply_unchecked
      ON timeline_entry (received_at DESC)
      WHERE reply_checked_at IS NULL
  `,
  // A boost card is found by the Note it announces, not by its own object id:
  // an author's `Delete` / `Update` of a post has to reach every boost of it,
  // and `object_uri = $1 OR boost_of_uri = $1` can't use the object_uri unique
  // index (#1105).
  timeline_entry_boost_indexes: `
    CREATE INDEX IF NOT EXISTS idx_timeline_entry_boost_of
      ON timeline_entry (boost_of_uri)
      WHERE boost_of_uri IS NOT NULL
  `,
  // Every cached copy of a remote actor is looked up by actor URI: the
  // `Update{Person}` refresh, its "is this actor cached" gate, and a quoting
  // actor's byline on the owner's post.
  timeline_entry_actor_indexes: `
    CREATE INDEX IF NOT EXISTS idx_timeline_entry_actor
      ON timeline_entry (actor_uri)
  `,

  // The user's OWN outbound reactions: a `Like` (favourite) or `Announce`
  // (boost) they sent for a post — remote or local. `id` mints the AS2 activity
  // id (`{origin}/users/{user}/{likes,announces}/{id}`, `#undo` for the
  // retraction), so an `Undo` always references exactly the activity that was
  // delivered. The reacted-to Note's author + their inbox are cached so the Undo
  // needs no actor re-resolve. UNIQUE (kind, object_uri) makes reacting
  // idempotent — a second Like of the same post is a no-op, never a second
  // delivery.
  feed_reaction: `
    CREATE TABLE IF NOT EXISTS feed_reaction (
      id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      kind             VARCHAR(8) NOT NULL,
      object_uri       TEXT NOT NULL,
      actor_uri        TEXT NOT NULL,
      inbox_uri        TEXT NOT NULL,
      shared_inbox_uri TEXT,
      created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (kind, object_uri)
    )
  `,

  // Inbound reactions on the user's OWN feed posts: who liked / boosted each
  // post. `post_id` is a soft reference to feed_posts (like `activity_id` —
  // deleting a post drops these rows in the same statement). `activity_uri` is
  // the remote Like/Announce's own id, so an `Undo` carrying only a bare
  // activity URI still matches. One row per (post, kind, actor) — a redelivered
  // Like refreshes the presentation snapshot instead of duplicating.
  feed_post_reaction: `
    CREATE TABLE IF NOT EXISTS feed_post_reaction (
      post_id       UUID NOT NULL,
      kind          VARCHAR(8) NOT NULL,
      actor_uri     TEXT NOT NULL,
      activity_uri  TEXT,
      handle        TEXT,
      display_name  TEXT,
      avatar_url    TEXT,
      created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      PRIMARY KEY (post_id, kind, actor_uri)
    )
  `,
  feed_post_reaction_indexes: `
    CREATE INDEX IF NOT EXISTS idx_feed_post_reaction_post
      ON feed_post_reaction (post_id, created_at DESC)
  `,

  // `post_id` is a soft reference to feed_posts, dropped with the post like
  // `feed_post_reaction`.
  feed_quote_authorization: `
    CREATE TABLE IF NOT EXISTS feed_quote_authorization (
      id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      post_id      UUID NOT NULL,
      quote_uri    TEXT NOT NULL,
      actor_uri    TEXT NOT NULL,
      request_uri  TEXT,
      created_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      UNIQUE (post_id, quote_uri)
    )
  `,
  feed_quote_authorization_indexes: `
    CREATE INDEX IF NOT EXISTS idx_feed_quote_authorization_post
      ON feed_quote_authorization (post_id)
  `,

  // The user's public profile avatar. One per user (the profile owner), so a
  // `singleton` PK + CHECK pins it to a single row. Surfaced on the public
  // profile, shared-page OG cards, and the ActivityPub actor `icon`.
  profile_avatar: `
    CREATE TABLE IF NOT EXISTS profile_avatar (
      singleton     BOOLEAN PRIMARY KEY DEFAULT true,
      content_type  TEXT NOT NULL,
      data          BYTEA NOT NULL,
      updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      CHECK (singleton)
    )
  `,
}
