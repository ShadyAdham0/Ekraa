"""Ekraa tajweed helper: runs the Muaalem model (obadx/muaalem-model-v3_2, MIT) locally and compares a recitation
against the reference phonetic script of the ayah.  Audio never leaves this computer.

    helper\\.venv\\Scripts\\python.exe helper\\server.py        ->  http://127.0.0.1:8765

AI advisory (required by the Quran Muaalem licence): this teacher is an AI model that may make mistakes. It is for
assistance only and must not be relied upon. It is not a replacement for a proficient, authorized teacher, because the
Quran is only received through oral transmission (mushafahah).
"""
import json, os, sys, time, threading
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs
import numpy as np
import diff_match_patch as dmp
from quran_transcript import Aya, quran_phonetizer, MoshafAttributes
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import judge as strict
try:  # the small int8 ONNX judge (no PyTorch); the full model is only used when it is missing
    import lite
    LITE = os.path.exists(os.path.join(lite.DIR, "judge.int8.onnx")) and not os.environ.get("EKRAA_FULL_MODEL")
except ImportError:
    LITE = False
segment_groups = None  # comes with the full model (see load_model: PyTorch is loaded only when the model is needed)


class _Out:  # same shape as the full model's output, phonemes only
    def __init__(self, ph):
        self.phonemes, self.sifat = ph, []


class LiteModel:
    def __init__(self):
        self.j = lite.Judge()

    def __call__(self, waves, refs, sampling_rate=16000):
        return [_Out(self.j.phonemes(w)) for w in waves]

# Local use (default): only this computer, only the Ekraa app.  Online use: EKRAA_PUBLIC=1 plus EKRAA_ORIGINS (see deploy/README.md).
PUBLIC = os.environ.get("EKRAA_PUBLIC") == "1"
PORT = int(os.environ.get("PORT") or os.environ.get("TARTEEL_HELPER_PORT") or 8765)
ALLOWED = {"http://localhost:8000", "http://127.0.0.1:8000"}
ALLOWED |= {o.strip().rstrip("/") for o in (os.environ.get("EKRAA_ORIGINS", "") + "," + os.environ.get("EKRAA_TEST_ORIGIN", "")).split(",") if o.strip()}
KEY = os.environ.get("EKRAA_KEY", "")            # optional shared key the app sends as X-Ekraa-Key (keeps casual callers out)
MAX_SECONDS = float(os.environ.get("EKRAA_MAX_SECONDS", 30))   # longest audio one request may send
PER_MINUTE = int(os.environ.get("EKRAA_PER_MINUTE", 90))       # requests per minute from one address
QUEUE = threading.BoundedSemaphore(int(os.environ.get("EKRAA_QUEUE", 6)))  # requests waiting for the model at once
TRUST_PROXY = os.environ.get("EKRAA_TRUST_PROXY") == "1"        # behind the host's HTTPS proxy: read the caller from X-Forwarded-For
_hits, _hits_lock = {}, threading.Lock()


def too_many(ip):
    now = time.time()
    with _hits_lock:
        q = [t for t in _hits.get(ip, []) if now - t < 60]
        q.append(now)
        _hits[ip] = q
        if len(_hits) > 5000:  # forget idle callers
            for k in [k for k, v in _hits.items() if now - v[-1] > 60]:
                del _hits[k]
        return len(q) > PER_MINUTE
MADD = set("اۦۥ")      # prolongation letters in the phonetic script
GHUNNA = set("نم")
VOWELS = {"َ": "fatha", "ُ": "damma", "ِ": "kasra"}
SIFAT_LABEL = {
    "qalqla": ("moqalqal", "Qalqalah (echo)"),
    "ghonna": ("maghnoon", "Ghunnah (nasal sound)"),
    "tafkheem_or_taqeeq": (None, "Heavy / light letter (tafkhim / tarqiq)"),
    "tikraar": ("mokarar", "Tikrar of ر"),
    "safeer": ("safeer", "Safeer (whistling)"),
    "itbaq": (None, "Ithbaq (covering)"),
}

state = {"model": None, "device": "cpu", "ready": False, "error": None, "loading": False}
lock = threading.Lock()


def load_model():
    global segment_groups
    state["loading"] = True
    try:
        try:
            from quran_muaalem.explain import segment_groups
        except ImportError:
            pass
        if LITE:
            t0 = time.time()
            state["model"], state["device"], state["ready"] = LiteModel(), "cpu (int8)", True
            print(f"small model ready in {time.time() - t0:.1f}s", flush=True)
            return
        import torch
        from quran_muaalem import Muaalem
        dev = "cuda" if torch.cuda.is_available() else "cpu"
        torch.set_num_threads(max(1, (os.cpu_count() or 4) // 2))  # leave cores for the live follower, which runs while this judges
        t0 = time.time()
        # float32 on CPU (the model was trained in bf16; fp32 is accurate and fast enough per ayah)
        state["model"] = Muaalem(device=dev, dtype=torch.float32 if dev == "cpu" else torch.float16)
        state["device"] = dev
        state["ready"] = True
        print(f"model ready on {dev} in {time.time() - t0:.1f}s", flush=True)
    except Exception as e:  # noqa
        state["error"] = repr(e)
        print("model failed:", e, flush=True)
    finally:
        state["loading"] = False


def idle(): return not (state["ready"] or state["loading"] or state["error"])


def wake():
    """Loads the model the first time it is asked for: it is large (611 MB), and most sessions never use it."""
    with lock:
        if idle():
            state["loading"] = True
            threading.Thread(target=load_model, daemon=True).start()


def moshaf_from(q):
    g = lambda k, d: int(q.get(k, [d])[0])
    return MoshafAttributes(rewaya="hafs", madd_monfasel_len=g("monfasel", 4), madd_mottasel_len=g("mottasel", 4),
                            madd_mottasel_waqf=g("mottasel", 4), madd_aared_len=g("aared", 4))


LETTER_TIPS = {
    "ص": "Saad is a heavy letter: raise the back of the tongue and keep a whistling sound.",
    "س": "Seen is light and thin, with a whistling sound.",
    "ض": "Daad comes from the side of the tongue and is heavy.",
    "د": "Daal is light, from the tongue tip touching the gums.",
    "ط": "Taa (heavy) is made with a strong, deep tongue and no breath.",
    "ت": "Taa (light) is thin and from the tongue tip.",
    "ظ": "Dhaa is heavy: tongue tip between the teeth.",
    "ذ": "Dhaal is light: tongue tip between the teeth.",
    "ز": "Zay is light with a whistling sound.",
    "ث": "Thaa is soft, tongue tip between the teeth, no voice.",
    "ق": "Qaaf comes from the very back of the tongue (deep) and is heavy.",
    "ك": "Kaaf is lighter and further forward than qaaf.",
    "ع": "Ayn comes from the middle of the throat.",
    "ء": "Hamza is a clean stop from the deepest part of the throat.",
    "ح": "Haa comes from the middle of the throat with a soft breath.",
    "ه": "Haa comes from the deepest part of the throat.",
    "خ": "Khaa comes from the top of the throat.",
    "غ": "Ghayn comes from the top of the throat (voiced).",
}
VOWEL_NAME = {"َ": "fatha (a)", "ُ": "damma (u)", "ِ": "kasra (i)"}
SIFA_TEXT = {
    "mofakham": "heavy (full-mouthed)", "moraqaq": "light (thin)", "low_mofakham": "slightly heavy",
    "moqalqal": "with qalqalah (echo)", "not_moqalqal": "without qalqalah",
    "maghnoon": "with ghunnah (nasal)", "not_maghnoon": "without ghunnah",
    "mokarar": "trilled", "not_mokarar": "not trilled", "safeer": "whistling", "no_safeer": "not whistling",
    "motbaq": "covered (itbaq)", "monfateh": "open",
}


def run_len(text, i, ch):
    a = i
    while a > 0 and text[a - 1] == ch: a -= 1
    b = i
    while b < len(text) and text[b] == ch: b += 1
    return b - a


def describe(refp, heard, ref_t, heard_t, start, same_word):
    """Plain-language description of one phoneme difference -> (kind, tag, message, tip)."""
    big = max(len(ref_t), len(heard_t))
    if not same_word or big > 6:
        return "unclear", "Not clear", "This part was not clear enough to judge. Recite it again, slowly and closer to the microphone.", ""
    if ref_t and not heard_t:
        c = ref_t[0]
        if len(set(ref_t)) == 1 and c in MADD:
            exp = run_len(refp, start, c); got = max(exp - len(ref_t), 0)
            return "madd_short", "Madd too short", f"Hold this elongation for {exp} counts. It sounded like about {got}.", "Count the beats with your finger: each count is about one second at a slow pace."
        if len(set(ref_t)) == 1 and c in GHUNNA:
            exp = run_len(refp, start, c); got = max(exp - len(ref_t), 0)
            return "ghunna_short", "Ghunnah too short", f"Hold the nasal sound (ghunnah) for about {exp} counts. It sounded like about {got}.", "Let the sound ring through the nose."
        if all(x in VOWELS for x in ref_t):
            return "vowel", "Vowel missing", f"A short vowel was not pronounced: {', '.join(VOWEL_NAME[x] for x in ref_t)}.", ""
        return "missing", "Sound missed", "A sound in this word was skipped. Pronounce every letter clearly.", ""
    if heard_t and not ref_t:
        c = heard_t[0]
        if len(set(heard_t)) == 1 and c in MADD:
            return "madd_long", "Madd too long", "This elongation was held longer than the rule needs. Keep it to the correct number of counts.", ""
        if len(set(heard_t)) == 1 and c in GHUNNA:
            return "ghunna_long", "Ghunnah too long", "The nasal sound was held longer than needed (about 2 counts).", ""
        return "extra", "Extra sound", "An extra sound was added in this word.", ""
    rl = [c for c in ref_t if c not in VOWELS and c != "ـ"]; hl = [c for c in heard_t if c not in VOWELS and c != "ـ"]
    if len(rl) == 1 and len(hl) == 1 and rl != hl:
        return "letter", "Letter", f"It sounded like «{hl[0]}» instead of «{rl[0]}».", LETTER_TIPS.get(rl[0], "")
    rv = [VOWEL_NAME[c] for c in ref_t if c in VOWELS]; hv = [VOWEL_NAME[c] for c in heard_t if c in VOWELS]
    if rl == hl and rv != hv:
        return "vowel", "Vowel", f"Expected {', '.join(rv) or 'no vowel'}, but it sounded like {', '.join(hv) or 'no vowel'}.", ""
    return "unclear", "Not clear", "This part sounded different from the standard reading but the model is not sure why. Try it again.", ""


def analyze(s, a, wave, q):
    aya = Aya(s, a).get()
    moshaf = moshaf_from(q)
    text, w0 = aya.uthmani, 0
    if "w0" in q:  # judge only words w0..w1 of the ayah (the app counts n words); fall back to the whole ayah if the counts differ
        words = text.split()
        if len(words) == int(q["n"][0]):
            w0 = int(q["w0"][0]); text = " ".join(words[w0:int(q["w1"][0]) + 1])
    ref_sp = quran_phonetizer(text, moshaf, remove_spaces=False)   # keeps word boundaries
    ref = quran_phonetizer(text, moshaf, remove_spaces=True)       # what the model compares against
    with lock:
        out = state["model"]([wave], [ref], sampling_rate=16000)[0]
    heard, refp = out.phonemes.text, ref.phonemes
    word_of, w = [], 0
    for ch in ref_sp.phonemes:
        if ch == " ": w += 1
        else: word_of.append(w)
    nwords = w + 1
    d = dmp.diff_match_patch(); diffs = d.diff_main(refp, heard); d.diff_cleanupSemantic(diffs)
    issues, rp, i = [], 0, 0
    while i < len(diffs):
        op, data = diffs[i]
        if op == 0: rp += len(data); i += 1; continue
        ref_t = heard_t = ""; start = rp
        while i < len(diffs) and diffs[i][0] != 0:
            if diffs[i][0] == -1: ref_t += diffs[i][1]; rp += len(diffs[i][1])
            else: heard_t += diffs[i][1]
            i += 1
        w0 = word_of[min(start, len(word_of) - 1)] if word_of else 0
        w1 = word_of[min(max(rp - 1, start), len(word_of) - 1)] if word_of else 0
        kind, tag, msg, tip = describe(refp, heard, ref_t, heard_t, min(start, max(len(refp) - 1, 0)), w0 == w1)
        issues.append({"kind": kind, "tag": tag, "word": w0, "msg": msg, "tip": tip, "pos": start, "ref_len": len(ref_t)})
    # sounds leaking in at the very edges of the clip (tail of the previous ayah, start of the next) are not errors
    issues = [x for x in issues if not (x["kind"] in ("extra", "ghunna_long", "madd_long", "unclear") and (x["pos"] == 0 or x["pos"] >= len(refp) - 1) and x["ref_len"] <= 1)
              and not (x["kind"] == "ghunna_short" and x["pos"] + x["ref_len"] >= len(refp))]
    # characteristic (sifat) checks, only when the phoneme string matched exactly (otherwise groups are misaligned)
    if heard == refp and out.sifat and segment_groups:
        try:
            exp_chunks = [x.phonemes for x in ref.sifat]; groups = [x.phonemes_group for x in out.sifat]
            pairs = segment_groups(ref_groups=exp_chunks, groups=groups, diffs=diffs)
            starts, c = [], 0
            for ch in exp_chunks: starts.append(c); c += len(ch)
            for g in pairs:
                if g.get_tag() != "exact" or g.ref_idx is None or g.out_idx is None: continue
                got, exp = out.sifat[g.out_idx], ref.sifat[g.ref_idx]
                for key, (_, label) in SIFAT_LABEL.items():
                    u = getattr(got, key); e = getattr(exp, key)
                    if u is None or e is None or u.prob < 0.85 or u.text == e: continue
                    letter = next((ch for ch in g.ref if ch not in VOWELS and ch not in MADD and ch != "ـ"), g.ref[:1])
                    tag = {"qalqla": "Qalqalah", "ghonna": "Ghunnah", "tafkheem_or_taqeeq": "Heavy / light"}.get(key, label)
                    issues.append({"kind": key, "tag": tag, "word": word_of[min(starts[g.ref_idx], len(word_of) - 1)],
                                   "msg": f"The letter «{letter}» should be {SIFA_TEXT.get(e, e)}, but it sounded {SIFA_TEXT.get(u.text, u.text)}.",
                                   "tip": LETTER_TIPS.get(letter, ""), "pos": starts[g.ref_idx], "ref_len": 1})
        except Exception:
            pass
    issues.sort(key=lambda x: x["pos"])
    n_real = len([x for x in issues if x["kind"] != "unclear"])
    # if most of the ayah did not match, the audio was probably unclear / cut: say so once instead of listing noise
    mismatch = sum(max(x["ref_len"], 1) for x in issues if x["kind"] in ("unclear", "missing", "extra", "letter", "vowel")) / max(len(refp), 1)
    unclear_ayah = mismatch > (0.55 if "w0" in q else 0.45)  # short pieces: one wrong word is already a large share
    score = max(0.0, 1.0 - sum(max(x["ref_len"], 1) for x in issues if x["kind"] in ("missing", "extra", "letter", "vowel", "madd_short", "madd_long", "ghunna_short", "ghunna_long", "unclear")) / max(len(refp), 1))
    return {"s": s, "a": a, "w0": w0, "words": nwords, "issues": [] if unclear_ayah else [{**x, "word": x["word"] + w0} for x in issues], "unclear": unclear_ayah, "score": round(score, 3), "real": n_real}


class H(BaseHTTPRequestHandler):
    def _cors(self):
        o = self.headers.get("Origin", "")
        if o in ALLOWED:
            self.send_header("Access-Control-Allow-Origin", o)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Headers", "content-type, x-ekraa-key")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Private-Network", "true")

    def _json(self, code, obj):
        b = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code); self._cors()
        self.send_header("Content-Type", "application/json; charset=utf-8"); self.send_header("Content-Length", str(len(b)))
        self.end_headers(); self.wfile.write(b)

    def parse_request(self):
        """Answer only to our own local names: a web site that points its own domain at 127.0.0.1 (DNS rebinding) is refused."""
        if not super().parse_request():
            return False
        if PUBLIC:  # online, the host's proxy decides which names reach us
            return True
        port = self.server.server_address[1]
        if self.headers.get("Host", "") not in (f"localhost:{port}", f"127.0.0.1:{port}"):
            self.send_error(403)
            return False
        return True

    def do_OPTIONS(self):
        self.send_response(204); self._cors(); self.end_headers()

    def _status(self):
        self._json(200, {"ok": True, "ready": state["ready"], "idle": idle(), "loading": state["loading"], "device": state["device"], "error": state["error"], "model": "obadx/muaalem-model-v3_2" + (" (int8 ONNX)" if LITE else "")})

    def do_GET(self):
        if urlparse(self.path).path == "/status":
            return self._status()
        self._json(404, {"error": "not found"})

    def do_POST(self):
        origin = self.headers.get("Origin")
        if origin is not None and origin not in ALLOWED:  # browsers always send it across sites: only the app may use the judge
            return self._json(403, {"error": "not allowed"})
        if PUBLIC and origin is None:  # online, only browsers running the app (they always send Origin)
            return self._json(403, {"error": "not allowed"})
        if KEY and self.headers.get("X-Ekraa-Key", "") != KEY:
            return self._json(403, {"error": "not allowed"})
        ip = (self.headers.get("X-Forwarded-For", "").split(",")[0].strip() if TRUST_PROXY else "") or self.client_address[0]
        if PUBLIC and too_many(ip):
            return self._json(429, {"error": "too many requests, slow down"})
        u = urlparse(self.path); q = parse_qs(u.query)
        if u.path == "/load":
            wake(); return self._status()
        if u.path not in ("/analyze", "/judge"): return self._json(404, {"error": "not found"})
        if not state["ready"]: return self._json(503, {"error": "model still loading"})
        try:
            n = int(self.headers.get("Content-Length", 0))
            limit = 16000 * 4 * (MAX_SECONDS if PUBLIC else 90)
            if n <= 0 or n > limit: return self._json(400, {"error": f"audio must be up to {int(limit / 64000)} s of 16 kHz float32"})
            s, a, w = int(q["s"][0]), int(q["a"][0]), int(q.get("w", ["0"])[0])
            if not (1 <= s <= 114 and 1 <= a <= 286 and 0 <= w <= 200):
                return self._json(400, {"error": "bad position"})
            wave = np.frombuffer(self.rfile.read(n), dtype="<f4").copy()
            if not np.isfinite(wave).all():
                return self._json(400, {"error": "bad audio"})
        except (ValueError, KeyError, IndexError):
            return self._json(400, {"error": "bad request"})
        if not QUEUE.acquire(blocking=False):
            return self._json(503, {"error": "busy, try again"})
        try:
            if u.path == "/judge":
                moshaf = moshaf_from(q)
                ref = quran_phonetizer(Aya(s, a).get().uthmani, moshaf, remove_spaces=True)
                with lock:
                    said = state["model"]([wave], [ref], sampling_rate=16000)[0].phonemes
                r = strict.judge(said.text, s, a, w, moshaf, said.probs)
            else:
                r = analyze(s, a, wave, q)
            self._json(200, r)
        except Exception as e:  # noqa
            print("request failed:", repr(e), flush=True)
            self._json(500, {"error": "could not check this audio" if PUBLIC else repr(e)})
        finally:
            QUEUE.release()

    def log_message(self, *a): pass


def serve():
    if PUBLIC:  # on this computer the app asks for it (POST /load)
        wake()
    srv = ThreadingHTTPServer(("0.0.0.0" if PUBLIC else "127.0.0.1", PORT), H)
    print(f"Tajweed helper on http://127.0.0.1:{PORT} ({'loading model...' if PUBLIC else 'the model loads when it is first needed'})", flush=True)
    srv.serve_forever()


if __name__ == "__main__":
    try: serve()
    except KeyboardInterrupt: pass
