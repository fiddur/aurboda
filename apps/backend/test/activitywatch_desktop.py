"""Run real desktop agents against synthetic, time-clipping ActivityWatch and Aurboda endpoints."""
import datetime as dt
import json
import os
from pathlib import Path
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
        if self.path == "/redirect-target":
            self.server.redirected_requests += 1
            return self.reply({})
        if who == "Bearer server-token":
            self.server.leaks.append("Aurboda token on AW request")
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
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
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
        self.server.dense_read = False
        self.server.stored = []
        self.server.fail = False
        self.server.redirect = False
        self.server.redirected_requests = 0
        self.server.buckets = {BUCKET:("Laptop","currentwindow",[])}
        self.env = dict(os.environ, XDG_STATE_HOME=str(root), LOCALAPPDATA=str(root),
                        AURBODA_URL=self.url+"/api", AW_URL=self.url,DEVICE_NAME="Laptop",AURBODA_TOKEN="server-token")
        (self.base / "config.json").write_text(json.dumps({"url":self.url+"/api","token":"server-token","device_name":"Laptop"}))
        self.shell = sys.executable
        self.args = [str(AGENTS / "activitywatch-agent.py")]

    def agent(self, success=True):
        r = subprocess.run([self.shell,*self.args],capture_output=True,text=True,env=self.env,timeout=240)
        self.assertEqual(r.returncode==0,success,r.stdout+"\n"+r.stderr)
        self.assertEqual(self.server.leaks,[])
        return r.stdout+r.stderr

    def test_upload_rejects_redirect_before_saving_coverage(self):
        self.server.buckets[BUCKET][2].append(event(1, NOW, 10, app="Recent"))
        self.server.redirect = True
        self.agent(False)
        self.assertEqual(self.server.redirected_requests, 0)
        self.assertFalse((self.base / "coverage-v2.json").exists())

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
