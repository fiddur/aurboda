#!/usr/bin/env bash
# Installs the ActivityWatch → Aurboda push agent on Linux or macOS and runs it every 5 minutes.
#
#   curl -fsSL __AURBODA_API_URL__/agents/activitywatch.sh | AURBODA_TOKEN='<TOKEN>' bash
#
# AURBODA_TOKEN is your Aurboda API key. Options go after "bash -s --":
#   --token <token>   the API key as an argument instead of AURBODA_TOKEN; visible to other users
#                     of this computer while the installer runs
#   --aw-key-file <file>  read the optional local ActivityWatch API key from a file
#   --device <name>   name for this computer (default: its hostname)
#   --url <api url>   Aurboda API base URL (default: __AURBODA_API_URL__)
#   --browser         also send the active browser tab's site and page path (off without it)
#   --uninstall       remove the agent, its schedule and its settings
#
# Re-running replaces the installed files and keeps a single schedule. Nothing needs sudo.

set -euo pipefail

DEFAULT_URL='__AURBODA_API_URL__'
AW_URL='http://localhost:5600'
LABEL='net.aurboda.aw-push'
CRON_MARK='# aw-aurboda'
AGENT="$HOME/.local/bin/aw-to-aurboda.sh"
CONFIG_DIR="$HOME/.config/aw-aurboda"
ENV_FILE="$CONFIG_DIR/env"
STATE_DIR="$HOME/.local/state/aw-aurboda"
SYSTEMD_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"

say() { printf '%s\n' "$*"; }
warn() { printf '! %s\n' "$*" >&2; }
die() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}
matches() { printf '%s' "$1" | grep -Eq "$2"; }

usage() {
  say "Installs the ActivityWatch → Aurboda push agent and runs it every 5 minutes."
  say ""
  say "Usage: AURBODA_TOKEN='<TOKEN>' bash -s -- [--device <name>] [--url <api url>] [--aw-key-file <file>] [--browser]"
  say "       bash -s -- --uninstall"
  say ""
  say "AURBODA_TOKEN is your Aurboda API key (or pass --token <token>; visible to other users of this"
  say "computer while the installer runs)."
}

warn_plain_http() {
  local host
  case "$URL" in
    http://*) host="${URL#http://}" ;;
    *) return 0 ;;
  esac
  host="${host%%/*}"
  host="${host##*@}"
  case "$host" in
    localhost | localhost:* | 127.0.0.1 | 127.0.0.1:*) ;;
    *) warn "The Aurboda URL is plain http: your API key and activity data are sent unencrypted. Use https unless this is a server on your own network." ;;
  esac
}

write_agent() {
  mkdir -p "$(dirname "$AGENT")"
  cat >"$AGENT.tmp" <<'AGENT_EOF'
__AW_SHELL_SOURCE__
AGENT_EOF
  chmod 755 "$AGENT.tmp"
  mv -f "$AGENT.tmp" "$AGENT"
}

write_env() {
  mkdir -p "$CONFIG_DIR"
  chmod 700 "$CONFIG_DIR"
  (
    umask 077
    printf 'AURBODA_URL="%s"\nAURBODA_TOKEN="%s"\nDEVICE_NAME="%s"\n' "$URL" "$TOKEN" "$DEVICE" >"$ENV_FILE"
    if [ "$BROWSER" = 1 ]; then
      printf 'AW_BROWSER="1"\n' >>"$ENV_FILE"
    fi
  )
  chmod 600 "$ENV_FILE"
}

has_cron_line() {
  command -v crontab >/dev/null 2>&1 && crontab -l 2>/dev/null | grep -F "$CRON_MARK" >/dev/null
}

remove_cron_line() {
  if has_cron_line; then
    { crontab -l 2>/dev/null | grep -vF "$CRON_MARK" || true; } | crontab -
  fi
}

add_cron_line() {
  local line
  line=$(printf '*/5 * * * * "%s" >> "%s/push.log" 2>&1 %s' "$AGENT" "$STATE_DIR" "$CRON_MARK")
  { crontab -l 2>/dev/null | grep -vF "$CRON_MARK" || true; printf '%s\n' "$line"; } | crontab -
}

has_systemd_user() {
  command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1
}

install_systemd_timer() {
  mkdir -p "$SYSTEMD_DIR" || return 1
  cat >"$SYSTEMD_DIR/aw-aurboda.service" <<EOF || return 1
[Unit]
Description=ActivityWatch → Aurboda push agent
After=network-online.target

[Service]
Type=oneshot
EnvironmentFile=$ENV_FILE
ExecStart=$AGENT
StandardOutput=journal
StandardError=journal
EOF
  cat >"$SYSTEMD_DIR/aw-aurboda.timer" <<'EOF' || return 1
[Unit]
Description=Run ActivityWatch → Aurboda push every 5 minutes

[Timer]
OnCalendar=*:0/5
Persistent=true

[Install]
WantedBy=timers.target
EOF
  systemctl --user daemon-reload && systemctl --user enable --now aw-aurboda.timer >/dev/null 2>&1
}

remove_systemd_timer() {
  if command -v systemctl >/dev/null 2>&1 && [ -f "$SYSTEMD_DIR/aw-aurboda.timer" ]; then
    systemctl --user disable --now aw-aurboda.timer >/dev/null 2>&1 || true
  fi
  rm -f "$SYSTEMD_DIR/aw-aurboda.timer" "$SYSTEMD_DIR/aw-aurboda.service"
  if command -v systemctl >/dev/null 2>&1; then
    systemctl --user daemon-reload >/dev/null 2>&1 || true
  fi
}

schedule_linux() {
  if has_systemd_user && install_systemd_timer; then
    remove_cron_line
    say "✓ Runs every 5 minutes (systemd user timer aw-aurboda.timer)"
    say "  Log: journalctl --user -u aw-aurboda.service"
    return
  fi
  remove_systemd_timer
  if command -v crontab >/dev/null 2>&1; then
    mkdir -p "$STATE_DIR"
    add_cron_line
    say "✓ Runs every 5 minutes (crontab entry marked '$CRON_MARK')"
    say "  Log: $STATE_DIR/push.log"
  else
    warn "Neither a systemd user session nor crontab is available, so nothing was scheduled."
    warn "Run $AGENT every 5 minutes some other way."
  fi
}

xml_escape() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }

unload_launch_agent() {
  if launchctl bootout "gui/$(id -u)/$LABEL" >/dev/null 2>&1; then
    sleep 1
  else
    launchctl unload "$PLIST" >/dev/null 2>&1 || true
  fi
}

schedule_macos() {
  mkdir -p "$(dirname "$PLIST")" "$STATE_DIR"
  unload_launch_agent
  cat >"$PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$LABEL</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>$(xml_escape "$AGENT")</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
  </dict>
  <key>StartInterval</key>
  <integer>300</integer>
  <key>StandardOutPath</key>
  <string>$(xml_escape "$STATE_DIR/push.log")</string>
  <key>StandardErrorPath</key>
  <string>$(xml_escape "$STATE_DIR/push.log")</string>
</dict>
</plist>
EOF
  if launchctl bootstrap "gui/$(id -u)" "$PLIST" >/dev/null 2>&1 || launchctl load -w "$PLIST" >/dev/null 2>&1; then
    say "✓ Runs every 5 minutes (launch agent $LABEL)"
    say "  Log: $STATE_DIR/push.log"
  else
    warn "Could not load the launch agent $PLIST. Log out and in again, or run: launchctl load -w '$PLIST'"
  fi
}

check_requirements() {
  command -v curl >/dev/null 2>&1 || die "curl is required."
  if ! python3 -c 'import json' >/dev/null 2>&1; then
    if [ "$OS" = Darwin ]; then
      die "python3 is required. Install Apple's command line tools with: xcode-select --install — then run this again."
    fi
    die "python3 is required. Install it with your package manager (for example: sudo apt install python3), then run this again."
  fi
  if [ -n "$AW_KEY_FILE" ] || [ -e "$CONFIG_DIR/aw-api-key" ]; then
    return
  fi
  if curl --disable -sf --noproxy '*' --max-time 3 "$AW_URL/api/0/info" >/dev/null 2>&1; then
    say "✓ ActivityWatch is running"
  else
    warn "ActivityWatch is not answering at $AW_URL yet. Install it from https://activitywatch.net and start it;"
    warn "the agent sends data from the first run after it is up."
  fi
}

uninstall() {
  if [ "$OS" = Darwin ]; then
    unload_launch_agent
    rm -f "$PLIST"
  fi
  remove_systemd_timer
  remove_cron_line
  rm -f "$AGENT"
  rm -rf "$CONFIG_DIR" "$STATE_DIR"
  if [ -n "${XDG_STATE_HOME:-}" ]; then
    rm -rf "$XDG_STATE_HOME/aw-aurboda"
  fi
  say "✓ Removed the ActivityWatch → Aurboda agent, its schedule and its settings."
}

main() {
  TOKEN="${AURBODA_TOKEN:-}"
  DEVICE=""
  URL="$DEFAULT_URL"
  AW_KEY_FILE=""
  BROWSER=0
  ACTION=install

  while [ $# -gt 0 ]; do
    case "$1" in
      --token) [ $# -ge 2 ] || die "--token needs a value"; TOKEN="$2"; shift 2 ;;
      --token=*) TOKEN="${1#*=}"; shift ;;
      --aw-key-file) [ $# -ge 2 ] && [ -n "$2" ] || die "--aw-key-file needs a path"; AW_KEY_FILE="$2"; shift 2 ;;
      --device) [ $# -ge 2 ] || die "--device needs a value"; DEVICE="$2"; shift 2 ;;
      --device=*) DEVICE="${1#*=}"; shift ;;
      --url) [ $# -ge 2 ] || die "--url needs a value"; URL="$2"; shift 2 ;;
      --url=*) URL="${1#*=}"; shift ;;
      --browser) BROWSER=1; shift ;;
      --uninstall) ACTION=uninstall; shift ;;
      -h | --help) usage; exit 0 ;;
      *) die "Unknown option: $1 (see --help)" ;;
    esac
  done

  OS=$(uname -s)
  case "$OS" in
    Linux | Darwin) ;;
    *) die "This installer is for Linux and macOS. On Windows, use the PowerShell installer (activitywatch.ps1)." ;;
  esac

  if [ "$ACTION" = uninstall ]; then
    uninstall
    return
  fi

  [ -n "$TOKEN" ] || die "Set your Aurboda API key: AURBODA_TOKEN='<TOKEN>' before bash (or pass --token <TOKEN>)."
  matches "$TOKEN" '^[A-Za-z0-9+/=._:~-]+$' || die "That does not look like an Aurboda API key."
  URL="${URL%/}"
  matches "$URL" '^https?://[A-Za-z0-9._~:/%@+-]+$' || die "Pass the Aurboda API URL with --url https://…"
  warn_plain_http
  if [ -z "$DEVICE" ]; then
    DEVICE=$(hostname 2>/dev/null || uname -n)
  fi
  matches "$DEVICE" '^[A-Za-z0-9._ -]{1,100}$' ||
    die "Device name '$DEVICE' has unsupported characters; pick one with --device <name> (letters, digits, . _ - and spaces)."

  local aw_key="" key_tmp
  if [ -n "$AW_KEY_FILE" ]; then
    [ -f "$AW_KEY_FILE" ] && [ -r "$AW_KEY_FILE" ] || die "The local ActivityWatch API-key file is missing or unreadable."
    aw_key=$(<"$AW_KEY_FILE")
    aw_key=${aw_key%$'\r'}
    [[ -n "$aw_key" && "$aw_key" != *[[:cntrl:][:space:]]* ]] ||
      die "Supply a file containing only the local ActivityWatch API key."
  fi
  check_requirements
  write_agent
  write_env
  if [ -n "$AW_KEY_FILE" ]; then
    key_tmp=$(mktemp "$CONFIG_DIR/aw-api-key.XXXXXX")
    if ! printf '%s\n' "$aw_key" >"$key_tmp" || ! mv -f "$key_tmp" "$CONFIG_DIR/aw-api-key"; then
      rm -f "$key_tmp"
      die "Could not save the local ActivityWatch API key."
    fi
  fi
  say "✓ Installed the agent at $AGENT (settings in $ENV_FILE)"

  if [ "$OS" = Darwin ]; then
    schedule_macos
  else
    schedule_linux
  fi

  say ""
  say "Running the agent once:"
  if env -u AURBODA_TOKEN -u AURBODA_URL -u DEVICE_NAME -u AW_BROWSER "$AGENT" </dev/null; then
    say "✓ Done. Data from '$DEVICE' shows up in Aurboda within a few minutes of ActivityWatch running."
  else
    warn "The first run failed (see above). The schedule retries every 5 minutes."
  fi

  local source_url="$DEFAULT_URL"
  matches "$source_url" '^https?://' || source_url="$URL"
  say ""
  say "To uninstall: curl -fsSL $source_url/agents/activitywatch.sh | bash -s -- --uninstall"
}

main "$@"
