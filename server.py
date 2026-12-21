"""A small web server for this computer only (127.0.0.1)."""
import argparse
import json
import os
import subprocess
import sys
import threading
import time
import urllib.request
import webbrowser
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from prayer import CAIRO, cairo_prayers
from sheet import Conflict, Sheet, SheetError

HERE = Path(__file__).resolve().parent
STATIC = HERE / "static"
TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
         ".css": "text/css; charset=utf-8", ".woff2": "font/woff2", ".svg": "image/svg+xml"}
CHROME = [r"%ProgramFiles%\Google\Chrome\Application\chrome.exe", r"%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe",
          r"%LocalAppData%\Google\Chrome\Application\chrome.exe"]


def settings():
    return json.loads((HERE / "config.json").read_text(encoding="utf-8"))


class Handler(BaseHTTPRequestHandler):
    sheet = None
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def reply(self, code, body, kind="application/json; charset=utf-8"):
        data = body if isinstance(body, bytes) else json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(data)

    def local(self):
        """Other websites open in the browser must not reach the marks."""
        port = self.server.server_address[1]
        hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}
        origin = self.headers.get("Origin")
        return self.headers.get("Host") in hosts and (origin is None or origin.split("://")[-1] in hosts)

    def state(self):
        today = datetime.now(CAIRO).date()
        return {**self.sheet.state(), "config": settings(), "prayers": cairo_prayers(today), "app": "exam-desk"}

    def do_GET(self):
        if not self.local():
            return self.reply(403, {"error": "This app only answers on this computer."})
        path = self.path.split("?")[0]
        if path == "/api/state":
            return self.reply(200, self.state())
        file = (STATIC / ("index.html" if path == "/" else path.lstrip("/"))).resolve()
        if STATIC in file.parents and file.is_file():
            return self.reply(200, file.read_bytes(), TYPES.get(file.suffix, "application/octet-stream"))
        self.reply(404, {"error": "Not found"})

    def do_POST(self):
        size = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(size) if size <= 1_000_000 else b""
        if not self.local() or self.headers.get("Content-Type") != "application/json":
            return self.reply(403, {"error": "This app only answers on this computer."})
        try:
            if self.path == "/api/mark":
                changes = json.loads(body)["changes"]
                if not isinstance(changes, list) or not all(isinstance(c, dict) for c in changes):
                    raise ValueError
                self.sheet.apply(changes)
                return self.reply(200, self.state())
            if self.path == "/api/open":
                open_file(self.sheet.path)
                return self.reply(200, {"ok": True})
        except Conflict as error:
            return self.reply(409, {"error": str(error)})
        except SheetError as error:
            return self.reply(400, {"error": str(error)})
        except (ValueError, KeyError, TypeError):
            return self.reply(400, {"error": "The page sent something the app could not read. Reload it."})
        except OSError as error:
            return self.reply(500, {"error": f"Could not write to the folder: {error.strerror}. The mark is not saved."})
        self.reply(404, {"error": "Not found"})


def open_file(path):
    if sys.platform == "win32":
        os.startfile(path)
    else:
        subprocess.Popen(["open" if sys.platform == "darwin" else "xdg-open", str(path)])


def open_browser(url):
    for path in CHROME if sys.platform == "win32" else []:
        path = os.path.expandvars(path)
        if os.path.exists(path):
            subprocess.Popen([path, url])
            return
    webbrowser.open(url)


def already_running(port):
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/state", timeout=2) as answer:
            return json.load(answer).get("app") == "exam-desk"
    except (OSError, ValueError):
        return False


class Server(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = os.name != "nt"  # on Windows this would let two copies share a port


def main():
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(errors="replace")  # folder names in Arabic must not stop the app
    config = settings()
    options = argparse.ArgumentParser(description="Automation project exam desk")
    options.add_argument("--sheet", default=str(HERE / config["file"]), help="Excel file to use")
    options.add_argument("--port", type=int, default=config["port"])
    options.add_argument("--no-browser", action="store_true")
    args = options.parse_args()
    url = f"http://127.0.0.1:{args.port}/"
    if already_running(args.port):
        print(f"The exam desk is already running at {url}")
        if not args.no_browser:
            open_browser(url)
        return
    if not Path(args.sheet).exists():
        sys.exit(f"Cannot find the Excel file: {args.sheet}")
    try:
        server = Server(("127.0.0.1", args.port), Handler)
    except OSError:
        sys.exit(f"Port {args.port} is used by another program. Change \"port\" in config.json and run this again.")
    try:
        sheet = Handler.sheet = Sheet(args.sheet)
        sheet.backup()
        sheet.prepare()
    except SheetError as error:
        sys.exit(str(error))
    except PermissionError:
        sys.exit("The Excel file is open. Close it once so the mark columns can be added, then run this again.")

    def keep_saving():
        while True:
            time.sleep(1)
            try:
                sheet.flush()
            except Exception as error:
                print(f"Still trying to save: {error}", file=sys.stderr)

    threading.Thread(target=keep_saving, daemon=True).start()
    print(f"Exam desk is running at {url}\nMarks go to: {sheet.path}\nKeep this window open. Press Ctrl+C to stop.")
    if not args.no_browser:
        open_browser(url)
    server.serve_forever()
