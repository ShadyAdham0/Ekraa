"""Reference sounds of every ayah for the spelling judge (js/judge.js) -> data/phonemes.json  (run with helper\\.venv\\Scripts\\python.exe)
Per ayah: the normalised phoneme string (letters and short vowels, held sounds collapsed), where each word ends in it, how the
ayah sounds when it is read on into the next one without a stop, and how its words sound when the reciter stops between them.
The madd lengths do not matter here: held sounds are collapsed, as in helper/judge.py."""
import json, os, sys, time
from multiprocessing import Pool
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
sys.path.insert(0, os.path.join(ROOT, "helper"))
from quran_transcript import Aya, MoshafAttributes, quran_phonetizer
import judge as J

m = MoshafAttributes(rewaya="hafs", madd_monfasel_len=4, madd_mottasel_len=4, madd_mottasel_waqf=4, madd_aared_len=4)
sounds = lambda text: J.norm(quran_phonetizer(text, m, remove_spaces=True).phonemes)
TANWIN = "\u064b\u064c\u064d\u08f0\u08f1\u08f2"  # an, un, in, and how some texts write them where the n melts into the next word


def text(s, a):
    try:
        return " ".join(Aya(s, a).get().uthmani.split())
    except Exception:  # past the last ayah of the surah
        return None


def edge(x, y, m=4):
    """x and y end the same except for their very last sounds -> (how many of x's go, what y has instead)"""
    for n in range(9):
        for d in range(n + 1):
            k = n - d
            if d >= len(x) or k >= len(y):
                continue
            p, q = x[: len(x) - d], y[: len(y) - k]
            z = min(m, len(p), len(q))  # further back the two may differ again: y starts after a stop, x does not
            if p[-z:] == q[-z:]:
                return d, y[len(y) - k:]
    return None


def stops(full, ends, w):
    """What changes when the reciter stops for breath after word i, and starts again with the next one:
    [i, [sounds dropped from its end, sounds there instead, sounds dropped from the next start, sounds there instead], ...].
    Left out where only the last short vowel goes, or nothing; but not after a tanwin: its n may have melted into the next word
    (نُوحٍ لَّمَّا), and the judge has to know that it is no mistake to say it."""
    out = []
    for i in range(len(w) - 1):
        a, b = full[ends[i - 2] if i > 1 else 0: ends[i]], full[ends[i]: ends[min(i + 2, len(w) - 1)]]
        x, y = edge(a, sounds(" ".join(w[max(0, i - 1): i + 1]))), edge(b[::-1], sounds(" ".join(w[i + 1: i + 3]))[::-1])
        if x is None or y is None:
            print("no stop form after word", i, "of", len(w), ascii(w[i: i + 2]), flush=True)
            continue
        f = [x[0], x[1], y[0], y[1][::-1]]
        if f != [1 if a[-1:] in ("َ", "ُ", "ِ") else 0, "", 0, ""] or any(c in TANWIN for c in w[i]):
            out += [i, f]
    return out


def surah(s):
    ayat, a = [], 1
    while text(s, a):
        full, ends = J.ayah_words(s, a, m)
        ayat.append([full, list(ends)])
        a += 1
    for a in range(1, len(ayat)):  # read on: [sounds dropped from the end, sounds dropped from the next start, the sounds between them]
        x, y, j = ayat[a - 1][0], ayat[a][0], sounds(text(s, a) + " " + text(s, a + 1))
        p = q = 0
        while p < min(len(x), len(j)) and x[p] == j[p]:
            p += 1
        while q < min(len(y), len(j) - p) and y[-1 - q] == j[-1 - q]:
            q += 1
        ayat[a - 1].append([len(x) - p, len(y) - q, j[p: len(j) - q]])
    ayat[-1].append(0)  # nothing after the last ayah
    for a, x in enumerate(ayat, 1):
        x.append(stops(x[0], x[1], text(s, a).split()))
    return s, ayat


if __name__ == "__main__":
    t0, out = time.time(), {"surahs": {}}
    with Pool() as p:
        for s, ayat in p.imap_unordered(surah, range(1, 115)):  # the longest ones come first and finish last
            out["surahs"][s] = ayat
            print(s, len(ayat), f"{time.time() - t0:.0f}s", flush=True)
    out["surahs"], kinds = dict(sorted(out["surahs"].items())), {}
    for v in out["surahs"].values():
        for x in v:  # the same few hundred changes come again and again: each is kept once, in "stops"
            x[3][1::2] = [kinds.setdefault(tuple(f), len(kinds)) for f in x[3][1::2]]
    out["stops"] = list(kinds)
    out["istiadha"], out["bismillah"] = sounds(J.ISTIADHA), sounds(Aya(1, 1).get().uthmani)
    path = os.path.join(ROOT, "data", "phonemes.json")
    with open(path + ".new", "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(path + ".new", path)
    print("done", os.path.getsize(path) // 1000, "KB,", len(kinds), "kinds of stops")
