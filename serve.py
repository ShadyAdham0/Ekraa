"""Local server for Ekraa. Sends COOP/COEP headers so the AI model can use multiple threads.
Run:  python serve.py   ->  http://localhost:8000"""
import http.server, socketserver, sys, os, time
EXTRA_HOSTS = set()  # the computer's own network address in --phone mode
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
        if self.headers.get("Host", "") not in (f"localhost:{port}", f"127.0.0.1:{port}", *EXTRA_HOSTS):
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
        subprocess.Popen([py, os.path.join(os.path.dirname(__file__), 'helper', 'server.py')]); print('Starting AI tajweed helper on http://127.0.0.1:8765 (its model loads when the check is first used)')
    else: print('helper/.venv not found - tajweed helper not started')


def lan_ip():
    import socket
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as u:
        u.connect(("192.0.2.1", 9))  # no packet is sent; this only picks the network card used for the local network
        return u.getsockname()[0]


def dev_cert(ip):
    """A self-signed certificate for testing on a phone over Wi-Fi (the microphone needs HTTPS). Kept next to the
    recordings, never in the project; the phone shows a warning once because no authority signed it."""
    import datetime, ipaddress
    from cryptography import x509
    from cryptography.x509.oid import NameOID
    from cryptography.hazmat.primitives import hashes, serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    d = os.path.join(os.environ.get("LOCALAPPDATA", os.path.expanduser("~")), "Ekraa", "devcert")
    os.makedirs(d, exist_ok=True)
    crt, key = os.path.join(d, ip + ".crt"), os.path.join(d, ip + ".key")
    if not os.path.exists(crt):
        k = ec.generate_private_key(ec.SECP256R1())
        name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Ekraa test " + ip)])
        now = datetime.datetime.now(datetime.timezone.utc)
        c = (x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(k.public_key())
             .serial_number(x509.random_serial_number()).not_valid_before(now - datetime.timedelta(days=1))
             .not_valid_after(now + datetime.timedelta(days=90))
             .add_extension(x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address(ip)), x509.DNSName("localhost")]), critical=False)
             .sign(k, hashes.SHA256()))
        open(key, "wb").write(k.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
        open(crt, "wb").write(c.public_bytes(serialization.Encoding.PEM))
    return crt, key


socketserver.ThreadingTCPServer.allow_reuse_address = True
if '--phone' in sys.argv:  # test on a phone on the same Wi-Fi:  python serve.py --phone   (HTTPS, port 8443)
    import ssl
    ip = lan_ip(); port = int(args[0]) if args else 8443
    EXTRA_HOSTS.add(f"{ip}:{port}")
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); ctx.load_cert_chain(*dev_cert(ip))
    class TLS(H):  # the TLS handshake happens in each connection's own thread, with a time limit:
        def setup(self):  # a browser's idle "preconnect" must not block everyone else
            self.request.settimeout(15)
            self.request = ctx.wrap_socket(self.request, server_side=True)
            super().setup()

    class Server(socketserver.ThreadingTCPServer):
        daemon_threads = True
        def handle_error(self, request, client_address):  # aborted handshakes (the certificate warning) are normal here
            pass

    with Server((ip, port), TLS) as s:
        print(f"On your phone (same Wi-Fi) open:  https://{ip}:{port}   (Ctrl+C to stop)")
        s.serve_forever()
else:
    with socketserver.ThreadingTCPServer(("127.0.0.1", port), H) as s:
        print(f"Ekraa running at http://localhost:{port}  (Ctrl+C to stop)")
        s.serve_forever()
