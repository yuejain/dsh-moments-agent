"""Windows 窗口定位、交互桌面检测与截图。

实现原则：
- 只使用 Python 标准库（ctypes / winreg / zlib / struct），不硬编码任何屏幕坐标；
- 优先通过「进程名 + 窗口类名 + 标题」识别微信窗口，句柄由系统枚举得到；
- 所有 Windows API 调用都做了异常兜底，模块可在非 Windows 上导入（测试友好）；
- 支持注入假数据（窗口列表 / 进程列表 / 安装信息 / 交互桌面状态），
  单元测试不需要真实微信或真实 GUI。
"""
from __future__ import annotations

import ctypes
import os
from typing import Iterable, Sequence
from .config import WechatInstallation, normalize_path
from .wechat_installation import (
    _default_install_candidates,
    _file_version,
    _path_exists_file,
    _scan_uninstall_registry,
)
from .window_capture import WindowCapture, capture_screen_rgb, encode_png_rgb, solid_png
from .window_process import (
    _query_session_connect_state,
    dpi_awareness,
    ensure_dpi_aware,
    foreground_window,
    process_is_elevated,
    window_process_id,
)
from .window_types import ProcessInfo, WindowInfo, _looks_like_login_window
from .window_win32 import (
    _DESKTOP_READOBJECTS,
    _HANDLE_INVALID,
    _IS_WINDOWS,
    _PROCESSENTRY32W,
    _PROCESS_QUERY_LIMITED_INFORMATION,
    _RECT,
    _SM_REMOTESESSION,
    _TH32CS_SNAPPROCESS,
    _WNDENUMPROC,
    _WTS_ACTIVE,
    _WTS_DISCONNECTED,
    _gdi32,
    _kernel32,
    _user32,
)


def _desktop_name(handle):
    # UOI_NAME identifies the desktop within this process's window station.
    name = ctypes.create_unicode_buffer(256)
    if not handle or not _user32.GetUserObjectInformationW(handle, 2, name, ctypes.sizeof(name), None):
        return None
    return name.value.casefold()


class WindowLocator(WindowCapture):
    """窗口枚举与微信窗口定位。

    所有 ``*_fake`` 参数只用于测试注入；生产环境保持默认 None 即使用真实
    Windows API。测试可这样构造：

        WindowLocator(windows=[WindowInfo(...)], installation=WechatInstallation(...),
                      interactive=True, locked=False, processes=[ProcessInfo(...)])
    """

    def __init__(
        self,
        *,
        windows: Sequence[WindowInfo] | None = None,
        processes: Sequence[ProcessInfo] | None = None,
        installation: WechatInstallation | None = None,
        interactive: bool | None = None,
        locked: bool | None = None,
        dpi_scale: float | None = 1.0,
    ) -> None:
        self._fake_windows = list(windows) if windows is not None else None
        self._fake_processes = list(processes) if processes is not None else None
        self._fake_installation = installation
        self._fake_interactive = interactive
        self._fake_locked = locked
        self._fake_dpi = dpi_scale

    # -- 平台能力 ---------------------------------------------------------
    @property
    def backend_available(self) -> bool:
        return _IS_WINDOWS

    def is_interactive_desktop(self) -> tuple[bool, bool, list[str]]:
        """返回 (interactive, locked, notes)；锁屏 / RDP 断开 / 服务会话均为不可交互。"""
        if self._fake_interactive is not None:
            interactive = bool(self._fake_interactive)
            locked = bool(self._fake_locked) if self._fake_locked is not None else not interactive
            notes = [] if interactive else ["当前会话不是可交互桌面（测试注入）"]
            return interactive, locked, notes
        if not _IS_WINDOWS or _user32 is None:
            # 非 Windows 平台不能做真实 GUI 自动化；返回不可交互并说明原因。
            return False, False, ["非 Windows 平台：不支持微信桌面自动化"]
        notes: list[str] = []
        interactive = True
        locked = False
        try:
            desktop = _user32.OpenInputDesktop(0, False, _DESKTOP_READOBJECTS)
            if not desktop:
                interactive = False
                locked = True
                notes.append("当前输入桌面不可用，可能已锁屏或处于安全桌面")
            else:
                # A screen saver can be opened even though the executor has no input access.
                # GetThreadDesktop returns a borrowed handle. Only close OpenInputDesktop.
                try:
                    active = _desktop_name(desktop)
                    current = _desktop_name(_user32.GetThreadDesktop(_kernel32.GetCurrentThreadId()))
                    if not active or active != current:
                        interactive = False
                        notes.append("屏幕保护程序或其他桌面正在使用输入，请返回运行微信的桌面")
                finally:
                    _user32.CloseDesktop(desktop)
        except OSError:
            interactive = False
            notes.append("无法访问输入桌面（OpenInputDesktop 失败）")

        connect_state = _query_session_connect_state()
        if connect_state is not None and connect_state != _WTS_ACTIVE:
            interactive = False
            if connect_state == _WTS_DISCONNECTED:
                notes.append("远程桌面/会话已断开，无法执行 GUI 操作")
            else:
                notes.append(f"当前会话连接状态为 {connect_state}，不是活动会话")
        try:
            if _user32.GetSystemMetrics(_SM_REMOTESESSION):
                notes.append("当前处于远程桌面会话")
        except OSError:  # pragma: no cover
            pass
        return interactive, locked, notes

    # -- 进程枚举 ---------------------------------------------------------
    def list_processes(self) -> list[ProcessInfo]:
        if self._fake_processes is not None:
            return list(self._fake_processes)
        if not _IS_WINDOWS or _kernel32 is None:
            return []
        result: list[ProcessInfo] = []
        try:
            snapshot = _kernel32.CreateToolhelp32Snapshot(_TH32CS_SNAPPROCESS, 0)
        except OSError:
            return result
        if not snapshot or snapshot == _HANDLE_INVALID:
            return result
        try:
            entry = _PROCESSENTRY32W()
            entry.dwSize = ctypes.sizeof(_PROCESSENTRY32W)
            if not _kernel32.Process32FirstW(snapshot, ctypes.byref(entry)):
                return result
            while True:
                pid = int(entry.th32ProcessID)
                name = entry.szExeFile
                if pid > 0 and name:
                    result.append(ProcessInfo(pid=pid, name=name, exe_path=self._process_path(pid)))
                entry.dwSize = ctypes.sizeof(_PROCESSENTRY32W)
                if not _kernel32.Process32NextW(snapshot, ctypes.byref(entry)):
                    break
        except OSError:
            pass
        finally:
            try:
                _kernel32.CloseHandle(snapshot)
            except OSError:  # pragma: no cover
                pass
        return result

    def _process_path(self, pid: int) -> str | None:
        if not _IS_WINDOWS or _kernel32 is None:
            return None
        handle = None
        try:
            handle = _kernel32.OpenProcess(_PROCESS_QUERY_LIMITED_INFORMATION, False, pid)
            if not handle:
                return None
            size = ctypes.c_ulong(1024)
            buffer = ctypes.create_unicode_buffer(size.value)
            if _kernel32.QueryFullProcessImageNameW(handle, 0, buffer, ctypes.byref(size)):
                return buffer.value
            return None
        except OSError:
            return None
        finally:
            if handle:
                try:
                    _kernel32.CloseHandle(handle)
                except OSError:  # pragma: no cover
                    pass

    # -- 窗口枚举 ---------------------------------------------------------
    def list_windows(self, *, include_process_names: bool = True, process_id: int | None = None) -> list[WindowInfo]:
        if self._fake_windows is not None:
            return [w for w in self._fake_windows if process_id is None or w.process_id == process_id]
        if not _IS_WINDOWS or _user32 is None:
            return []
        process_names: dict[int, str] = {}
        try:
            for process in (self.list_processes() if include_process_names else []):
                process_names[process.pid] = process.name
        except OSError:  # pragma: no cover
            process_names = {}
        windows: list[WindowInfo] = []

        def _callback(hwnd: int, _lparam: int) -> bool:  # noqa: ANN001 - ctypes 回调
            try:
                if process_id is not None and window_process_id(hwnd) != process_id:
                    return True
                windows.append(self._describe_window(hwnd, process_names))
            except OSError:
                pass
            return True

        callback = _WNDENUMPROC(_callback)
        try:
            _user32.EnumWindows(callback, 0)
        except OSError:  # pragma: no cover
            pass
        return windows

    def _describe_window(self, hwnd: int, process_names: dict[int, str]) -> WindowInfo:
        title_buffer = ctypes.create_unicode_buffer(512)
        class_buffer = ctypes.create_unicode_buffer(256)
        _user32.GetWindowTextW(hwnd, title_buffer, 512)  # type: ignore[union-attr]
        _user32.GetClassNameW(hwnd, class_buffer, 256)  # type: ignore[union-attr]
        pid = ctypes.c_ulong(0)
        _user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))  # type: ignore[union-attr]
        rect = _RECT()
        got_rect = bool(_user32.GetWindowRect(hwnd, ctypes.byref(rect)))  # type: ignore[union-attr]
        return WindowInfo(
            hwnd=int(hwnd),
            title=title_buffer.value or "",
            class_name=class_buffer.value or "",
            process_id=int(pid.value),
            process_name=process_names.get(int(pid.value), ""),
            rect=(rect.left, rect.top, rect.right, rect.bottom) if got_rect else None,
            visible=bool(_user32.IsWindowVisible(hwnd)),  # type: ignore[union-attr]
            minimized=bool(_user32.IsIconic(hwnd)),  # type: ignore[union-attr]
            dpi_scale=self.get_dpi_scale(hwnd),
        )

    def get_dpi_scale(self, hwnd: int | None) -> float:
        if self._fake_dpi is not None and (hwnd is None or self._fake_windows is not None):
            return float(self._fake_dpi)
        if not _IS_WINDOWS or _user32 is None or hwnd is None:
            return 1.0
        try:
            if hasattr(_user32, "GetDpiForWindow"):
                dpi = int(_user32.GetDpiForWindow(hwnd))
                if dpi > 0:
                    return round(dpi / 96.0, 3)
        except OSError:
            pass
        return 1.0

    # -- 微信窗口定位 -----------------------------------------------------
    def find_main_window(
        self,
        exe_names: Iterable[str] = ("WeChat.exe", "Weixin.exe"),
        titles: Iterable[str] = ("微信", "WeChat", "Weixin"),
        class_names: Iterable[str] = (
            "WeChatMainWndForPC",
            "WeixinMainWndForPC",
            "Qt51514QWindowIcon",
        ),
    ) -> WindowInfo | None:
        """按“进程名 + 类名 + 标题”打分选择微信主窗口，不使用固定坐标。

        登录窗口不是主窗口，直接排除（登录状态由 ``find_login_window`` 判断）。
        """
        exe_lower = {name.lower() for name in exe_names}
        title_list = [title.lower() for title in titles]
        class_set = {name.lower() for name in class_names}
        best: tuple[int, WindowInfo] | None = None
        for window in self.list_windows():
            if _looks_like_login_window(window):
                continue
            if window.process_name.lower() not in exe_lower:
                continue
            # Qt dialogs can have the same class/title as the main window.
            # An owned top-level dialog must never become the canvas root.
            if self._fake_windows is None and _user32 is not None and _user32.GetWindow(window.hwnd, 4):
                continue
            score = 0
            if window.process_name.lower() in exe_lower:
                score += 5
            if window.class_name.lower() in class_set:
                score += 4
            if any(title and title.lower() in window.title.lower() for title in title_list):
                score += 2
            if window.visible:
                score += 3  # A minimized main outranks hidden Qt utility windows.
            if not window.minimized:
                score += 1
            if window.width > 0 and window.height > 0:
                score += 1
            if score < 5:
                continue
            if best is None or score > best[0]:
                best = (score, window)
        return best[1] if best else None

    def find_login_window(self, exe_names: Iterable[str] = ("WeChat.exe", "Weixin.exe")) -> WindowInfo | None:
        exe_lower = {name.lower() for name in exe_names}
        for window in self.list_windows():
            if window.process_name.lower() not in exe_lower:
                continue
            if _looks_like_login_window(window):
                return window
        return None

    # -- 安装检测 ---------------------------------------------------------
    def detect_installation(self, exe_names: Iterable[str] = ("WeChat.exe", "Weixin.exe")) -> WechatInstallation:
        """只读检测微信是否安装；找不到可执行文件时诚实返回 installed=False。"""
        if self._fake_installation is not None:
            return WechatInstallation(
                installed=self._fake_installation.installed,
                exe_path=self._fake_installation.exe_path,
                version=self._fake_installation.version,
                notes=list(self._fake_installation.notes),
            )
        if not _IS_WINDOWS:
            return WechatInstallation(installed=False, notes=["非 Windows 平台：不支持微信桌面自动化"])

        install_dirs, registry_version, notes, leftovers = _scan_uninstall_registry()
        notes = list(notes) + list(leftovers)
        candidates: list[str] = []
        for directory in install_dirs + _default_install_candidates():
            if directory and directory not in candidates:
                candidates.append(directory)

        for directory in candidates:
            for exe_name in exe_names:
                candidate = os.path.join(directory, exe_name)
                if _path_exists_file(candidate):
                    # 版本以可执行文件版本信息为准（注册表可能残留旧版本）。
                    version = _file_version(candidate) or registry_version
                    return WechatInstallation(
                        installed=True,
                        exe_path=normalize_path(candidate),
                        version=version,
                        notes=[f"已找到微信客户端：{candidate}"],
                    )
        if install_dirs:
            notes.append("注册表记录了微信安装目录，但其中没有找到 WeChat.exe/Weixin.exe（可能已卸载残留）")
        else:
            notes.append("未找到微信客户端安装")
        return WechatInstallation(installed=False, notes=notes)

    # -- 屏幕捕获（含独立弹出窗口） ---------------------------------------
    def foreground_belongs_to_process(self, pid: int | None) -> bool:
        """前台窗口是否属于指定进程（编辑器/右键菜单是独立顶层窗口）。"""
        if pid is None:
            return False
        handle = foreground_window()
        if not handle:
            return False
        return window_process_id(handle) == int(pid)
