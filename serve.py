"""Local server for Ekraa. Sends COOP/COEP headers so the AI model can use multiple threads.
Run:  python serve.py   ->  http://localhost:8000"""
import http.server, socketserver, sys, os, time
LOG_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'sessions')
PUBLIC = {".", "index.html", "logo.svg", "logo.png", "manifest.webmanifest", "config.json", "sw.js", "css", "js", "data", "fonts", "models", "vendor"}

class H(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map,
                      ".mjs": "text/javascript", ".webmanifest": "application/manifest+json", ".js": "text/javascript", ".wasm": "application/wasm",
                      ".onnx": "application/octet-stream", ".json": "application/json", ".woff2": "font/woff2"}
    def __init__(self, *a, **k):
        super().__init__(*a, directory=os.path.dirname(os.path.abspath(__file__)), **k)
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
    def log_message(self, *a): pass

args = [a for a in sys.argv[1:] if not a.startswith('--')]
port = int(args[0]) if args else 8000
if '--tajweed' in sys.argv:  # also start the local AI tajweed helper (needs helper/.venv, see helper/server.py)
    import subprocess, os
    py = os.path.join(os.path.dirname(__file__), 'helper', '.venv', 'Scripts', 'python.exe')
    if os.path.exists(py):
        subprocess.Popen([py, os.path.join(os.path.dirname(__file__), 'helper', 'server.py')]); print('Starting AI tajweed helper on http://127.0.0.1:8765 (model loads in ~30 s)')
    else: print('helper/.venv not found - tajweed helper not started')
socketserver.ThreadingTCPServer.allow_reuse_address = True
with socketserver.ThreadingTCPServer(("127.0.0.1", port), H) as s:
    print(f"Ekraa running at http://localhost:{port}  (Ctrl+C to stop)")
    s.serve_forever()
