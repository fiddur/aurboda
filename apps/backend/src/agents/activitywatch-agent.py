"""Scheduled desktop uploader. The shell installer embeds this file for offline runs."""
import datetime as dt
import fcntl
import hashlib
import ipaddress
import json
import os
import re
from pathlib import Path
import sys
import time
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

UTC = dt.timezone.utc
EPOCH = dt.datetime(1970, 1, 1, tzinfo=UTC)
# Query the complete first range with no lower bound. The integer bound is only
# used to bisect that range (the Rust store uses a signed nanosecond timestamp).
BEGIN = -9223372036854
PAGE = 500
RECENT_MS = 3600000
BATCH = 250


def millis(text):
    instant = dt.datetime.fromisoformat(text.replace("Z", "+00:00"))
    return (instant - EPOCH) // dt.timedelta(milliseconds=1)


def iso(ms):
    return (EPOCH + dt.timedelta(milliseconds=ms)).isoformat(timespec="milliseconds").replace("+00:00", "Z")


class NoRedirect(HTTPRedirectHandler):
    # Keep the upload token on the configured Aurboda server and the local key on ActivityWatch.
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class AccessDenied(Exception):
    pass


# Some web application firewalls reject the default Python-urllib agent.
USER_AGENT = "aurboda-activitywatch-agent"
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
    headers = {"Accept": "application/json", "User-Agent": USER_AGENT}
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
               "Content-Type": "application/json", "User-Agent": USER_AGENT}
    data = json.dumps(payload, allow_nan=False).encode()
    with AURBODA_OPENER.open(Request(url, data=data, headers=headers), timeout=30) as response:
        return json.load(response)


def read_coverage(path):
    if not path.exists():
        return {}
    try:
        state = json.loads(path.read_text())
    except (OSError, ValueError):
        state = None
    if isinstance(state, dict) and all(type(cursor) is int for cursor in state.values()):
        return state
    # Left in place: the next checkpoint replaces it atomically.
    print(f"Ignoring unreadable checkpoint file {path}; reading the history again", file=sys.stderr)
    return {}


class Upload:
    def __init__(self, aw_url, aw_key, api_url, device, token, folder):
        self.aw_url = aw_url.rstrip("/")
        self.aw_key = aw_key
        self.api_url = api_url.rstrip("/")
        self.device = device
        self.token = token
        identity = [self.aw_url, self.api_url, device, token]
        scope = hashlib.sha256(json.dumps(identity, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()
        self.path = folder / f"coverage-v2-{scope}.json"
        legacy = folder / "coverage-v2.json"
        if not self.path.exists() and legacy.exists():
            # The unscoped file is taken to belong to the first configuration that runs after the upgrade.
            legacy.replace(self.path)
        self.state = read_coverage(self.path)
        rewind = os.getenv("AW_SYNC_FROM")
        if rewind:
            if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z", rewind):
                raise ValueError("AW_SYNC_FROM must be a UTC timestamp in YYYY-MM-DDTHH:MM:SSZ format.")
            start = millis(rewind)
            self.state = {bucket: min(cursor, start) for bucket, cursor in self.state.items()}
        self.buckets = {}
        self.confirmed = 0

    def aw(self, path, **params):
        url = self.aw_url + "/api/0/" + path
        if params:
            url += "?" + urlencode(params)
        return read_aw(url, self.aw_key)

    def checkpoint(self, bucket, stop):
        self.state[bucket] = stop
        tmp = self.path.with_suffix(".tmp")
        tmp.write_text(json.dumps(self.state))
        tmp.replace(self.path)

    def pages(self, bucket, start, stop):
        path = "buckets/" + quote(bucket, safe="") + "/events"
        bounds = {"end": iso(stop)}
        if start != BEGIN:
            bounds["start"] = iso(start)
        events = self.aw(path, **bounds, limit=PAGE)
        if not isinstance(events, list):
            raise ValueError("ActivityWatch returned an invalid event page")
        if len(events) == PAGE:
            if stop - start > 1:
                mid = (stop + start) // 2
                yield from self.pages(bucket, start, mid)
                yield from self.pages(bucket, mid, stop)
                return
            # Equal timestamps cannot be paged by advancing a time cursor.
            # Omitting limit may default to a server cap, so request the count.
            count = self.aw(path + "/count", **bounds)
            events = self.aw(path, **bounds, limit=int(count) + 1)
            if len(events) != count:
                raise ValueError("ActivityWatch changed while reading a dense interval; retrying")
        rows = []
        for event in events:
            timestamp = millis(event["timestamp"])
            end = timestamp + round(float(event["duration"]) * 1000)
            # The AW range API clips events that cross its boundaries. Fetch the
            # original so a retry from a different boundary keeps the same key.
            if timestamp <= start or end >= stop:
                event = self.aw(path + "/" + str(int(event["id"])))
            rows.append(event)
        yield stop, rows

    def context(self, kind, host, start, stop):
        seen = {}
        for bucket, meta in self.buckets.items():
            if meta["type"] == kind and meta.get("hostname") == host:
                for _, rows in self.pages(bucket, start, stop):
                    for row in rows:
                        seen[bucket, row["id"]] = row
        return seen

    def records(self, bucket, rows):
        if not rows:
            return []
        host = self.buckets[bucket].get("hostname")
        timed = [(row, millis(row["timestamp"]), round(float(row["duration"]) * 1000)) for row in rows]
        low = min(start for _, start, _ in timed)
        high = max(start + length for _, start, length in timed)
        away = []
        for raw in self.context("afkstatus", host, low, high + 1).values():
            if raw["data"].get("status") == "afk":
                start = millis(raw["timestamp"])
                away.append((start, start + round(float(raw["duration"]) * 1000)))
        result = []
        for row, start, length in timed:
            app = row["data"].get("app")
            if not app or any(a <= start and start + length <= b for a, b in away):
                continue
            result.append({"timestamp": iso(start), "duration": row["duration"], "app": app,
                           "title": row["data"].get("title", "")})
        return result

    def send(self, events):
        for i in range(0, len(events), BATCH):
            part = events[i:i + BATCH]
            reply = post_aurboda(self.api_url + "/sync/activitywatch", self.token,
                                 {"device_name": self.device, "events": part})
            if not isinstance(reply, dict) or reply.get("success") is not True or reply.get("result", {}).get("status") != "success":
                raise ValueError("Aurboda did not acknowledge the upload")
            self.confirmed += len(part)

    def run(self, now):
        end = now - 300000
        recent = end - RECENT_MS
        try:
            listed = self.aw("buckets/")
        except (OSError, ValueError):
            listed = {}
        if not isinstance(listed, dict):
            listed = {}
        self.buckets = {k: v for k, v in listed.items() if "-synced-from-" not in k and isinstance(v, dict)}
        windows = sorted(k for k, v in self.buckets.items() if v.get("type") == "currentwindow")
        if not windows:
            print("No aw-watcher-window bucket found — is ActivityWatch running?", file=sys.stderr)
            return
        # Upload recent data on every run, even when years of history remain.
        for bucket in windows:
            for _, rows in self.pages(bucket, recent, end):
                self.send(self.records(bucket, rows))
        deadline = time.monotonic() + 75
        for bucket in windows:
            cursor = self.state.get(bucket, BEGIN)
            if cursor < recent:
                for stop, rows in self.pages(bucket, cursor, recent):
                    self.send(self.records(bucket, rows))
                    self.checkpoint(bucket, stop)
                    if time.monotonic() >= deadline:
                        print(f"Backfill through {iso(stop)} for {bucket}; acknowledged {self.confirmed} events this run")
                        return
            self.checkpoint(bucket, max(end, cursor))
        print(f"Up to date through {iso(end)}; acknowledged {self.confirmed} events this run")


def main():
    os.umask(0o077)
    aw_url = os.getenv("AW_URL", "http://localhost:5600")
    aw_key = read_key()
    if aw_key and not is_loopback(aw_url.rstrip("/")):
        sys.exit("A local ActivityWatch key requires a loopback ActivityWatch URL.")
    folder = Path(os.getenv("XDG_STATE_HOME") or Path.home() / ".local/state") / "aw-aurboda"
    folder.mkdir(parents=True, exist_ok=True)
    with (folder / "sync.lock").open("a") as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        upload = Upload(aw_url, aw_key,
                        os.environ["AURBODA_URL"], os.environ["DEVICE_NAME"], os.environ["AURBODA_TOKEN"],
                        folder)
        upload.run(time.time_ns() // 1000000)


if __name__ == "__main__":
    try:
        main()
    except AccessDenied:
        sys.exit("Local ActivityWatch access denied. Configure its local API key.")
    except HTTPError as error:
        sys.exit(f"Sync failed: HTTP {error.code}; next run will retry")
    except (URLError, OSError, ValueError, KeyError, TypeError) as error:
        sys.exit(f"Sync failed ({type(error).__name__}): {error}")
