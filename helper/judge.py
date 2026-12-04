"""The strict judge: what did the reciter actually say in one stretch of speech (between two pauses), and which words of
the text does it cover?  It does not rely on the live follower (which leans towards the correct text): the phonetic model
writes down the sounds it hears, and those are aligned here against the sounds each expected word should have."""
import re
from quran_transcript import Aya, quran_phonetizer

VOWELS = "َُِ"  # fatha damma kasra
DROP = re.compile("[ڇۜـ ]")  # qalqalah / saktah marks, tatweel, spaces


def norm(ph):
    """Letters and short vowels only: how long a sound was held (madd, ghunnah, doubled letters) is not a spelling mistake."""
    ph = DROP.sub("", ph).replace("ۥ", "و").replace("ۦ", "ي")  # small waw / ya (long u, i)
    return re.sub(r"(.)\1+", r"\1", ph)


_cache = {}


def norm_conf(raw, probs):
    """norm() of what was heard, keeping the model's confidence for every remaining character (the lowest of a merged run)."""
    out, conf = "", []
    for i, c in enumerate(raw):
        c = norm(c)
        if not c:
            continue
        p = float(probs[i]) if probs is not None and i < len(probs) else 1.0
        if out and out[-1] == c:
            conf[-1] = min(conf[-1], p)
        else:
            out += c
            conf.append(p)
    return out, conf


SURE = 0.9  # a difference the model heard with less confidence than this is shown as "check this", not as a mistake


def ayah_words(s, a, moshaf):
    """(reference sounds of the ayah, [end position of each word in them])"""
    key = (s, a, repr(moshaf))
    if key in _cache:
        return _cache[key]
    words = Aya(s, a).get().uthmani.split()
    full = norm(quran_phonetizer(" ".join(words), moshaf, remove_spaces=True).phonemes)
    ends = []
    for k in range(len(words) - 1):
        p = norm(quran_phonetizer(" ".join(words[: k + 1]), moshaf, remove_spaces=True).phonemes)
        e = min(len(p), len(full))
        if e < len(full) and full[e] in VOWELS:  # stopping drops the final vowel; in flowing recitation it belongs to this word
            e += 1
        ends.append(max(e, ends[-1] if ends else 0))
    ends.append(len(full))
    _cache[key] = (full, tuple(ends))
    return _cache[key]


def reference(s, a, w, moshaf, back=6, ahead=40):
    """Words around the expected position (ayah a, word w): sounds, per-character word number, word list, start of the position."""
    items = []  # (ayah, word index, sounds)
    first = max(1, a - 1)
    ay = first
    while True:
        try:
            Aya(s, ay).get()
        except Exception:  # past the last ayah of the surah
            break
        full, ends = ayah_words(s, ay, moshaf)
        st = 0
        for i, e in enumerate(ends):
            items.append((ay, i, full[st:e]))
            st = e
        if ay >= a and sum(1 for x in items if (x[0], x[1]) >= (a, w)) >= ahead:
            break
        ay += 1
    here = next((i for i, x in enumerate(items) if (x[0], x[1]) >= (a, w)), len(items) - 1)
    items = items[max(0, here - back): here + ahead]
    here = min(here, back)
    text, owner = "", []
    for i, (_, _, ph) in enumerate(items):
        text += ph
        owner += [i] * len(ph)
    p0 = sum(len(x[2]) for x in items[:here])
    return text, owner, items, p0


def align(heard, ref, p0):
    """Semi-global edit alignment: all of `heard` against some stretch of `ref`, preferably starting at p0."""
    n, m = len(heard), len(ref)
    D = [[0.0] * (m + 1) for _ in range(n + 1)]
    B = [[0] * (m + 1) for _ in range(n + 1)]
    for j in range(m + 1):
        D[0][j] = (j - p0) * 0.12 if j >= p0 else (p0 - j) * 0.08
    for i in range(1, n + 1):
        D[i][0] = D[0][0] + i
        B[i][0] = 1
        for j in range(1, m + 1):
            c = D[i - 1][j - 1] + (0 if heard[i - 1] == ref[j - 1] else 1)
            b = 0
            if D[i - 1][j] + 1 < c:
                c, b = D[i - 1][j] + 1, 1  # extra sound said
            if D[i][j - 1] + 1 < c:
                c, b = D[i][j - 1] + 1, 2  # expected sound missing
            D[i][j], B[i][j] = c, b
    j = min(range(m + 1), key=lambda k: D[n][k])
    cost, end = D[n][j], j
    ops, i = [], n
    while i > 0:
        b = B[i][j]
        if b == 0:
            ops.append((j - 1, ref[j - 1], heard[i - 1], i - 1))
            i, j = i - 1, j - 1
        elif b == 1:
            ops.append((j, "", heard[i - 1], i - 1))
            i -= 1
        else:
            ops.append((j - 1, ref[j - 1], "", i - 1))
            j -= 1
    ops.reverse()
    return ops, j, end, cost


ISTIADHA = "أَعُوذُ بِٱللَّهِ مِنَ ٱلشَّيْطَـٰنِ ٱلرَّجِيمِ"
HEAVY_LIGHT = {("ط", "ت"), ("ص", "س"), ("ض", "د"), ("ظ", "ذ"), ("ق", "ك")}  # a heavy letter that came out light


def strip_opening(heard, text, moshaf):
    """Remove a spoken opening (seeking refuge, bismillah) from the front of what was heard: it is not part of the ayat."""
    ref = norm(quran_phonetizer(text, moshaf, remove_spaces=True).phonemes)
    prev = list(range(len(heard) + 1))
    for i, c in enumerate(ref, 1):
        cur = [i]
        for j, h in enumerate(heard, 1):
            cur.append(min(prev[j - 1] + (c != h), prev[j] + 1, cur[j - 1] + 1))
        prev = cur
    j = min(range(len(prev)), key=lambda k: prev[k])
    return heard[j:] if prev[j] / len(ref) < 0.3 else heard


def judge(heard_raw, s, a, w, moshaf, probs=None):
    heard, conf = norm_conf(heard_raw, probs)
    if w == 0 or (a, w) == (1, 0):
        heard = strip_opening(heard, ISTIADHA, moshaf)
        if s not in (1, 9) and a == 1 and w == 0:
            heard = strip_opening(heard, Aya(1, 1).get().uthmani, moshaf)
    ref, owner, items, p0 = reference(s, a, w, moshaf)
    conf = conf[len(conf) - len(heard):]  # a stripped opening came off the front
    if len(heard) < 3 or not ref:
        return {"words": [], "next": None, "heard": heard_raw}
    ops, start, end, cost = align(heard, ref, p0)
    if end <= start or cost / max(len(heard), 1) > 0.65:  # noise or something else entirely: say nothing rather than guess
        return {"words": [], "next": None, "heard": heard_raw}
    n = len(heard)
    errs, said, covered, sure = {}, {}, {}, {}
    for pos, r, h, hi in ops:
        k = owner[min(max(pos, 0), len(owner) - 1)]
        if h:
            said[k] = said.get(k, "") + h
        if r:
            covered[k] = covered.get(k, 0) + 1
        if r == h:
            continue
        # what stopping and starting legitimately change: the last vowel before a pause, a hamza/vowel added when starting
        if hi >= n - 2 and (r in VOWELS or h in VOWELS) and (not h or not r):
            continue
        if hi <= 1 and not r and (h == "ء" or h in VOWELS):
            continue
        errs.setdefault(k, []).append((r, h))
        # how sure: of the sound heard instead, or, for a missing sound, of the sounds on both sides of the gap
        c = conf[hi] if h else min(conf[max(hi, 0):hi + 2] or [1.0])
        sure[k] = max(sure.get(k, 0.0), c)  # one clearly heard difference is enough to call it a mistake
    out = []
    first_k, last_k = owner[start], owner[end - 1]
    done_to = None
    for k in range(first_k, last_k + 1):
        ay, wi, ph = items[k]
        here_k = next((i for i, x in enumerate(items) if (x[0], x[1]) >= (a, w)), 0)
        if covered.get(k, 0) < max(1, 0.5 * len(ph)) and (k == last_k or (k == first_k and k < here_k)):
            continue  # only a sliver of an edge word is in this stretch: it belongs to the neighbouring one (never drop the word we are waiting for)
        bad = errs.get(k, [])
        soft = len(bad) == 1 and bad[0] in HEAVY_LIGHT
        out.append({"a": ay, "w": wi, "ok": not bad, "unsure": bool(bad) and sure.get(k, 1.0) < SURE, "conf": round(sure.get(k, 1.0), 2), "soft": soft, "letters": list(bad[0]) if soft else None, "expected": ph, "heard": said.get(k, ""), "n": len(bad)})
        done_to = k
    skipped = []
    here = next((i for i, x in enumerate(items) if (x[0], x[1]) >= (a, w)), 0)
    # words before the first one heard count as skipped only when what was heard starts cleanly on a later word
    # (its first two words both right), otherwise the start was probably just said unclearly
    anchor = [x for x in out[:2]]
    if first_k > here and first_k - here <= 12 and len(anchor) == 2 and all(x["ok"] for x in anchor) and cost / max(n, 1) < 0.25:
        skipped = [{"a": items[k][0], "w": items[k][1]} for k in range(here, first_k) if not (s == 1 and items[k][0] == 1)]  # al-Fatiha: its bismillah is optional
    nxt = None
    if done_to is not None:
        if done_to + 1 < len(items):
            nxt = {"a": items[done_to + 1][0], "w": items[done_to + 1][1]}
        else:
            nxt = {"a": items[done_to][0], "w": items[done_to][1] + 1}
    return {"words": out, "skipped": skipped, "next": nxt, "heard": heard_raw}
