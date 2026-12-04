# PyInstaller spec: python -m PyInstaller --noconfirm ekraa.spec
from PyInstaller.utils.hooks import collect_data_files, collect_submodules
VENV = 'helper/.venv/Lib/site-packages'  # pure-Python packages of the judge (quran_transcript, diff_match_patch, ...)
a = Analysis(['ekraa_app.py'], pathex=['helper', VENV],
    datas=[('index.html', '.'), ('logo.svg', '.'), ('logo.png', '.'), ('css', 'css'), ('js', 'js'), ('data', 'data'), ('fonts', 'fonts'), ('models/quran-asr-small.int8.onnx', 'models'), ('models/tokens.txt', 'models'), ('models/LICENSE-quran-asr-small.txt', 'models'), ('vendor', 'vendor'), ('helper/server.py', 'helper'), ('helper/judge.py', 'helper'), ('helper/lite.py', 'helper'),
           ('models/judge/judge.int8.onnx', 'models/judge'), ('models/judge/phonemes.json', 'models/judge')] + collect_data_files('quran_transcript'),
    hiddenimports=collect_submodules('quran_transcript') + ['diff_match_patch', 'onnxruntime', 'Levenshtein', 'fuzzysearch', 'xmltodict', 'pydantic', 'numpy', 'http.server', 'urllib.parse'] + ['webview.platforms.edgechromium', 'webview.platforms.winforms'],
    excludes=['tkinter', 'torch', 'PIL', 'matplotlib', 'PyQt5', 'PyQt6', 'PySide2', 'PySide6', 'gi', 'cefpython3', 'transformers', 'quran_muaalem', 'scipy', 'sklearn', 'pandas'])
pyz = PYZ(a.pure)
exe = EXE(pyz, a.scripts, [], exclude_binaries=True, name='Ekraa', console=False, icon='ekraa.ico')
coll = COLLECT(exe, a.binaries, a.datas, name='Ekraa')
