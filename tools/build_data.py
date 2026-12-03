"""Download Quran text (tajweed-annotated) and metadata once -> data/quran.json
No translation is bundled: most are copyrighted. If you add one (as "e" on each ayah), check its licence first."""
import json, urllib.request, os
API = "https://api.alquran.cloud/v1"
def get(p):
    with urllib.request.urlopen(API + p, timeout=120) as r:
        return json.load(r)["data"]
meta = get("/surah")
taj = get("/quran/quran-tajweed")["surahs"]
out = {"surahs": []}
for m, t in zip(meta, taj):
    assert m["number"] == t["number"]
    out["surahs"].append({
        "n": m["number"], "ar": m["name"].replace("سُورَةُ ", "").replace("سورة ", ""),
        "en": m["englishName"], "tr": m["englishNameTranslation"], "type": m["revelationType"],
        "ayahs": [{"g": a["number"], "i": a["numberInSurah"], "t": a["text"],
                   "p": a["page"], "j": a["juz"]} for a in t["ayahs"]],
    })
os.makedirs(os.path.join(os.path.dirname(__file__), "..", "data"), exist_ok=True)
path = os.path.join(os.path.dirname(__file__), "..", "data", "quran.json")
json.dump(out, open(path, "w", encoding="utf-8"), ensure_ascii=False, separators=(",", ":"))
print("ayahs:", sum(len(s["ayahs"]) for s in out["surahs"]), "bytes:", os.path.getsize(path))
