"""Identify the window owner's active Weixin data directory, using file-use metadata only."""
import ctypes
from ctypes import wintypes as wt
import os
from pathlib import Path
import re
import stat


class _Process(ctypes.Structure):
    _fields_ = [('pid', wt.DWORD), ('started', wt.FILETIME)]


class _Info(ctypes.Structure):
    _fields_ = [('process', _Process), ('app', wt.WCHAR * 256), ('service', wt.WCHAR * 64),
                ('kind', ctypes.c_int), ('status', wt.ULONG), ('session', wt.DWORD), ('restartable', wt.BOOL)]


def _owners(files):
    api = ctypes.WinDLL('rstrtmgr', use_last_error=True)
    handle = wt.DWORD()
    key = ctypes.create_unicode_buffer(33)
    result = api.RmStartSession(ctypes.byref(handle), 0, key)
    if result:
        raise OSError(result, 'RmStartSession')
    try:
        names = (wt.LPCWSTR * len(files))(*map(str, files))
        result = api.RmRegisterResources(handle, len(files), names, 0, None, 0, None)
        if result:
            raise OSError(result, 'RmRegisterResources')
        needed, count, reason = wt.UINT(), wt.UINT(), wt.DWORD()
        entries = None
        for _ in range(3):
            result = api.RmGetList(handle, ctypes.byref(needed), ctypes.byref(count), entries, ctypes.byref(reason))
            if result == 0:
                return {entries[i].process.pid for i in range(count.value)}
            if result != 234 or not 0 < needed.value <= 512:
                raise OSError(result, 'RmGetList')
            count.value = needed.value
            entries = (_Info * count.value)()
        raise OSError('resource owners changed')
    finally:
        api.RmEndSession(handle)


def _roots():
    candidates = [Path.home() / 'Documents' / 'xwechat_files']
    config = Path(os.environ['APPDATA']) / 'Tencent' / 'xwechat' / 'config'
    for ini in config.glob('*.ini'):
        if not re.fullmatch(r'[0-9a-fA-F]{32}\.ini', ini.name) or ini.stat().st_size > 2048:
            continue
        try:
            value = ini.read_bytes().decode('utf-8-sig').strip()
        except UnicodeError:
            continue
        # Weixin stores its chosen local parent directory as plain text.
        if re.fullmatch(r'[A-Za-z]:[\\/][^\x00-\x1f:*?"<>|]*', value):
            parent = Path(value)
            candidates.append(parent if parent.name.lower() == 'xwechat_files' else parent / 'xwechat_files')
    return {p for p in candidates if p.is_dir()}


def _physical_file(path, root):
    # A redirected directory or hard link could give one database two account names.
    if not path.is_file() or path.stat().st_nlink != 1:
        return False
    return all(not p.lstat().st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT
               for p in (path, *path.parents) if p == root or root in p.parents)


def active_account(pid):
    """Return the unique matching account directory. Ambiguity or lookup failure is unverified."""
    if os.name != 'nt' or not pid:
        return None
    try:
        matches = []
        for root in _roots():
            for directory in root.iterdir():
                if not re.fullmatch(r'wxid_[A-Za-z0-9_-]{1,100}', directory.name):
                    continue
                paths = [directory / 'db_storage' / group / (group + '.db') for group in ('session', 'contact')]
                files = [p for p in paths if _physical_file(p, root)]
                if files and pid in _owners(files):
                    matches.append(directory.name)
        return matches[0] if len(matches) == 1 else None
    except (OSError, KeyError, ValueError):
        return None
