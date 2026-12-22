from __future__ import annotations

import ctypes
from .window_win32 import (
    _DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
    _IS_WINDOWS,
    _PROCESS_QUERY_LIMITED_INFORMATION,
    _TOKEN_ELEVATION,
    _TOKEN_QUERY,
    _WTS_CONNECT_STATE,
    _WTS_CURRENT_SESSION,
    _dpi_awareness,
    _kernel32,
    _user32,
)


def ensure_dpi_aware() -> str:
    """把当前进程设为 Per-Monitor-V2 DPI 感知（幂等，返回生效的模式）。

    微信 4.x 的 Qt 界面按物理像素布局，几何 profile 坐标也是物理像素；
    如果进程是 DPI 未感知的（例如直接 `python desktop/server.py`），
    GetWindowRect / SetCursorPos 会被系统按缩放比例二次换算，导致点错位置。
    打包的 EXE 已在 manifest 声明 PerMonitorV2，这里再做一次运行期兜底。
    """
    global _dpi_awareness
    if _dpi_awareness is not None:
        return _dpi_awareness
    if not _IS_WINDOWS or _user32 is None:  # pragma: no cover - 非 Windows
        _dpi_awareness = "unsupported"
        return _dpi_awareness
    # A manifest can already have selected PMv2. Setting it again fails with
    # ACCESS_DENIED; do not call the legacy setter and misreport system-aware.
    def current_awareness():
        try:
            context = _user32.GetThreadDpiAwarenessContext()
            for value, name in ((-4, "per-monitor-v2"), (-3, "per-monitor"), (-2, "system-aware")):
                if _user32.AreDpiAwarenessContextsEqual(context, ctypes.c_void_p(value)):
                    return name
        except (OSError, AttributeError):
            pass
        return None

    existing = current_awareness()
    if existing == "per-monitor-v2":
        _dpi_awareness = existing
        return _dpi_awareness
    try:
        if hasattr(_user32, "SetProcessDpiAwarenessContext") and _user32.SetProcessDpiAwarenessContext(
            ctypes.c_void_p(_DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2)
        ):
            _dpi_awareness = "per-monitor-v2"
            return _dpi_awareness
    except (OSError, AttributeError):  # pragma: no cover - 旧系统
        pass
    existing = current_awareness()
    if existing is not None:
        _dpi_awareness = existing
        return _dpi_awareness
    try:
        if hasattr(_user32, "SetProcessDPIAware") and _user32.SetProcessDPIAware():
            _dpi_awareness = "system-aware"
            return _dpi_awareness
    except (OSError, AttributeError):  # pragma: no cover
        pass
    try:  # pragma: no cover - Win8.1 回退
        _shcore = ctypes.WinDLL("shcore", use_last_error=True)
        if _shcore.SetProcessDpiAwareness(2) == 0:
            _dpi_awareness = "per-monitor"
            return _dpi_awareness
    except (OSError, AttributeError):  # pragma: no cover
        pass
    _dpi_awareness = "unknown"
    return _dpi_awareness


def dpi_awareness() -> str | None:
    """已生效的 DPI 感知模式（未调用 ensure_dpi_aware 时为 None）。"""
    return _dpi_awareness


def foreground_window() -> int | None:
    """当前前台顶层窗口句柄（非 Windows 返回 None）。"""
    if not _IS_WINDOWS or _user32 is None:
        return None
    try:
        handle = _user32.GetForegroundWindow()
    except OSError:  # pragma: no cover
        return None
    return int(handle) if handle else None


def window_process_id(hwnd: int) -> int | None:
    """窗口所属进程 PID；读不到返回 None。"""
    if not _IS_WINDOWS or _user32 is None:
        return None
    try:
        pid = ctypes.c_ulong(0)
        _user32.GetWindowThreadProcessId(ctypes.c_void_p(int(hwnd)), ctypes.byref(pid))
    except OSError:  # pragma: no cover
        return None
    return int(pid.value) or None


def process_is_elevated(pid: int) -> bool | None:
    """目标进程是否以管理员（高完整性）运行。

    返回 True/False；无法查询（权限不足/进程已退出）返回 None，调用方必须把
    None 当作“无法确认”，不能当作未提权。
    """
    if not _IS_WINDOWS or _kernel32 is None:  # pragma: no cover - 非 Windows
        return None
    handle = None
    token = None
    try:
        handle = _kernel32.OpenProcess(_PROCESS_QUERY_LIMITED_INFORMATION, False, int(pid))
        if not handle:
            return None
        advapi32 = ctypes.WinDLL("advapi32", use_last_error=True)
        token = ctypes.c_void_p()
        if not advapi32.OpenProcessToken(ctypes.c_void_p(handle), _TOKEN_QUERY, ctypes.byref(token)):
            return None
        info = ctypes.c_int(0)
        returned = ctypes.c_ulong(0)
        if not advapi32.GetTokenInformation(
            token,
            _TOKEN_ELEVATION,
            ctypes.byref(info),
            ctypes.sizeof(info),
            ctypes.byref(returned),
        ):
            return None
        return bool(info.value)
    except OSError:  # pragma: no cover
        return None
    finally:
        try:
            if token:
                _kernel32.CloseHandle(token)
            if handle:
                _kernel32.CloseHandle(ctypes.c_void_p(handle))
        except OSError:  # pragma: no cover
            pass


def _query_session_connect_state() -> int | None:
    """查询当前 WTS 会话连接状态；失败返回 None（不阻断）。"""
    if not _IS_WINDOWS:
        return None
    try:
        wtsapi = ctypes.WinDLL("wtsapi32", use_last_error=True)
        buffer = ctypes.c_void_p()
        size = ctypes.c_ulong(0)
        wtsapi.WTSQuerySessionInformationW.argtypes = [
            ctypes.c_void_p,
            ctypes.c_ulong,
            ctypes.c_int,
            ctypes.POINTER(ctypes.c_void_p),
            ctypes.POINTER(ctypes.c_ulong),
        ]
        wtsapi.WTSQuerySessionInformationW.restype = ctypes.c_bool
        wtsapi.WTSFreeMemory.argtypes = [ctypes.c_void_p]
        if not wtsapi.WTSQuerySessionInformationW(None, _WTS_CURRENT_SESSION, _WTS_CONNECT_STATE, ctypes.byref(buffer), ctypes.byref(size)):
            return None
        if not buffer.value:
            return None
        try:
            return int(ctypes.cast(buffer, ctypes.POINTER(ctypes.c_int)).contents.value)
        finally:
            wtsapi.WTSFreeMemory(buffer)
    except Exception:
        return None
