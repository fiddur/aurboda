#!/usr/bin/env bash
# Open (or refresh) the release PR develop → main.
#
#   scripts/release-pr.sh            # needs gh, logged in, and a fetched origin
#
# The body leads with "## What's new": the lines CHANGELOG.md gained since the
# last release (main's head) from its first new section on, headings demoted to ###, so the section
# for this release has to be in develop first (docs/features/changelog.md). Then
# the PRs merged to develop since that release, taken from the first-parent merge
# commits, and the release-gate checklist.
# The `release-tryout` label asks the release tryout routine (tryouts/routine.md)
# to gate the PR; it is re-added on every refresh so a moved head is re-tried.
# Merging the PR (merge commit, never squash) builds fiddur/aurboda:latest and
# the stable APK from main as release v1.0.<n> (.github/workflows/release.yml),
# whose GitHub release notes are this body's "## What's new" and "## Changes"
# sections (scripts/release-notes.sh). Merge only on an instruction naming the PR.
set -euo pipefail

git fetch -q origin main develop
for ref in origin/main origin/develop; do
  git rev-parse --verify -q "$ref" > /dev/null || {
    echo "$ref is not a ref here; a single-branch or shallow clone? Fix with:" >&2
    echo "  git config remote.origin.fetch '+refs/heads/*:refs/remotes/origin/*' && git fetch origin" >&2
    exit 1
  }
done
range="origin/main..origin/develop"
if [ -z "$(git log -1 --format=%H "$range" --)" ]; then
  echo "develop has nothing main does not have; no release to cut." >&2
  exit 0
fi

last_release=$(git log -1 --format='%cs (%h)' origin/main)
head_sha=$(git rev-parse --short=7 origin/develop)
changes=$(git log --first-parent --format='- %s' "$range" -- | grep -v -i '^- backmerge' || true)
count=$(printf '%s\n' "$changes" | grep -c . || true)
whats_new=$(git diff origin/main origin/develop -- CHANGELOG.md |
  awk '/^\+\+\+ / { next } /^\+## / { sections = 1 } sections && /^\+/ { print substr($0, 2) }' |
  sed 's/^## /### /')
if [ -z "$(printf '%s' "$whats_new" | tr -d '[:space:]')" ]; then
  whats_new="_No changelog entry: nothing in this release that a user would notice._"
fi
# The merge commit's count: both parents' history plus itself (scripts/release-version.sh).
next_tag="v1.0.$(($(git rev-list --count origin/main origin/develop) + 1))"
title="Release $(date +%F)"
body=$(cat <<BODY
Release of \`develop\` to \`main\`. Previous release: ${last_release}.

Merging this (as a **merge commit**) publishes release \`${next_tag}\`: \`fiddur/aurboda:latest\`, \`fiddur/aurboda:${next_tag}\` and the stable Android release, whose notes are the changes below. (The number holds if nothing else reaches \`main\` or \`develop\` first; a refresh recomputes it.)

## What's new

${whats_new}

## Changes (${count})

${changes}

## Release gate

Ticked by the release tryout (\`tryouts/routine.md\`) for head \`${head_sha}\`; a new head needs a new run.

- [ ] Fresh boot of \`fiddur/aurboda:${head_sha}\` passes the release smoke
- [ ] Upgrade from the previous release's image on a seeded database migrates clean and keeps its data
- [ ] Tryout review on the current head starts with ✅ Approved
- [ ] Merged as a merge commit, on an instruction naming this PR
BODY
)

existing=$(gh pr list --base main --head develop --state open --json number --jq '.[0].number // empty')
if [ -n "$existing" ]; then
  gh pr edit "$existing" --title "$title" --body "$body" --add-label release-tryout
  echo "updated release PR #$existing"
else
  gh pr create --base main --head develop --title "$title" --body "$body" --label release-tryout
fi
