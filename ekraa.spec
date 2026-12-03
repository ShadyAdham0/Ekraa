# PyInstaller spec: python -m PyInstaller --noconfirm ekraa.spec
a = Analysis(['ekraa_app.py'],
    datas=[('index.html', '.'), ('logo.svg', '.'), ('logo.png', '.'), ('css', 'css'), ('js', 'js'), ('data', 'data'), ('fonts', 'fonts'), ('models', 'models'), ('vendor', 'vendor')],
    hiddenimports=['webview.platforms.edgechromium', 'webview.platforms.winforms'],
    excludes=['tkinter', 'numpy', 'torch', 'PIL', 'matplotlib', 'PyQt5', 'PyQt6', 'PySide2', 'PySide6', 'gi', 'cefpython3'])
pyz = PYZ(a.pure)
exe = EXE(pyz, a.scripts, [], exclude_binaries=True, name='Ekraa', console=False, icon='ekraa.ico')
coll = COLLECT(exe, a.binaries, a.datas, name='Ekraa')
