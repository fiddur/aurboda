#!/usr/bin/env bash
# ActivityWatch → Aurboda push agent
# Run periodically (e.g. every 5 minutes) via cron or systemd timer.

set -euo pipefail

trim_url() {
  local url=$1
  while [[ "$url" == */ ]]; do url="${url%/}"; done
  printf '%s' "$url"
}

export AW_AURBODA_ENV="${AW_AURBODA_ENV:-$HOME/.config/aw-aurboda/env}"
override_token="${AURBODA_TOKEN:-}"
override_url="${AURBODA_URL:-}"
override_device="${DEVICE_NAME:-}"
unset AURBODA_TOKEN AURBODA_URL DEVICE_NAME
if [[ -r "$AW_AURBODA_ENV" ]]; then
  set -a
  # shellcheck source=/dev/null
  . "$AW_AURBODA_ENV"
  set +a
fi

AURBODA_URL="$(trim_url "${AURBODA_URL:-}")"
if [[ -n "$override_url" ]]; then
  override_url="$(trim_url "$override_url")"
  # Keep the installed token with its configured server.
  if [[ -z "$override_token" && -n "${AURBODA_TOKEN:-}" && "$override_url" != "$AURBODA_URL" ]]; then
    echo 'Changing the configured Aurboda URL requires an explicit AURBODA_TOKEN.' >&2
    exit 1
  fi
  AURBODA_URL="$override_url"
fi
AURBODA_URL="${AURBODA_URL:-https://aurboda.net/api}"
AURBODA_TOKEN="${override_token:-${AURBODA_TOKEN:-}}"
: "${AURBODA_TOKEN:?AURBODA_TOKEN is required}"
DEVICE_NAME="${override_device:-${DEVICE_NAME:-$(hostname)}}"
export AURBODA_URL DEVICE_NAME AURBODA_TOKEN
exec python3 - <<'AURBODA_PY'
__AW_PYTHON_SOURCE__
AURBODA_PY
