"""Scheduled desktop uploader. The shell installer embeds this file for offline runs."""

import datetime as dt
import json
import os
from pathlib import Path
import sys
import time
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener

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


OPENER = build_opener(NoRedirect())


def request(url, *, payload=None, token=None, read_json=True):
    headers = {"Accept": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    data = None
    if payload is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(payload, allow_nan=False).encode()
    with OPENER.open(Request(url, data=data, headers=headers), timeout=30) as response:
        if read_json:
            return json.load(response)


def observations(aw_url, bucket, start, end):
    path = quote(bucket, safe="") + "/events"
    bounds = urlencode({"start": iso(start), "end": iso(end), "limit": 10000})
    return request(f"{aw_url}/api/0/buckets/{path}?{bounds}")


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
    state = Path(os.getenv("XDG_STATE_HOME", Path.home() / ".local/state")) / "aw-aurboda/last_sync"
    state.parent.mkdir(parents=True, exist_ok=True)
    if state.exists():
        start = millis(state.read_text().strip())
    else:
        start = now - int(os.getenv("LOOKBACK_HOURS", "1")) * 3_600_000
    # The AFK watcher needs time to mark a finished idle period.
    end = now - 300_000
    try:
        buckets = request(aw_url + "/api/0/buckets/")
    except (HTTPError, URLError, ValueError):
        buckets = {}
    window = next((key for key, value in buckets.items() if value.get("type") == "currentwindow"), None)
    if window is None:
        print("No aw-watcher-window bucket found — is ActivityWatch running?", file=sys.stderr)
        return
    afk = next((key for key, value in buckets.items() if value.get("type") == "afkstatus"), None)
    windows = observations(aw_url, window, start, end)
    away = []
    if afk:
        try:
            idle = observations(aw_url, afk, start, end)
        except (HTTPError, URLError, ValueError):
            idle = []
        for row in idle:
            if row["data"].get("status") == "afk":
                since = millis(row["timestamp"])
                away.append((since, since + round(float(row["duration"]) * 1000)))
    events = records(windows, away)
    if events:
        request(api_url + "/sync/activitywatch", token=token, payload={"device_name": device, "events": events},
                read_json=False)
    state.write_text(iso(end) + "\n")
    print(f"Pushed {len(events)} events through {iso(end)}")


if __name__ == "__main__":
    try:
        run(time.time_ns() // 1000_000)
    except (URLError, OSError, ValueError, KeyError, TypeError) as error:
        sys.exit(f"Sync failed ({type(error).__name__}): {error}")
