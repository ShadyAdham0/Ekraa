# Ekraa (local)

    python tools/build_data.py # once: downloads the Quran text
    python serve.py            # app at http://localhost:8000  (Chrome / Edge)
    python serve.py --tajweed  # also starts the AI tajweed teacher (helper/, ~30 s to load, ~2.5 GB RAM)

- Live recitation tracking: quran-asr-small (MIT) running in the browser via onnxruntime-web. Nothing leaves your computer.
- Tajweed teacher: Muaalem (obadx/muaalem-model-v3_2, MIT) in `helper/`. AI advisory: it can make mistakes and is not a
  replacement for a proficient, authorized teacher (the Quran Muaalem licence requires this notice).
- `tools/` has the offline benchmark for the tracker: `node tools/eval.mjs`.

## The judge (spelling check)

The judge is the Muaalem model (obadx/muaalem-model-v3_2, MIT) exported to an int8 ONNX file of about 611 MB, run with
onnxruntime, without PyTorch. The file is too large for GitHub, so create it once:

    python -m venv helper\.venv
    helper\.venv\Scripts\pip install -r helperequirements.txt      # torch + the model, only needed for the export
    python tools\export_judge.py                                       # writes models\judge\judge.int8.onnx

The Windows app (below) includes the judge and needs nothing else. For development, `python helper\server.py` runs it
with a Python that has onnxruntime, numpy, quran-transcript and diff-match-patch.

## Windows app

    pip install pyinstaller pywebview onnxruntime
    # copy the judge's packages from helper\.venv into build\judgepkgs:
    #   Levenshtein rapidfuzz fuzzysearch xmltodict.py diff_match_patch quran_transcript
    python -m PyInstaller --noconfirm ekraa.spec     # -> dist\Ekraa\Ekraa.exe (about 770 MB with the judge)

## Third-party material

| What | Where | Terms |
|---|---|---|
| quran-asr-small speech model (Abdou) | `models/` | MIT, `models/LICENSE-quran-asr-small.txt` |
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
