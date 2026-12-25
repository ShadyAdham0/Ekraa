# PyInstaller spec: python -m PyInstaller --noconfirm ekraa.spec
# Set EKRAA_TEACHER=1 to pack the AI tajweed teacher too (madd and ghunnah after a session): 611 MB more, see README.
import os
from PyInstaller.utils.hooks import collect_submodules
TEACHER = os.environ.get('EKRAA_TEACHER') == '1'
VENV = 'build/judgepkgs'  # copies of the teacher's few packages from helper/.venv (not the whole venv: its numpy clashes); see README
datas = [('index.html', '.'), ('logo.svg', '.'), ('logo.png', '.'), ('manifest.webmanifest', '.'), ('sw.js', '.'), ('css', 'css'), ('js', 'js'), ('data', 'data'), ('fonts', 'fonts'), ('vendor', 'vendor'),
         ('models/ekraa.int8.onnx', 'models'), ('models/ekraa-light.int8.onnx', 'models'), ('models/LICENSE*', 'models'), ('models/judge/phonemes.json', 'models/judge')]
hidden = ['http.server', 'urllib.parse', 'webview.platforms.edgechromium', 'webview.platforms.winforms']
excludes = ['tkinter', 'torch', 'PIL', 'matplotlib', 'PyQt5', 'PyQt6', 'PySide2', 'PySide6', 'gi', 'cefpython3', 'transformers', 'quran_muaalem', 'scipy', 'sklearn', 'pandas',
            'IPython', 'ipykernel', 'ipywidgets', 'jupyter_client', 'jupyter_core', 'nbformat', 'zmq', 'debugpy', 'pytest', '_pytest', 'jedi', 'parso',
            'prompt_toolkit', 'Cython', 'pyximport', 'cryptography', 'tornado', 'matplotlib_inline', 'traitlets', 'setuptools', 'pkg_resources',
            'jinja2', 'mako', 'pygments', 'rich', 'lark', 'dill', 'jsonschema', 'requests', 'urllib3', 'arrow', 'IPython.core', 'numpy.f2py', 'numpy.testing']
if TEACHER:
    datas += [('helper/server.py', 'helper'), ('helper/judge.py', 'helper'), ('helper/lite.py', 'helper'), ('models/judge/judge.int8.onnx', 'models/judge')]
    datas += [(os.path.join(r, f), os.path.relpath(r, VENV)) for r, _, fs in os.walk(os.path.join(VENV, 'quran_transcript')) for f in fs if not f.endswith(('.py', '.pyc'))]
    hidden += collect_submodules('quran_transcript') + ['diff_match_patch', 'onnxruntime', 'Levenshtein', 'fuzzysearch', 'xmltodict', 'pydantic', 'numpy']
else:
    excludes += ['numpy', 'onnxruntime', 'pydantic', 'quran_transcript', 'server']
a = Analysis(['ekraa_app.py'], pathex=['helper', VENV] if TEACHER else [], datas=datas, hiddenimports=hidden, excludes=excludes)
pyz = PYZ(a.pure)
exe = EXE(pyz, a.scripts, [], exclude_binaries=True, name='Ekraa', console=False, icon='ekraa.ico')
coll = COLLECT(exe, a.binaries, a.datas, name='Ekraa')
