# Ekraa on phones: everything runs on the user's device

The app is a website that installs to the home screen. Once opened it works offline: following the recitation and checking
the spelling both run on the phone itself, and nothing is sent to a server. (On Android there is also an app, see
"Android app" in the main README; it uses the phone's own engine and is faster.)

## What runs where

| Part | Size | Runs |
|---|---|---|
| App (pages, fonts, runtime) | ~12 MB | phone, kept offline by `sw.js` |
| Speech model: live follower and spelling judge | 36 MB | phone (`js/asr.js`, `js/judge.js`) |
| Half-size model, fetched only by devices that are too slow for the other | 18 MB | phone |
| Quran text and reference sounds | ~3.5 MB | phone (`data/quran.json`, `data/phonemes.json`) |

## Publishing

1. Create the data: `python tools/build_data.py` and `helper\.venv\Scripts\python.exe tools/build_phonemes.py`.
2. Publish on an HTTPS static host that takes files of 36 MB. GitHub Pages does (up to 100 MB per file, and about 100 GB of
   downloads a month, which is some 2,000 first visits); Cloudflare Pages stops at 25 MB per file; Netlify documents no limit,
   but its staff advise files of up to 10 MB:
   `index.html logo.svg logo.png manifest.webmanifest sw.js css/ js/ fonts/ vendor/ data/ models/ekraa.int8.onnx models/ekraa-light.int8.onnx models/LICENSE-ekraa.txt models/LICENSE-quran-asr-small.txt models/judge/phonemes.json`
   plus `deploy/_headers` copied into the published folder (lets the model use several threads; GitHub Pages cannot set
   these headers, so the model runs slower there).

On a phone: open the site in Chrome (Android) or Safari (iPhone) and choose "Add to Home screen".

When the model or the data changes later, raise the number of `BIG` in `sw.js`, so that phones fetch the new files.

Publishing the site shares the Quran text files; see "Quran text" in the main README.

## Optional: a server for the tajweed teacher

`deploy/Dockerfile` packages the large model of the tajweed teacher (madd and ghunnah after a session) as a server
(`EKRAA_PUBLIC=1`, `EKRAA_ORIGINS=<the site>`). Set its address in the app's Settings ("Tajweed teacher server") or as
`"judge"` in `config.json`. The recitation is sent to that server when the user taps "Check tajweed".
