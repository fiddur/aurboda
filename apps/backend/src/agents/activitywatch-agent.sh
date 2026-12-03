#!/usr/bin/env bash
# ActivityWatch → Aurboda push agent
# Run periodically (e.g. every 5 minutes) via cron or systemd timer.

set -euo pipefail

# Settings written by the installer; variables already in the environment win.
export AW_AURBODA_ENV="${AW_AURBODA_ENV:-$HOME/.config/aw-aurboda/env}"
if [[ -z "${AURBODA_TOKEN:-}" && -r "$AW_AURBODA_ENV" ]]; then
  set -a
  # shellcheck source=/dev/null
  . "$AW_AURBODA_ENV"
  set +a
fi

export AURBODA_URL="${AURBODA_URL:-https://aurboda.net/api}"
export DEVICE_NAME="${DEVICE_NAME:-$(hostname)}"
: "${AURBODA_TOKEN:?AURBODA_TOKEN is required}"
export AURBODA_TOKEN
exec python3 - <<'AURBODA_PY'
__AW_PYTHON_SOURCE__
AURBODA_PY
