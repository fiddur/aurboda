"""Run real desktop agents against synthetic, time-clipping ActivityWatch and Aurboda endpoints."""
import datetime as dt
import json
import os
from pathlib import Path
import shutil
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


def iso(second):
    return dt.datetime.fromtimestamp(second, dt.timezone.utc).isoformat(timespec="milliseconds")


def second(value):
    return dt.datetime.fromisoformat(value.replace("Z", "+00:00")).timestamp()


def event(index, start, duration, **data):
    return {"id": index, "timestamp": iso(start), "duration": duration, "data": data}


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
        if who == "Bearer server-token":
            self.server.leaks.append("Aurboda token on AW request")
        if self.server.aw_key and who != "Bearer local-key":
            return self.reply({}, 401)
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
        if who != "Bearer " + self.server.expected_token:
            self.server.leaks.append("Wrong token on Aurboda request")
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        rows = data["events"]
        if self.server.fail:
            return self.reply({"success": True, "result":{"status":"error","records_stored":0}})
        self.server.stored.extend(rows)
        self.reply({"success": True,"result":{"status":"success","records_stored":len(rows)}})


class LauncherSettings(unittest.TestCase):
    def test_inherited_token_uses_installed_destination(self):
        template = (AGENTS / "activitywatch.sh").read_text()
        launcher = template.split("<<'AGENT_EOF'\n", 1)[1].split("\nAGENT_EOF", 1)[0]
        probe = 'import os; print(os.environ["AURBODA_URL"], os.environ["DEVICE_NAME"], os.environ["AURBODA_TOKEN"])'
        launcher = launcher.replace("__AW_PYTHON_SOURCE__", probe)
        with tempfile.TemporaryDirectory() as folder:
            settings = Path(folder) / "env"
            settings.write_text('AURBODA_URL="https://installed.example/api"\nDEVICE_NAME="Laptop"\nAURBODA_TOKEN="saved"\n')
            env = {"PATH": os.environ["PATH"], "AW_AURBODA_ENV": str(settings), "AURBODA_TOKEN": "rotated"}
            run = subprocess.run(["bash"], input=launcher, env=env, text=True, capture_output=True, check=True)
            self.assertEqual(run.stdout.strip(), "https://installed.example/api Laptop rotated")
            settings.unlink()
            run = subprocess.run(["bash"], input=launcher, env=env, text=True, capture_output=True)
            self.assertNotEqual(run.returncode, 0)
            self.assertIn("AURBODA_URL is required", run.stderr)


class DesktopSync(unittest.TestCase):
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
        self.server.aw_key = False
        self.server.dense_read = False
        self.server.stored = []
        self.server.expected_token = "server-token"
        self.server.fail = False
        self.server.buckets = {BUCKET:("Laptop","currentwindow",[])}
        self.env = dict(os.environ, XDG_STATE_HOME=str(root), LOCALAPPDATA=str(root),
                        AURBODA_URL=self.url+"/api", AW_URL=self.url,DEVICE_NAME="Laptop",AURBODA_TOKEN="server-token",
                        AW_API_KEY_FILE=str(self.base / "aw-key"))
        (self.base / "config.json").write_text(json.dumps({"url":self.url+"/api","token":"server-token","device_name":"Laptop"}))
        self.shell = sys.executable
        self.args = [str(AGENTS / "activitywatch-agent.py")]

    def agent(self, success=True):
        r = subprocess.run([self.shell,*self.args],capture_output=True,text=True,env=self.env,timeout=240)
        self.assertEqual(r.returncode==0,success,r.stdout+"\n"+r.stderr)
        self.assertEqual(self.server.leaks,[])
        return r.stdout+r.stderr

    def browser_fixture(self):
        start = NOW - 7200
        self.server.buckets[BUCKET][2].extend([
            event(1,start,600,app="Google Chrome",url="https://native.example/start?q=secret",title="Browser"),
            event(2,NOW,1,app="Editor",title="Notes"),
            event(3,start + 620,3,app="Idle"),
            event(5,NOW - 5,1,app="Editor",title="Document [::1]?param=secret-v6"),
            event(6,NOW - 3,1,app="Editor",title="u:secret-lan@nas/path"),
            event(4,start+120,1,app="Chrome",title="Private window",url="https://native.example/"),
        ])
        self.server.buckets[WEB] = ("Laptop","web.tab.current",[
            event(1,start+10,100,url="https://u:pw@public.example/path?secret=yes#fragment",title="localhost:8080?param=secret-local",audible=True,tab_group="Work"),
            event(2,start+110,40,url="https://private.example/x",title="Private",incognito=True),
        ])
        self.server.buckets[WEB+"Other"] = ("Other","web.tab.current",[event(1,start+1,500,url="https://other.example/")])
        self.server.buckets[AFK] = ("Laptop","afkstatus",[event(1,start+610,35,status="afk")])
        self.server.fail=True
        self.agent(False)
        self.assertEqual(list(self.base.glob("coverage-browser-v1*.json")), [])
        self.server.fail=False
        self.agent()
        names = {e["app"] for e in self.server.stored}
        self.assertEqual(names,{"Google Chrome","Chrome","Editor"})
        private = next(e for e in self.server.stored if e["app"]=="Chrome")
        self.assertEqual(private["browser_segments"],[])
        self.assertEqual(private["title"],"")
        browser = next(e for e in self.server.stored if e["app"]=="Google Chrome")
        self.assertEqual({r["title"] for r in self.server.stored if r["app"] == "Editor"}, {"", "Notes"})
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

    def test_unix_browser_and_ack(self):
        self.server.aw_key=True
        self.assertIn("Local ActivityWatch access denied", self.agent(False))
        (self.base/"aw-key").write_text("local-key\n")
        self.browser_fixture()

    @unittest.skipUnless(shutil.which("pwsh"),"PowerShell unavailable")
    def test_windows_browser_and_ack(self):
        self.shell = shutil.which("pwsh")
        self.args = ["-NoProfile","-NonInteractive","-File",str(AGENTS/"activitywatch-agent.ps1")]
        self.browser_fixture()

    def check_checkpoint_scope(self):
        self.server.buckets[BUCKET][2].append(event(1, NOW - 2*DAY, 300, app="Editor"))
        (self.base / "coverage-browser-v1.json").write_text(json.dumps({BUCKET: NOW * 1000}))
        first_token = "server-token"
        second_token = "replacement-token"
        for device, token, expected in [
            ("Laptop", first_token, 1), ("Laptop", first_token, 0),
            ("Laptop", second_token, 1), ("Desktop", second_token, 1), ("Laptop", first_token, 0),
        ]:
            with self.subTest(device=device, expected=expected):
                self.env.update(DEVICE_NAME=device, AURBODA_TOKEN=token)
                (self.base / "config.json").write_text(json.dumps({
                    "url": self.env["AURBODA_URL"], "token": token, "device_name": device,
                }))
                self.server.expected_token = token
                self.server.stored.clear()
                self.agent()
                self.assertEqual([row["app"] for row in self.server.stored], ["Editor"] * expected)
        self.assertEqual(len(list(self.base.glob("coverage-browser-v1-*.json"))), 3)

    def test_unix_checkpoint_scope(self):
        self.check_checkpoint_scope()

    @unittest.skipUnless(shutil.which("pwsh"), "PowerShell unavailable")
    def test_windows_checkpoint_scope(self):
        self.shell = shutil.which("pwsh")
        self.args = ["-NoProfile", "-NonInteractive", "-File", str(AGENTS / "activitywatch-agent.ps1")]
        self.check_checkpoint_scope()

    def test_backfill_equal_timestamps_and_clipped_edges(self):
        # Enough events for the old 10,000 limit and a single unsplittable millisecond.
        start = NOW - 2*DAY
        rows = [event(i,start+i,0.25,app="Editor") for i in range(10001)]
        rows += [event(12000+i,start+15000,0,app=f"Equal{i}") for i in range(501)]
        rows.append(event(14000,start-1,18000,app="Long-lived"))
        rows.append(event(15000,NOW,10,app="Recent"))
        self.server.buckets[BUCKET] = ("Laptop","currentwindow",rows)
        self.agent()
        expected = {(r["data"]["app"],r["timestamp"],r["duration"]) for r in rows}
        actual = {(r["app"],iso(second(r["timestamp"])),r["duration"]) for r in self.server.stored}
        self.assertEqual(len(expected),len(actual))
        self.assertTrue(expected == actual)
        self.assertTrue(self.server.dense_read)
        self.assertEqual(self.server.stored[0]["app"],"Recent")


if __name__ == "__main__":
    unittest.main()
