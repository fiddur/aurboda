"""Scheduled desktop uploader. The shell installer embeds this file for offline runs."""

import datetime as dt
import ipaddress
import json
import os
from pathlib import Path
import sys
import time
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

UTC = dt.timezone.utc
EPOCH = dt.datetime(1970, 1, 1, tzinfo=UTC)


def millis(text):
    instant = dt.datetime.fromisoformat(text.replace("Z", "+00:00"))
    return (instant - EPOCH) // dt.timedelta(milliseconds=1)


def iso(ms):
    return (EPOCH + dt.timedelta(milliseconds=ms)).isoformat(timespec="milliseconds").replace("+00:00", "Z")


class NoRedirect(HTTPRedirectHandler):
    # Aurboda's bearer token must stay with the URL configured for the uploader.
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class AccessDenied(Exception):
    pass


AW_OPENER = build_opener(ProxyHandler({}), NoRedirect())
AURBODA_OPENER = build_opener(NoRedirect())


def settings_file():
    return Path(os.getenv("AW_AURBODA_ENV") or Path.home() / ".config/aw-aurboda/env")


def read_key():
    path = Path(os.getenv("AW_API_KEY_FILE") or settings_file().parent / "aw-api-key")
    if not path.exists():
        return None
    key = path.read_bytes().decode("latin-1").rstrip("\n")
    if key.endswith("\r"):
        key = key[:-1]
    if not key or any(not 33 <= ord(char) <= 126 for char in key):
        sys.exit("Invalid local ActivityWatch API key. Supply a file containing only the key.")
    return key


def is_loopback(url):
    try:
        parts = urlsplit(url)
        host = parts.hostname or ""
        authority = f"[{host}]" if ":" in host else host
        if parts.port is not None:
            authority += f":{parts.port}"
        loopback = host == "localhost" or ipaddress.ip_address(host).is_loopback
        valid = loopback and parts.scheme in ("http", "https") and parts.netloc.lower() == authority
        return valid and not any(ord(char) <= 32 or char in "\\?#" for char in url)
    except ValueError:
        return False


def read_aw(url, key):
    headers = {"Accept": "application/json"}
    if key:
        headers["Authorization"] = "Bearer " + key
    try:
        with AW_OPENER.open(Request(url, headers=headers), timeout=30) as response:
            return json.load(response)
    except HTTPError as error:
        if error.code in (401, 403):
            raise AccessDenied() from None
        raise


def post_aurboda(url, token, payload):
    headers = {"Accept": "application/json", "Authorization": "Bearer " + token,
               "Content-Type": "application/json"}
    data = json.dumps(payload, allow_nan=False).encode()
    with AURBODA_OPENER.open(Request(url, data=data, headers=headers), timeout=30):
        pass


def observations(aw_url, aw_key, bucket, start, end):
    path = quote(bucket, safe="") + "/events"
    bounds = urlencode({"start": iso(start), "end": iso(end), "limit": 10000})
    return read_aw(f"{aw_url}/api/0/buckets/{path}?{bounds}", aw_key)


def records(windows, away):
    result = []
    for row in windows:
        app = row["data"].get("app")
        start = millis(row["timestamp"])
        length = round(float(row["duration"]) * 1000)
        if not app or any(a <= start and start + length <= b for a, b in away):
            continue
        result.append({"timestamp": iso(start), "duration": row["duration"], "app": app,
                       "title": row["data"].get("title", "")})
    return result


def run(now):
    aw_url = os.getenv("AW_URL", "http://localhost:5600").rstrip("/")
    api_url = os.environ["AURBODA_URL"].rstrip("/")
    device = os.environ["DEVICE_NAME"]
    token = os.environ["AURBODA_TOKEN"]
    aw_key = read_key()
    if aw_key and not is_loopback(aw_url):
        sys.exit("A local ActivityWatch key requires a loopback ActivityWatch URL.")
    state = Path(os.getenv("XDG_STATE_HOME", Path.home() / ".local/state")) / "aw-aurboda/last_sync"
    state.parent.mkdir(parents=True, exist_ok=True)
    if state.exists():
        start = millis(state.read_text().strip())
    else:
        start = now - int(os.getenv("LOOKBACK_HOURS", "1")) * 3_600_000
    # The AFK watcher needs time to mark a finished idle period.
    end = now - 300_000
    try:
        buckets = read_aw(aw_url + "/api/0/buckets/", aw_key)
    except (HTTPError, URLError, ValueError):
        buckets = {}
    window = next((key for key, value in buckets.items() if value.get("type") == "currentwindow"), None)
    if window is None:
        print("No aw-watcher-window bucket found — is ActivityWatch running?", file=sys.stderr)
        return
    afk = next((key for key, value in buckets.items() if value.get("type") == "afkstatus"), None)
    windows = observations(aw_url, aw_key, window, start, end)
    away = []
    if afk:
        try:
            idle = observations(aw_url, aw_key, afk, start, end)
        except (HTTPError, URLError, ValueError):
            idle = []
        for row in idle:
            if row["data"].get("status") == "afk":
                since = millis(row["timestamp"])
                away.append((since, since + round(float(row["duration"]) * 1000)))
    events = records(windows, away)
    if events:
        post_aurboda(api_url + "/sync/activitywatch", token, {"device_name": device, "events": events})
    state.write_text(iso(end) + "\n")
    print(f"Pushed {len(events)} events through {iso(end)}")


if __name__ == "__main__":
    try:
        run(time.time_ns() // 1000_000)
    except AccessDenied:
        sys.exit("Local ActivityWatch access denied. Configure its local API key.")
    except (URLError, OSError, ValueError, KeyError, TypeError) as error:
        sys.exit(f"Sync failed ({type(error).__name__}): {error}")
