"""Run real desktop agents against synthetic, time-clipping ActivityWatch and Aurboda endpoints."""
import datetime as dt
import hashlib
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlsplit

AGENTS = Path(__file__).resolve().parents[1] / "src/agents"
NOW = int(time.time()) - 600
DAY = 86400
BUCKET = "aw-watcher-window_Laptop"
WEB = "aw-watcher-web-chrome_Laptop"
AFK = "aw-watcher-afk_Laptop"
KEY = "aw-local-key_123"
DENIED = "Local ActivityWatch access denied"
STOPPED = "is ActivityWatch running?"


def iso(second):
    return dt.datetime.fromtimestamp(second, dt.timezone.utc).isoformat(timespec="milliseconds")


def second(value):
    return dt.datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()


def event(index, start, duration, **data):
    return {"id": index, "timestamp": iso(start), "duration": duration, "data": data}


def closed_port():
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        return probe.getsockname()[1]


class Endpoints(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, body, code=200):
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        who = self.headers.get("Authorization")
        if self.path == "/redirect-target":
            self.server.redirected_requests += 1
            return self.reply({})
        if who == "Bearer server-token":
            self.server.leaks.append("Aurboda token on AW request")
        self.server.aw_auth.append(who)
        self.server.paths.append(unquote(self.path))
        if self.server.key and who != "Bearer " + self.server.key:
            return self.reply({"message": "unauthorized"}, 401)
        url = urlsplit(self.path)
        parts = unquote(url.path).strip("/").split("/")
        if parts == ["api", "0", "buckets"]:
            return self.reply({key: {"hostname": host, "type": kind} for key, (host, kind, _) in self.server.buckets.items()})
        rows = self.server.buckets[parts[3]][2]
        if len(parts) == 6 and parts[-1] != "count":
            return self.reply(next(row for row in rows if row["id"] == int(parts[-1])))
        params = parse_qs(url.query)
        lo = second(params["start"][0]) if "start" in params else -float("inf")
        hi = second(params["end"][0])
        result = []
        for row in rows:
            start = second(row["timestamp"])
            end = start + row["duration"]
            if (end > lo and start < hi) or (row["duration"] == 0 and lo <= start < hi):
                a,b = max(lo,start),min(hi,end)
                result.append(dict(row, timestamp=iso(a), duration=round(b-a,3)))
        if parts[-1] == "count":
            self.server.dense_read = True
            return self.reply(len(result))
        result.sort(key=lambda e:e["timestamp"], reverse=True)
        self.reply(result[:int(params.get("limit",["1000"])[0])])

    def do_POST(self):
        who = self.headers.get("Authorization")
        if who != "Bearer server-token":
            self.server.leaks.append("Wrong token on Aurboda request")
        body = self.rfile.read(int(self.headers["Content-Length"]))
        if KEY in str(self.headers) or KEY.encode() in body:
            self.server.leaks.append("Local ActivityWatch key on Aurboda request")
        data = json.loads(body)
        rows = data["events"]
        if self.server.redirect:
            self.send_response(302)
            self.send_header("Location", "/redirect-target")
            self.end_headers()
            return
        if self.server.fail:
            return self.reply({"success": True, "result":{"status":"error","records_stored":0}})
        self.server.stored.extend(rows)
        self.reply({"success": True,"result":{"status":"success","records_stored":len(rows)}})


class DesktopSync:
    def setUp(self):
        self.folder = tempfile.TemporaryDirectory()
        self.addCleanup(self.folder.cleanup)
        root = Path(self.folder.name)
        self.base = root / "aw-aurboda"
        self.base.mkdir()
        self.server = ThreadingHTTPServer(("127.0.0.1",0),Endpoints)
        self.addCleanup(self.server.server_close)
        thread = threading.Thread(target=self.server.serve_forever,daemon=True)
        thread.start()
        self.addCleanup(self.server.shutdown)
        self.url = f"http://127.0.0.1:{self.server.server_port}"
        self.server.leaks = []
        self.server.aw_auth = []
        self.server.paths = []
        self.server.key = None
        self.server.dense_read = False
        self.server.stored = []
        self.server.fail = False
        self.server.redirect = False
        self.server.redirected_requests = 0
        self.server.buckets = {BUCKET:("Laptop","currentwindow",[])}
        self.env = dict(os.environ, XDG_STATE_HOME=str(root), LOCALAPPDATA=str(root),
                        AURBODA_URL=self.url+"/api", AW_URL=self.url,DEVICE_NAME="Laptop",AURBODA_TOKEN="server-token",
                        AW_API_KEY_FILE=str(self.base / "aw-api-key"))
        self.env.pop("AW_BROWSER", None)
        (self.base / "config.json").write_text(json.dumps({"url":self.url+"/api","token":"server-token","device_name":"Laptop"}))
        identity = [self.url, self.url + "/api", "Laptop", "server-token"]
        scope = hashlib.sha256(json.dumps(identity, separators=(",", ":")).encode()).hexdigest()
        self.plain_coverage = self.base / f"coverage-v2-{scope}.json"
        self.browser_coverage = self.base / f"coverage-browser-v1-{scope}.json"
        self.coverage = self.plain_coverage

    def capture(self, on):
        if on:
            self.env["AW_BROWSER"] = "1"
        else:
            self.env.pop("AW_BROWSER", None)
        config = self.base / "config.json"
        settings = {k: v for k, v in json.loads(config.read_text()).items() if k != "browser"}
        config.write_text(json.dumps(dict(settings, **({"browser": True} if on else {}))))
        self.coverage = self.browser_coverage if on else self.plain_coverage

    def agent(self, success=True):
        r = subprocess.run(self.command(),capture_output=True,text=True,env=self.env,timeout=240)
        self.assertEqual(r.returncode==0,success,r.stdout+"\n"+r.stderr)
        self.assertEqual(self.server.leaks,[])
        return r.stdout+r.stderr

    def agent_until_done(self):
        # The runner stops after its per-run budget; a slower interpreter needs more runs.
        for _ in range(10):
            if "Backfill through" not in self.agent():
                return
        self.fail("backfill did not finish in ten runs")

    def stored(self):
        return {(r["app"],iso(second(r["timestamp"])),r["duration"]) for r in self.server.stored}

    def test_upload_rejects_redirect_before_saving_coverage(self):
        self.server.buckets[BUCKET][2].append(event(1, NOW, 10, app="Recent"))
        self.server.redirect = True
        self.agent(False)
        self.assertEqual(self.server.redirected_requests, 0)
        self.assertFalse(self.coverage.exists())

    def browser_content(self):
        start = NOW - 7200
        self.server.buckets[BUCKET][2].extend([
            event(1,start,600,app="Google Chrome",url="https://native.example/start?q=secret",title="Browser"),
            event(2,NOW,1,app="Editor",title="Notes"),
            event(3,start + 620,3,app="Idle"),
            event(5,NOW - 5,1,app="google-chrome",title="Document [::1]?param=secret-v6"),
            event(6,NOW - 3,1,app="google-chrome",title="u:secret-lan@nas/path"),
            event(4,start+120,1,app="Chrome",title="Private window",url="https://native.example/"),
            event(7,NOW - 7,1,app="Editor",title="fiddur@laptop:~/src/aurboda"),
            event(8,NOW - 8,1,app="Editor",title="Inbox - first.last@example.com - Mail"),
            event(9,NOW - 9,1,app="Editor",title="notes.md#section"),
        ])
        addresses = [
            "homeassistant:8123/lovelace?token=secret#fragment",
            "u:secret@localhost:8080?token=secret",
            "u:secret@nas/private",
            "u:secret@nas",
            "u:secret@lan.example",
            "nas/admin?token=secret",
            "nas?token=secret",
            "lan.example:9443/admin#secret",
            "192.168.1.23:8080?token=secret",
            "[fd00::1]:8123/path?token=secret",
            "[::1]?token=secret",
        ]
        for index, address in enumerate(addresses, start=10):
            self.server.buckets[BUCKET][2].append(
                event(index, NOW - 100 - index, 1, app="google-chrome", title=f"Dashboard · {address}")
            )
        self.server.buckets[BUCKET][2].append(
            event(30, NOW - 130, 1, app="Editor", title="Open/Save · Why?")
        )
        self.server.buckets[BUCKET][2].append(
            event(31, NOW - 131, 1, app="Editor", title="C#11 reference")
        )
        self.server.buckets[WEB] = ("Laptop","web.tab.current",[
            event(1,start+10,100,url="https://u:pw@public.example/path?secret=yes#fragment",title="localhost:8080?param=secret-local",audible=True,tab_group="Work"),
            event(2,start+110,40,url="https://private.example/x",title="Private",incognito=True),
        ])
        self.server.buckets[WEB+"Other"] = ("Other","web.tab.current",[event(1,start+1,500,url="https://other.example/")])
        self.server.buckets[AFK] = ("Laptop","afkstatus",[event(1,start+610,35,status="afk")])
        return addresses

    def test_browser_and_ack(self):
        self.capture(True)
        addresses = self.browser_content()
        self.server.fail=True
        self.agent(False)
        self.assertFalse(self.coverage.exists())
        self.server.fail=False
        self.agent()
        names = {e["app"] for e in self.server.stored}
        self.assertEqual(names,{"Google Chrome","Chrome","Editor","google-chrome"})
        private = next(e for e in self.server.stored if e["app"]=="Chrome")
        self.assertEqual(private["browser_segments"],[])
        self.assertEqual(private["title"],"")
        browser = next(e for e in self.server.stored if e["app"]=="Google Chrome")
        self.assertCountEqual(
            [r["title"] for r in self.server.stored if r["app"] == "Editor"],
            ["Notes", "Open/Save · Why?", "C#11 reference", "fiddur@laptop:~/src/aurboda",
             "Inbox - first.last@example.com - Mail", "notes.md#section"],
        )
        self.assertEqual([r["title"] for r in self.server.stored if r["app"] == "google-chrome"],
                         [""] * (len(addresses) + 2))
        self.assertEqual(browser["duration"],600)
        self.assertEqual(browser["title"],"")
        segments = browser["browser_segments"]
        self.assertEqual([(s["hostname"],s["offset_sec"],s["duration_sec"]) for s in segments],
                         [("native.example",0,10),("public.example",10,100),("native.example",150,450)])
        self.assertEqual(segments[1]["path"],"/path")
        self.assertTrue(segments[1]["audible"])
        self.assertEqual(segments[1]["tab_group"],"Work")
        for secret in ["private.example", "other.example", "secret", "fragment", "u:pw"]:
            self.assertNotIn(secret,json.dumps(self.server.stored))

    def test_capture_off_sends_titles_as_reported(self):
        self.browser_content()
        self.agent()
        expected = [(r["data"]["app"], r["data"].get("title", "")) for r in self.server.buckets[BUCKET][2]
                    if r["data"]["app"] != "Idle"]
        self.assertCountEqual([(r["app"], r["title"]) for r in self.server.stored], expected)
        self.assertFalse(any("browser_segments" in r for r in self.server.stored))
        self.assertFalse(any(WEB in path for path in self.server.paths))
        self.assertTrue(self.plain_coverage.exists())
        self.assertFalse(self.browser_coverage.exists())

    def test_backfill_equal_timestamps_and_clipped_edges(self):
        # Enough events for the old 10,000 limit and a single unsplittable millisecond.
        start = NOW - 2*DAY
        rows = [event(i,start+i,0.25,app="Editor") for i in range(10001)]
        rows += [event(12000+i,start+15000,0,app=f"Equal{i}") for i in range(501)]
        rows.append(event(14000,start-1,18000,app="Long-lived"))
        rows.append(event(15000,NOW,10,app="Recent"))
        self.server.buckets[BUCKET] = ("Laptop","currentwindow",rows)
        self.agent_until_done()
        expected = {(r["data"]["app"],r["timestamp"],r["duration"]) for r in rows}
        actual = self.stored()
        self.assertEqual(len(expected),len(actual))
        self.assertTrue(expected == actual)
        self.assertTrue(self.server.dense_read)
        self.assertEqual(self.server.stored[0]["app"],"Recent")

    def test_upgrade_backfills_from_the_beginning(self):
        now = int(time.time())
        legacy = now - 5400
        stamp = dt.datetime.fromtimestamp(legacy, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ") + "\n"
        (self.base / "last_sync").write_text(stamp)
        self.server.buckets[BUCKET][2].extend([
            event(1, legacy - 3000, 100, app="Before"),
            event(2, legacy - 50, 100, app="Straddle"),
            event(3, legacy + 600, 60, app="After"),
            event(4, now - 1200, 60, app="Recent"),
        ])
        self.agent_until_done()
        self.assertEqual(self.stored(), {("Before", iso(legacy - 3000), 100), ("Straddle", iso(legacy - 50), 100),
                                         ("After", iso(legacy + 600), 60), ("Recent", iso(now - 1200), 60)})
        self.assertEqual(len(self.server.stored), 4)
        self.assertEqual((self.base / "last_sync").read_text(), stamp)
        self.assertTrue(self.coverage.exists())

    def test_upgrade_adopts_the_unscoped_checkpoint_once(self):
        now = int(time.time())
        legacy = now - 5400
        unscoped = self.base / "coverage-v2.json"
        unscoped.write_text(json.dumps({BUCKET: legacy * 1000}))
        self.server.buckets[BUCKET][2].extend([
            event(1, legacy - 3000, 100, app="Before"),
            event(2, legacy + 600, 60, app="After"),
            event(3, now - 1200, 60, app="Recent"),
        ])
        self.agent_until_done()
        resumed = {("After", iso(legacy + 600), 60), ("Recent", iso(now - 1200), 60)}
        self.assertEqual(self.stored(), resumed)
        self.assertEqual(len(self.server.stored), 2)
        self.assertFalse(unscoped.exists())
        self.assertTrue(self.coverage.exists())
        self.server.stored.clear()
        self.env["DEVICE_NAME"] = "Other"
        config = self.base / "config.json"
        config.write_text(json.dumps(dict(json.loads(config.read_text()), device_name="Other")))
        self.agent_until_done()
        self.assertEqual(self.stored(), resumed | {("Before", iso(legacy - 3000), 100)})

    def test_browser_upgrade_replays_history_and_preserves_old_checkpoints(self):
        self.capture(True)
        now = int(time.time())
        legacy = now - 5400
        old_files = [self.base / "coverage-v2.json", self.base / "coverage-browser-v1.json", self.plain_coverage]
        checkpoint = json.dumps({BUCKET: legacy * 1000})
        for path in old_files:
            path.write_text(checkpoint)
        self.server.buckets[BUCKET][2].extend([
            event(1, legacy - 3000, 100, app="Before"),
            event(2, legacy + 600, 60, app="After"),
            event(3, now - 1200, 60, app="Recent"),
        ])
        self.agent_until_done()
        expected = {("Before", iso(legacy - 3000), 100), ("After", iso(legacy + 600), 60),
                    ("Recent", iso(now - 1200), 60)}
        self.assertEqual(self.stored(), expected)
        self.assertTrue(self.coverage.exists())
        for path in old_files:
            self.assertEqual(path.read_text(), checkpoint)

    def test_switching_capture_off_resumes_the_earlier_checkpoint(self):
        now = int(time.time())
        legacy = now - 5400
        self.plain_coverage.write_text(json.dumps({BUCKET: legacy * 1000}))
        self.server.buckets[BUCKET][2].extend([
            event(1, legacy - 3000, 100, app="Before"),
            event(2, legacy + 600, 60, app="After"),
            event(3, now - 1200, 60, app="Recent"),
        ])
        self.capture(True)
        self.agent_until_done()
        self.assertEqual({app for app, _, _ in self.stored()}, {"Before", "After", "Recent"})
        self.server.stored.clear()
        self.capture(False)
        self.agent_until_done()
        self.assertEqual(self.stored(), {("After", iso(legacy + 600), 60), ("Recent", iso(now - 1200), 60)})
        self.assertTrue(self.plain_coverage.exists())
        self.assertTrue(self.browser_coverage.exists())

    def test_rewind_respects_earlier_coverage_and_replays_old_data(self):
        old = NOW - 2 * DAY
        self.server.buckets[BUCKET][2].append(event(1, old, 10, app="Old"))
        self.agent()
        self.server.stored.clear()
        self.agent()
        self.assertEqual(self.stored(), set())
        self.env["AW_SYNC_FROM"] = dt.datetime.fromtimestamp(old - 10, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        self.agent()
        self.assertEqual(self.stored(), {("Old", iso(old), 10)})

    def test_unreadable_checkpoint_reads_the_history_again(self):
        old = NOW - 2 * DAY
        self.server.buckets[BUCKET][2].append(event(1, old, 10, app="Old"))
        for garbage in ("{not json", json.dumps({BUCKET: "yesterday"})):
            with self.subTest(garbage=garbage):
                self.server.stored.clear()
                self.coverage.write_text(garbage)
                self.assertIn(self.coverage.name, self.agent())
                self.assertEqual(self.stored(), {("Old", iso(old), 10)})
                self.assertIs(type(json.loads(self.coverage.read_text())[BUCKET]), int)

    def test_changed_device_backfills_its_own_history(self):
        old = NOW - 2 * DAY
        self.server.buckets[BUCKET][2].append(event(1, old, 10, app="Old"))
        self.agent()
        self.server.stored.clear()
        self.env["DEVICE_NAME"] = "Other"
        config = self.base / "config.json"
        config.write_text(json.dumps(dict(json.loads(config.read_text()), device_name="Other")))
        self.agent()
        self.assertEqual(self.stored(), {("Old", iso(old), 10)})
        self.assertEqual(len(list(self.base.glob("coverage-v2-*.json"))), 2)

    def assert_skipped_quietly(self, output):
        self.assertIn(STOPPED, output)
        self.assertFalse(self.coverage.exists())
        self.assertEqual(self.server.stored, [])

    def test_stopped_activitywatch_is_not_an_error(self):
        self.env["AW_URL"] = f"http://127.0.0.1:{closed_port()}"
        self.assert_skipped_quietly(self.agent())

    def test_no_local_window_bucket_is_not_an_error(self):
        self.server.buckets = {AFK: ("Laptop", "afkstatus", []),
                               "aw-watcher-window_Desk-synced-from-Desk": ("Desk", "currentwindow", [])}
        self.assert_skipped_quietly(self.agent())

    def test_local_key_goes_to_every_activitywatch_read(self):
        now = int(time.time())
        self.server.key = KEY
        self.write_key(KEY)
        self.server.buckets[BUCKET][2].extend([
            event(1, now - 7200, 60, app="Old"),
            event(2, now - 3900 - 30, 60, app="Edge"),
            event(3, now - 1200, 60, app="Recent"),
        ])
        self.server.buckets[AFK] = ("Laptop", "afkstatus", [event(9, now - 1300, 30, status="afk")])
        self.agent_until_done()
        self.assertEqual({r["app"] for r in self.server.stored}, {"Old", "Edge", "Recent"})
        self.assertTrue(self.server.aw_auth)
        self.assertEqual(set(self.server.aw_auth), {"Bearer " + KEY})

    def test_missing_key_is_access_denied(self):
        self.server.key = KEY
        self.server.buckets[BUCKET][2].append(event(1, NOW, 10, app="Recent"))
        output = self.agent(False)
        self.assertIn(DENIED, " ".join(output.split()))
        self.assertFalse(self.coverage.exists())
        self.assertEqual(self.server.stored, [])

    def test_unacknowledged_upload_keeps_the_checkpoint(self):
        now = int(time.time())
        saved = json.dumps({BUCKET: (now - 3 * 3600) * 1000})
        self.coverage.write_text(saved)
        self.server.buckets[BUCKET][2].append(event(1, now - 2 * 3600, 60, app="Old"))
        self.server.fail = True
        self.agent(False)
        self.assertEqual(self.coverage.read_text(), saved)
        self.assertEqual(self.server.stored, [])


class PythonAgent(DesktopSync, unittest.TestCase):
    def command(self):
        return [sys.executable, str(AGENTS / "activitywatch-agent.py")]

    def test_shell_runner_uses_saved_destination_with_explicit_token(self):
        config = self.base / "env"
        config.write_text(f"AURBODA_URL={self.url}/api/\nAURBODA_TOKEN=old-token\nDEVICE_NAME=Laptop\n")
        runner = (AGENTS / "activitywatch-agent.sh").read_text().replace(
            "__AW_PYTHON_SOURCE__", (AGENTS / "activitywatch-agent.py").read_text())
        env = dict(self.env, AW_AURBODA_ENV=str(config))
        del env["AURBODA_URL"], env["DEVICE_NAME"]
        self.server.buckets[BUCKET][2].append(event(1, NOW, 10, app="Recent"))
        result = subprocess.run(["bash"], input=runner, capture_output=True, text=True, env=env)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertTrue(self.coverage.exists())
        self.assertEqual(self.server.leaks, [])
        del env["AURBODA_TOKEN"]
        env["AURBODA_URL"] = self.url + "/other"
        result = subprocess.run(["bash"], input=runner, capture_output=True, text=True, env=env)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("explicit AURBODA_TOKEN", result.stderr)

    def write_key(self, key):
        (self.base / "aw-api-key").write_text(key + "\n")


@unittest.skipUnless(shutil.which("pwsh"), "pwsh is not installed")
class PowerShellAgent(DesktopSync, unittest.TestCase):
    def command(self):
        return ["pwsh", "-NoProfile", "-NonInteractive", "-File", str(AGENTS / "activitywatch-agent.ps1")]

    def write_key(self, key):
        script = ("[pscredential]::new('ActivityWatch', (ConvertTo-SecureString $env:AW_TEST_KEY -AsPlainText -Force))"
                  " | Export-Clixml -LiteralPath $env:AW_TEST_KEY_PATH")
        env = dict(self.env, AW_TEST_KEY=key, AW_TEST_KEY_PATH=str(self.base / "aw-key.xml"))
        subprocess.run(["pwsh", "-NoProfile", "-NonInteractive", "-Command", script], env=env, check=True, timeout=120)


if __name__ == "__main__":
    unittest.main()
