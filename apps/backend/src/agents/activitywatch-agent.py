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


def browser_family(value):
    binary = str(value).lower().replace("\\", "/").rsplit("/", 1)[-1]
    binary = re.sub(r"(\.app|\.exe)$", "", binary)
    name = re.sub(r"[^a-z0-9]", "", binary)
    families = {
        "chrome": ("chrome", "googlechrome", "googlechromestable", "comgooglechrome"),
        "chromium": ("chromium", "chromiumbrowser", "orgchromiumchromium"),
        "firefox": ("firefox", "firefoxesr", "firefoxdeveloperedition", "orgmozillafirefox"),
        "edge": ("edge", "msedge", "microsoftedge", "microsoftedgestable", "commicrosoftedgemac"),
        "brave": ("brave", "bravebrowser", "combravebrowser"),
        "safari": ("safari", "comapplesafari"),
        "opera": ("opera", "comoperasoftwareopera"),
        "vivaldi": ("vivaldi", "vivaldistable", "comvivaldivivaldi"),
        "arc": ("arc", "companythebrowserbrowser"),
        "zen": ("zen", "zenbrowser"),
    }
    return next((family for family, aliases in families.items() if name in aliases), None)


def clean_text(value):
    if not isinstance(value, str):
        return ""
    # A browser can use its full URL as the window/tab title. Keep that text
    # out of the fallback title as well as the structured browser fields.
    if re.search(
        r"://|www\.|[^\s]*[./][^\s]*[?#@]|[^\s/@]+@[^\s/@]+[/#?]|"
        r"[^\s/:@]+:[^\s/@]*@(?:\[[^\]\s/]+\]|[\w.-]+)|"
        r"\b[\w-]+\?[^\s=]+=\S*|"
        r"(?:\blocalhost|\b[\w-]+:\d+|\[[0-9a-f:.]+(?:%[\w.~-]+)?\](?::\d+)?)[?#]\S",
        value,
        re.I,
    ):
        return ""
    return value


def site(data):
    try:
        parts = urlsplit(data.get("url") or "")
        if parts.scheme.lower() not in ("http", "https") or not parts.hostname:
            return None
        # Reject malformed ports/hostnames before emitting either field.
        _ = parts.port
        host = parts.hostname.lower().rstrip(".").encode("idna").decode("ascii")
        if not re.fullmatch(r"[a-z0-9.\[\]:_-]{1,255}", host):
            return None
        path = parts.path or "/"
        if "\\" in path or not path.startswith("/"):
            return None
        path = quote(path, safe="/%:@!$&'()*+,;=-._~")
        return {"hostname": host, **({"path": path} if len(path) <= 8192 else {})}
    except (ValueError, UnicodeError, TypeError, AttributeError):
        return None


def tab_fields(data):
    fields = site(data)
    if not fields:
        return None
    for key in ("title", "tab_group", "tab_group_color"):
        val = clean_text(data.get(key))
        if val:
            fields[key] = val
    if isinstance(data.get("audible"), bool):
        fields["audible"] = data["audible"]
    return fields


def browser_context(record, native, start, length, tabs):
    if browser_family(record["app"]) or site(native):
        record["title"] = clean_text(record["title"])
    if native.get("incognito") is True:
        record["title"] = ""
        record["browser_segments"] = []
        return
    family = browser_family(record["app"])
    hits = [tab for tab in tabs if family and tab[2] == family and tab[0] < start + length and tab[1] > start]
    if any(data.get("incognito") is True for _, _, _, _, data in hits):
        record["title"] = ""
        record["browser_segments"] = []
    bounds = sorted({start, start + length} | {max(start, lo) for lo, _, _, _, _ in hits}
                    | {min(start + length, hi) for _, hi, _, _, _ in hits})
    fallback = site(native)
    segments = []
    for left, right in zip(bounds, bounds[1:]):
        active = [t for t in hits if t[0] <= left < t[1]]
        if any(t[4].get("incognito") is True for t in active):
            continue
        if active:
            chosen = max(active, key=lambda t: (t[0], t[3]))
            # An extension's private/internal page or invalid URL takes
            # precedence over a potentially stale native URL.
            fields = tab_fields(chosen[4])
        else:
            fields = dict(fallback) if fallback else None
            if fields and record["title"]:
                fields["title"] = record["title"]
        if fields and right > left:
            if segments and segments[-1][1] == left and segments[-1][2] == fields:
                segments[-1] = (segments[-1][0], right, fields)
            else:
                segments.append((left, right, fields))
    if segments:
        record["browser_segments"] = [
            dict(fields, offset_sec=(a - start) / 1000, duration_sec=(b - a) / 1000)
            for a, b, fields in segments
        ]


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
    def __init__(self, aw_url, aw_key, api_url, device, token, folder, browser=False):
        self.aw_url = aw_url.rstrip("/")
        self.aw_key = aw_key
        self.api_url = api_url.rstrip("/")
        self.device = device
        self.token = token
        self.browser = browser
        identity = [self.aw_url, self.api_url, device, token]
        scope = hashlib.sha256(json.dumps(identity, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()
        if browser:
            self.path = folder / f"coverage-browser-v1-{scope}.json"
        else:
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
        tabs = []
        if self.browser and host and host.lower() != "unknown" and any(browser_family(e["data"].get("app")) for e in rows):
            for (bucket_id, event_id), raw in self.context("web.tab.current", host, low, high + 1).items():
                label = bucket_id.split("_", 1)[0]
                family = browser_family(raw["data"].get("browser") or re.sub(r"^aw-watcher-web-", "", label))
                if family:
                    start = millis(raw["timestamp"])
                    end = start + round(float(raw["duration"]) * 1000)
                    tabs.append((start, end, family, (bucket_id, event_id), raw["data"]))
        result = []
        for row, start, length in timed:
            app = row["data"].get("app")
            if not app or any(a <= start and start + length <= b for a, b in away):
                continue
            record = {"timestamp": iso(start), "duration": row["duration"], "app": app,
                      "title": row["data"].get("title", "")}
            if self.browser:
                browser_context(record, row["data"], start, int(float(row["duration"]) * 1000 + 1e-8), tabs)
            result.append(record)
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
                        folder, os.getenv("AW_BROWSER") == "1")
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
