from __future__ import annotations

import ctypes
import os
from typing import Any
from .window_win32 import _IS_WINDOWS, _kernel32


def _scan_uninstall_registry() -> tuple[list[str], str | None, list[str], list[str]]:
    """扫描卸载注册表，返回（候选安装目录, 版本, 备注, 遗留提示）。"""
    install_dirs: list[str] = []
    versions: list[str] = []
    notes: list[str] = []
    leftovers: list[str] = []
    if not _IS_WINDOWS:
        return [], None, notes, leftovers
    try:
        import winreg
    except ImportError:  # pragma: no cover
        return [], None, notes, leftovers

    roots = [
        (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall", winreg.KEY_WOW64_64KEY),
        (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall", winreg.KEY_WOW64_32KEY),
        (winreg.HKEY_CURRENT_USER, r"SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall", 0),
    ]
    matched_display: list[str] = []
    for hive, path, flags in roots:
        try:
            access = winreg.KEY_READ | flags
            with winreg.OpenKey(hive, path, 0, access) as root:
                index = 0
                while True:
                    try:
                        sub_name = winreg.EnumKey(root, index)
                    except OSError:
                        break
                    index += 1
                    try:
                        with winreg.OpenKey(root, sub_name) as sub:
                            display = _read_reg_value(winreg, sub, "DisplayName")
                            if not isinstance(display, str) or not _is_wechat_display_name(display):
                                continue
                            matched_display.append(display)
                            version = _read_reg_value(winreg, sub, "DisplayVersion")
                            if isinstance(version, str) and version.strip():
                                versions.append(version.strip())
                            location = _read_reg_value(winreg, sub, "InstallLocation")
                            if isinstance(location, str) and location.strip():
                                install_dirs.append(_strip_quotes(location.strip()))
                            icon = _read_reg_value(winreg, sub, "DisplayIcon")
                            if isinstance(icon, str) and icon.strip():
                                icon_path = _strip_quotes(icon.strip().split(",")[0])
                                if icon_path.lower().endswith(".exe"):
                                    install_dirs.append(os.path.dirname(icon_path))
                    except OSError:
                        continue
        except OSError:
            continue

    # 腾讯自己的软件配置项也可能记录安装路径（旧版 WeChat 与 4.x Weixin 都要查）。
    for hive, path in (
        (winreg.HKEY_CURRENT_USER, r"SOFTWARE\Tencent\Weixin"),
        (winreg.HKEY_CURRENT_USER, r"SOFTWARE\Tencent\WeChat"),
        (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Tencent\Weixin"),
        (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Tencent\WeChat"),
        (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\Tencent\Weixin"),
        (winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\WOW6432Node\Tencent\WeChat"),
    ):
        try:
            with winreg.OpenKey(hive, path) as key:
                for value_name in ("InstallPath", "InstallDir", "FileSavePath"):
                    try:
                        value, _ = winreg.QueryValueEx(key, value_name)
                    except OSError:
                        continue
                    if isinstance(value, str) and value.strip():
                        candidate = _strip_quotes(value.strip())
                        if os.path.splitext(candidate)[1].lower() == ".exe":
                            candidate = os.path.dirname(candidate)
                        install_dirs.append(candidate)
        except OSError:
            continue

    version = versions[0] if versions else None
    if matched_display and not install_dirs:
        leftovers.append("注册表存在微信安装记录，但未记录安装目录")
    return install_dirs, version, notes, leftovers


def _read_reg_value(winreg_module: Any, key: Any, name: str) -> Any:
    try:
        value, _ = winreg_module.QueryValueEx(key, name)
        return value
    except OSError:
        return None


def _strip_quotes(value: str) -> str:
    value = value.strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
        return value[1:-1]
    return value


def _is_wechat_display_name(display: str) -> bool:
    lowered = display.lower().replace(" ", "")
    return ("微信" in display) or ("wechat" in lowered) or ("weixin" in lowered)


def _default_install_candidates() -> list[str]:
    bases = [
        os.environ.get("ProgramFiles"),
        os.environ.get("ProgramFiles(x86)"),
        os.environ.get("LOCALAPPDATA"),
        os.environ.get("ProgramData"),
        os.environ.get("APPDATA"),
    ]
    subdirs = [
        os.path.join("Tencent", "WeChat"),
        os.path.join("Tencent", "Weixin"),
        os.path.join("Tencent", "WeChat"),
        "WeChat",
        "Weixin",
    ]
    candidates: list[str] = []
    for base in bases:
        if not base:
            continue
        for sub in subdirs:
            candidates.append(os.path.join(base, sub))
    # 非默认盘符的装机目录：逐个已存在的逻辑盘查 tencent/Weixin 与 tencent/WeChat。
    for drive in _logical_drive_roots():
        for name in ("Weixin", "WeChat"):
            candidates.append(os.path.join(drive, "tencent", name))
    return candidates


def _logical_drive_roots() -> list[str]:
    if not _IS_WINDOWS or _kernel32 is None:
        return []
    try:
        bitmask = int(_kernel32.GetLogicalDrives())
    except (OSError, AttributeError):
        return []
    return [f"{chr(ord('A') + index)}:\\" for index in range(26) if bitmask & (1 << index)]


def _file_version(path: str) -> str | None:
    """读取可执行文件版本号（version.dll），失败返回 None。"""
    if not _IS_WINDOWS:
        return None
    try:
        version_dll = ctypes.WinDLL("version", use_last_error=True)
        size = version_dll.GetFileVersionInfoSizeW(path, None)
        if not size:
            return None
        buffer = ctypes.create_string_buffer(size)
        if not version_dll.GetFileVersionInfoW(path, 0, size, buffer):
            return None
        pointer = ctypes.c_void_p()
        length = ctypes.c_uint()
        if not version_dll.VerQueryValueW(buffer, "\\", ctypes.byref(pointer), ctypes.byref(length)):
            return None
        if not pointer.value:
            return None
        info = ctypes.cast(pointer, ctypes.POINTER(ctypes.c_ulong * 4)).contents
        ms, ls = info[2], info[3]
        return f"{ms >> 16}.{ms & 0xFFFF}.{ls >> 16}.{ls & 0xFFFF}"
    except Exception:
        return None


def _path_exists_file(path: str) -> bool:
    try:
        return os.path.isfile(path)
    except OSError:
        return False
