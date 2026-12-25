"""Ekraa desktop launcher: starts the local server (and the AI tajweed helper if installed) and opens the app in its own window.
Build:  python -m PyInstaller --noconfirm ekraa.spec"""
import http.server, socketserver, sys, os, threading, subprocess, urllib.request, shutil, time

PORT = 8000
LOG_DIR = os.path.join(os.environ.get("LOCALAPPDATA", "."), "Ekraa", "sessions")  # text-only recordings of recitation sessions (for debugging the tracker)
URL = f"http://127.0.0.1:{PORT}/"
PUBLIC = {".", "index.html", "logo.svg", "logo.png", "manifest.webmanifest", "config.json", "sw.js", "css", "js", "data", "fonts", "models", "vendor"}
FROZEN = getattr(sys, "frozen", False)
RES = getattr(sys, "_MEIPASS", os.path.dirname(os.path.abspath(__file__)))  # where index.html, js/, models/ ... live
EXE_DIR = os.path.dirname(sys.executable) if FROZEN else RES


class H(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      ".mjs": "text/javascript", ".webmanifest": "application/manifest+json", ".js": "text/javascript", ".wasm": "application/wasm",
                      ".onnx": "application/octet-stream", ".json": "application/json", ".woff2": "font/woff2"}

    def __init__(self, *a, **k):
        super().__init__(*a, directory=RES, **k)

    def parse_request(self):
        """Answer only to our own local names: a web site that points its own domain at 127.0.0.1 (DNS rebinding) is refused."""
        if not super().parse_request():
            return False
        port = self.server.server_address[1]
        if self.headers.get("Host", "") not in (f"localhost:{port}", f"127.0.0.1:{port}"):
            self.send_error(403)
            return False
        return True

    def send_head(self):
        """Serve the app's own files and nothing else (the project folder also holds recordings, the helper and .git)."""
        parts = os.path.relpath(self.translate_path(self.path), self.directory).replace(os.sep, "/").split("/")
        if parts[0] not in PUBLIC or any(x.startswith(".") and x != "." for x in parts):
            self.send_error(404)
            return None
        return super().send_head()

    def list_directory(self, path):
        self.send_error(404)
        return None

    def end_headers(self):
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "credentialless")
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def do_POST(self):
        """Local debugging recordings only (they stay on this PC): /__log?id=N (text) and /__audio?id=N (16 kHz WAV)."""
        path, _, query = self.path.partition("?")
        kinds = {"/__log": (".json", 8_000_000, 30), "/__audio": (".wav", 40_000_000, 20)}  # extension, size limit, how many to keep
        if path not in kinds or self.headers.get("Origin", "") not in ("", f"http://127.0.0.1:{self.server.server_address[1]}", f"http://localhost:{self.server.server_address[1]}"):
            self.send_error(404); return
        ext, limit, keep = kinds[path]
        n = int(self.headers.get("Content-Length", 0))
        if n <= 0 or n > limit:
            self.send_error(413); return
        body = self.rfile.read(n)
        sid = "".join(c for c in query.partition("id=")[2] if c.isdigit())[:20] or str(int(time.time() * 1000))
        try:
            os.makedirs(LOG_DIR, exist_ok=True)
            with open(os.path.join(LOG_DIR, sid + ext), "wb") as f:
                f.write(body)
            files = sorted((x for x in os.listdir(LOG_DIR) if x.endswith(ext)), key=lambda x: os.path.getmtime(os.path.join(LOG_DIR, x)))
            for old in files[:-keep]:
                os.remove(os.path.join(LOG_DIR, old))
        except OSError as e:
            self.send_error(500, str(e)); return
        self.send_response(204); self.end_headers()

    def log_message(self, *a):
        pass


def start_server():
    socketserver.ThreadingTCPServer.allow_reuse_address = True
    try:
        srv = socketserver.ThreadingTCPServer(("127.0.0.1", PORT), H)
    except OSError:
        return None  # already running (another Ekraa window): just open it
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv


def helper_up():
    try:
        urllib.request.urlopen("http://127.0.0.1:8765/status", timeout=1).read()
        return True
    except Exception:
        return False


def start_helper():
    """The optional AI tajweed teacher (needs the helper folder with its .venv; see helper/server.py)."""
    if helper_up():
        return None
    # the small judge is built into this app: run it in-process (no separate Python needed)
    if os.path.exists(os.path.join(RES, "models", "judge", "judge.int8.onnx")):
        try:
            os.environ["EKRAA_JUDGE_DIR"] = os.path.join(RES, "models", "judge")
            sys.path.insert(0, os.path.join(RES, "helper"))
            import server as judge_server
            threading.Thread(target=judge_server.serve, daemon=True).start()
            return None
        except Exception:  # fall back to a helper folder with its own Python; keep the reason for troubleshooting
            import traceback
            try:
                d = os.path.join(os.environ.get("LOCALAPPDATA", EXE_DIR), "Ekraa"); os.makedirs(d, exist_ok=True)
                open(os.path.join(d, "judge-error.txt"), "w", encoding="utf-8").write(traceback.format_exc())
            except OSError:
                pass
    # only the folder you name or the app's own: what lies there gets started, and other accounts on this PC can write to most other places
    cands = [os.environ.get("TARTEEL_HELPER", ""), os.path.join(EXE_DIR, "helper")]
    for d in cands:
        py = os.path.join(d, ".venv", "Scripts", "python.exe") if d else ""
        if py and os.path.exists(py) and os.path.exists(os.path.join(d, "server.py")):
            return subprocess.Popen([py, os.path.join(d, "server.py")], cwd=d, creationflags=0x08000000)  # CREATE_NO_WINDOW
    return None


def find_browser():
    pf = [os.environ.get("ProgramFiles(x86)", ""), os.environ.get("ProgramFiles", ""), os.environ.get("LOCALAPPDATA", "")]
    rel = [r"Microsoft\Edge\Application\msedge.exe", r"Google\Chrome\Application\chrome.exe"]
    for r in rel:
        for p in pf:
            f = os.path.join(p, r) if p else ""
            if f and os.path.exists(f):
                return f
    return shutil.which("msedge") or shutil.which("chrome")


def main():
    srv = start_server()
    helper = start_helper()
    base = os.environ.get("LOCALAPPDATA", EXE_DIR)
    data, old = os.path.join(base, "Ekraa"), os.path.join(base, "Tarteel")
    if os.path.isdir(old) and not os.path.exists(data):
        try: os.rename(old, data)  # keep progress saved under the app's previous name
        except OSError: data = old
    try:
        import webview  # own window (Windows WebView2), so it pins to the taskbar / desktop as its own app
        webview.create_window("Ekraa", URL, width=520, height=920, min_size=(380, 620), background_color="#0f1a16")
        webview.start(storage_path=os.path.join(data, "webview"), private_mode=False)
    except Exception:
        exe = find_browser()  # fallback: the browser's app mode
        if exe:
            subprocess.Popen([exe, f"--app={URL}", f"--user-data-dir={os.path.join(data, 'profile')}", "--window-size=520,920", "--no-first-run"]).wait()
        else:
            import webbrowser
            webbrowser.open(URL)
            while True:
                time.sleep(3600)
    if helper:  # the venv python is only a launcher: stop its whole process tree, or the old judge keeps running
        subprocess.run(["taskkill", "/T", "/F", "/PID", str(helper.pid)], creationflags=0x08000000, capture_output=True)


if __name__ == "__main__":
    main()
