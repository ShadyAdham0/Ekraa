# Ekraa (local)

Recite the Quran and have every word followed and checked as you say it, on your own device and without internet.

<p align="center">
  <img src="docs/screenshots/home.png" alt="Home screen" width="19%">
  <img src="docs/screenshots/quran.png" alt="Surah list screen" width="19%">
  <img src="docs/screenshots/read.png" alt="Recite screen" width="19%">
  <img src="docs/screenshots/memorize.png" alt="Memorize screen" width="19%">
  <img src="docs/screenshots/settings.png" alt="Settings screen" width="19%">
</p>

    python tools/build_data.py # once: downloads the Quran text
    python tools/build_phonemes.py # once: how every word should sound (see "The spelling check")
    python serve.py            # app at http://localhost:8000  (Chrome / Edge)
    python serve.py --tajweed  # also starts the AI tajweed teacher (helper/; its large model loads when you first use the check)

- Live tracking and spelling check: one 36 MB model (`models/ekraa.int8.onnx`), run in the browser by onnxruntime-web and in
  the Android app by the phone's own ONNX Runtime. Works offline; nothing leaves your device. Several times a second it hears
  the last 6 seconds, but it only works out the newest second or two: what it made of the rest it still has in mind. A device
  that needs more than 0.4 s for that goes over to the half-size model by itself (`models/ekraa-light.int8.onnx`; also a
  switch in Settings).
- You may stop, repeat a word or go back at any time; a mistake once made stays marked. Seeking refuge, the bismillah before a
  surah, amin and "sadaqa llahu l-azim" may be said and are not judged.
- Tajweed teacher (optional, checks madd and ghunnah after a session): Muaalem (obadx/muaalem-model-v3_2, MIT) in
  `helper/`.
- AI advisory: both can make mistakes and are not a replacement for a proficient, authorized teacher (the Quran Muaalem
  licence requires this notice).
- `node tools/simulate.mjs rec.wav SURAH:AYAH` runs the whole app on a recording; `node tools/eval.mjs` is the offline
  benchmark for the tracker.

## The spelling check

`js/judge.js` compares the sounds the model writes down with the sounds every word should have, and decides what is green,
yellow or red. The model also gives the letters the live follower (`js/tracker.js`) works with.

`tools/build_phonemes.py` writes the sounds of every word into `data/phonemes.json` (about 5 minutes; needs a Python with
quran-transcript, for example the teacher's `helper\.venv` below).

How the model was made: quran-asr-small (33 M values) with a cheaper front end and a small second output, trained to write
down the same sounds as Muaalem (606 M values, 611 MB) on people's and professional recitations with phone-like noise, and on
recitations with swapped, missing and repeated syllables, so that it writes what was said and not the verse it knows. In a last
round it learned that what was said has to score clearly better than the same words with one sound different, which is just the
comparison the spelling check makes. The light model is made the same way from quran-asr-tiny (17 M values).

How well it does, on a professional reciter it never heard (4,750 words, and 792 words with a sound exchanged). The words are
heard the way the app hears them: the last seconds again and again, every sound the average of all the checks that covered it.

| | full model | light model | Muaalem |
|---|---|---|---|
| sounds that differ from the text (whole recordings) | 4.2% | 4.8% | 4.0% |
| right words marked: yellow / red | 0.6% / 0.7% | 0.7% / 1.2% | |
| wrong words marked: yellow / red | 6% / 83% | 8% / 79% | |

Ordinary voices are harder. In voices it never heard, the full model marks 1.2% of the words that Muaalem hears as written,
and 68% of those where Muaalem clearly hears something else. Of learners' words judged by experts it marks 2.2% of the 1,245
right ones, and 15 of the 18 wrong ones. In recordings that human reviewers called correct about every eighth word gets a
mark; part of these marks are right, the reviewers were lenient.

## Tajweed teacher (optional)

The teacher is the Muaalem model (obadx/muaalem-model-v3_2, MIT) exported to an int8 ONNX file of about 611 MB, run with
onnxruntime, without PyTorch. The file is too large for GitHub, so create it once:

    python -m venv helper\.venv
    helper\.venv\Scripts\pip install -r helper\requirements.txt      # torch + the model, only needed for the export
    python tools\export_judge.py                                       # writes models\judge\judge.int8.onnx

For development, `python helper\server.py` runs it with a Python that has onnxruntime, numpy, quran-transcript and
diff-match-patch.

## Windows app

    pip install pyinstaller pywebview
    python -m PyInstaller --noconfirm ekraa.spec     # -> dist\Ekraa\Ekraa.exe (the folder is about 90 MB)

The audio of the last 20 sessions stays on the PC in `%LOCALAPPDATA%\Ekraa\sessions`, to look into missed mistakes ("Save my
recitations" in Settings turns it off). On a web site and in the Android app nothing is recorded.

The app starts the tajweed teacher when there is a `helper` folder next to `Ekraa.exe`, or when the environment variable
`TARTEEL_HELPER` names one (`setx TARTEEL_HELPER "<this folder>\helper"`).

To pack the tajweed teacher as well (611 MB more): `pip install onnxruntime`, copy its packages from `helper\.venv` into
`build\judgepkgs` (Levenshtein rapidfuzz fuzzysearch xmltodict.py diff_match_patch quran_transcript), and set
`$env:EKRAA_TEACHER = '1'` before the build.

## Android app

Create the data files first (above). Then open the `android` folder in Android Studio, plug in the phone and press Run. The
app (about 100 MB) holds everything, including both models, and works without internet. To put the app on a website instead,
see `deploy/README.md`.

## Third-party material

| What | Where | Terms |
|---|---|---|
| Ekraa's speech models, built on quran-asr-small and quran-asr-tiny (Abdou), taught by Muaalem (obadx) | `models/` | MIT, `models/LICENSE-ekraa.txt` and `models/LICENSE-quran-asr-small.txt` |
| Quranic Audio Dataset (RetaSy) and everyayah.com recitations | used to train the model, not included | CC BY 4.0 (RetaSy) |
| ONNX Runtime Web (Microsoft) | `vendor/` | MIT, `vendor/LICENSE-onnxruntime.txt` |
| Amiri Quran and Inter fonts | `fonts/` | SIL Open Font License 1.1, `fonts/OFL.txt` |
| Quran text with tajweed marks | not included, you generate `data/quran.json` | **not MIT**, see "Quran text" below |
| Muaalem model and `quran-muaalem` package (not included; installed separately) | `helper/` | model MIT; package under the Quran Muaalem Licence |
| Recitation audio and word audio | streamed, not included | everyayah.com, qurancdn.com |

No translation is bundled.

## Licence

The code in this repository is released under the MIT licence (`LICENSE`). The MIT licence does **not** cover the
third-party material listed above, and in particular not the Quran text.

## Quran text

The Quran text is not part of this repository. Create it once before running the app:

    python tools/build_data.py

It downloads the `quran-tajweed` edition from the [AlQuran Cloud](https://alquran.cloud) API into `data/quran.json`.

- Source credit: AlQuran Cloud, whose [credits page](https://alquran.cloud/credits) names the [Tanzil Project](https://tanzil.net)
  among the sources of its Quran texts.
- Tanzil Quran Text, Copyright (C) 2007-2021 Tanzil Project, licensed under Creative Commons Attribution 3.0. Verbatim
  copies may be distributed; changing the text is not allowed. See <https://tanzil.net/docs/text_license> and
  <http://tanzil.net/updates/> for corrections.
- AlQuran Cloud's [terms](https://alquran.cloud/terms-and-conditions) ask that the text be kept exactly as it is and that
  its source be credited when republished.
- The origin and licence of the tajweed markup in this edition are not stated by either site.

Do not alter the Quran text in that file.

### Conditions of the Quran Muaalem Licence

If you run or distribute the judge / tajweed teacher: keep it free of advertising, offer a way to use it free of charge,
and show this notice (the app does):

> AI advisory: this teacher is an AI model that may make mistakes. It is for assistance only and must not be relied upon.
> It is not a replacement for a proficient, authorized teacher, because the Quran is only received through oral
> transmission (mushafahah).

This project is independent and is not affiliated with or endorsed by Tarteel.
