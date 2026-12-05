"""Reference sounds of every ayah for the on-device judge -> data/phonemes.json  (run with helper\.venv\Scripts\python.exe)
Per ayah: the normalised phoneme string (letters and short vowels, held sounds collapsed) and where each word ends in it.
The madd lengths do not matter here: held sounds are collapsed, as in helper/judge.py."""
import json, os, sys, time
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "helper"))
from quran_transcript import Aya, MoshafAttributes, quran_phonetizer
import judge as J

m = MoshafAttributes(rewaya="hafs", madd_monfasel_len=4, madd_mottasel_len=4, madd_mottasel_waqf=4, madd_aared_len=4)
out, t0 = {"surahs": {}}, time.time()
a = Aya(1, 1)
for s in range(1, 115):
    ayat, n = [], 1
    while True:
        try:
            Aya(s, n).get()
        except Exception:
            break
        full, ends = J.ayah_words(s, n, m)
        ayat.append([full, list(ends)])
        n += 1
    out["surahs"][s] = ayat
    print(s, len(ayat), f"{time.time() - t0:.0f}s", flush=True)
out["istiadha"] = J.norm(quran_phonetizer(J.ISTIADHA, m, remove_spaces=True).phonemes)
out["bismillah"] = J.norm(quran_phonetizer(Aya(1, 1).get().uthmani, m, remove_spaces=True).phonemes)
path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "data", "phonemes.json")
json.dump(out, open(path, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
print("done", os.path.getsize(path) // 1000, "KB")
