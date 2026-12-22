from pathlib import Path
from runpy import run_path
from PyInstaller.utils.hooks import collect_all

root = Path(SPECPATH).parent
datas = [(str(root / 'client/web' / name), 'client/web') for name in ('index.html', 'app.js', 'styles.css')]
for folder in ('modules', 'styles'):
    datas.append((str(root / 'client/web' / folder), 'client/web/' + folder))
version = run_path(str(root / 'client/version.py'))['VERSION']
binaries, hiddenimports = [], []
binaries += [(str(root / 'desktop/native/dsh_focus_guard_x64.dll'), 'desktop/native')]
for package in ('rapidocr_onnxruntime', 'winsdk', 'pywinauto'):
    package_datas, package_bins, package_imports = collect_all(package)
    datas += package_datas
    binaries += package_bins
    hiddenimports += package_imports
hiddenimports += ['client.auto_configure', 'client.discovery']

a = Analysis([str(root / 'scripts/exe-entry.py')], pathex=[str(root)],
             binaries=binaries, datas=datas, hiddenimports=hiddenimports,
             excludes=['tkinter', 'matplotlib', 'pytest', 'IPython'])
pyz = PYZ(a.pure)
exe = EXE(pyz, a.scripts, [], exclude_binaries=True, name='DSH-Moments-Client',
          console=False, uac_admin=True, upx=False, manifest=str(root / 'scripts/moments-client.manifest'))
coll = COLLECT(exe, a.binaries, a.datas, strip=False, upx=False, name=f'DSH-Moments-Client-{version}-win64-exe')
