# Ekraa on phones: everything runs on the user's device

The app is a website that installs to the home screen. Once opened it works offline, and the spelling judge runs on
the phone itself: nothing is sent to a server. No judge server is needed.

## What runs where

| Part | Size | Runs |
|---|---|---|
| App (pages, fonts, runtime) | ~12 MB | phone, kept offline by `sw.js` |
| Live follower model | 36 MB | phone (`js/asr.js`) |
| Quran text and reference sounds | ~5 MB | phone (`data/quran.json`, `data/phonemes.json`) |
| Spelling judge model | 611 MB, downloaded once from Settings | phone (`js/judge-worker.js`) |

The judge needs about 1 GB of free memory; on older phones it may be slow or fail to load, and the app then works
without it (the live follower still runs). The Windows app keeps using its built-in judge.

## Publishing

1. Create the data: `python tools/build_data.py` and `helper\.venv\Scripts\python.exe tools/build_phonemes.py`.
2. Publish on an HTTPS static host (Cloudflare Pages, Netlify, GitHub Pages):
   `index.html logo.svg logo.png manifest.webmanifest sw.js css/ js/ fonts/ vendor/ data/ models/quran-asr-small.int8.onnx models/tokens.txt models/judge/phonemes.json`
   plus `deploy/_headers` copied into the published folder (lets the models use several threads).
3. The 611 MB judge model is larger than most static hosts allow for one file. Put `models/judge/judge.int8.onnx`
   on storage that allows large files and cross-origin downloads (for example a Hugging Face model repository or
   Cloudflare R2), and give its link in a `config.json` next to `index.html`:

       { "judgeModel": "https://.../judge.int8.onnx" }

On a phone: open the site in Chrome (Android) or Safari (iPhone), choose "Add to Home screen", then in Settings tap
"Download" under "Judge on this device".

Publishing the site shares the Quran text files; see "Quran text" in the main README.

## Optional: a judge server instead

`deploy/Dockerfile` packages the judge as a server (`EKRAA_PUBLIC=1`, `EKRAA_ORIGINS=<the site>`), for phones that
cannot run it themselves. Set its address in the app's Settings ("Judge server") or as `"judge"` in `config.json`.
