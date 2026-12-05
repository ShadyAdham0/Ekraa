# Running Ekraa online (phones and the web)

Two parts: the **app** (static files, any HTTPS host) and the **judge** (a small server, 611 MB model, about 1 GB RAM).

## 1. The judge server

Build the image from the project folder (needs `models/judge/judge.int8.onnx`, made by `tools/export_judge.py`,
or a download link to it in `MODEL_URL`):

    docker build -f deploy/Dockerfile -t ekraa-judge .
    docker build -f deploy/Dockerfile --build-arg MODEL_URL=https://.../judge.int8.onnx -t ekraa-judge .

Run it on any host that runs a container (Fly.io, Railway, Render, Google Cloud Run, a VPS). It needs about 1 GB of
memory and 1-2 CPU cores; each check of a few words takes about 1-3 s. Settings (environment variables):

| Variable | What it does |
|---|---|
| `EKRAA_ORIGINS` | **Required.** The app's address, e.g. `https://ekraa.example.com` (comma-separated). Only pages from there may use the judge. |
| `EKRAA_KEY` | Optional shared key; put the same value in the app's `config.json`. It keeps casual callers out, it is not a secret (anyone can read the app). |
| `EKRAA_PER_MINUTE` | Requests per minute from one address (default 90). |
| `EKRAA_MAX_SECONDS` | Longest audio per request (default 30). |
| `EKRAA_QUEUE` | Requests allowed to wait for the model (default 6); more get "busy, try again". |
| `PORT` | Port to listen on (default 8080 in the image). |

The host must provide HTTPS. The server keeps no audio and writes no recordings.

### On Fly.io

`fly.toml` in the project folder is ready. Once:

1. Install flyctl (https://fly.io/docs/flyctl/install/) and sign in: `fly auth login` (Fly asks for a payment card).
2. Pick a free app name and put it in `fly.toml` (`app = "..."`), then `fly apps create <that name>`.
3. Set `EKRAA_ORIGINS` in `fly.toml` to the address of your app (step 2 below).
4. Optional: `fly secrets set EKRAA_KEY=some-long-random-text` and put the same value in the app's `config.json`.
5. `fly deploy` from the project folder. It uploads the folder, including the 611 MB model, and builds on Fly.

The judge is then at `https://<app name>.fly.dev`; check it with `https://<app name>.fly.dev/status`.
It sleeps when nobody uses it and wakes on the next request (the first check after a pause takes 10-20 s).
Size: 2 shared CPUs and 2 GB of memory. Fly bills by usage; see their pricing page for the current rates.

## 2. The app

Publish these files on an HTTPS static host (Cloudflare Pages, Netlify, GitHub Pages):
`index.html logo.svg logo.png manifest.webmanifest css/ js/ fonts/ models/quran-asr-small.int8.onnx models/tokens.txt vendor/`
plus `data/quran.json` (create it with `python tools/build_data.py`; see the Quran text terms in the main README),
plus `deploy/_headers` (copy into the published folder) and a `config.json` made from `deploy/config.example.json`
pointing at your judge.

On a phone, open the site in Chrome (Android) or Safari (iPhone) and choose "Add to Home screen".

## Privacy

With the online judge, each stretch of recitation (a few seconds of audio) is sent to your judge server to be checked.
Tell your users this. The Windows app with the built-in judge keeps everything on the computer.
