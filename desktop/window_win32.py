from __future__ import annotations

import ctypes
import os


_IS_WINDOWS = os.name == "nt"
_PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
_TH32CS_SNAPPROCESS = 0x00000002
_DESKTOP_READOBJECTS = 0x0001
_SM_REMOTESESSION = 0x1000
_DIB_RGB_COLORS = 0
_PW_RENDERFULLCONTENT = 0x00000002
_WTS_CURRENT_SESSION = 0xFFFFFFFF
_WTS_CONNECT_STATE = 8
_WTS_ACTIVE = 0
_WTS_DISCONNECTED = 4
_ERROR_ACCESS_DENIED = 5
_ERROR_INVALID_HANDLE = 6
_HANDLE_INVALID = ctypes.c_void_p(-1).value


if _IS_WINDOWS:
    try:
        _user32 = ctypes.WinDLL("user32", use_last_error=True)
        _kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        _gdi32 = ctypes.WinDLL("gdi32", use_last_error=True)
    except OSError:  # pragma: no cover - 极端环境
        _user32 = _kernel32 = _gdi32 = None
        _IS_WINDOWS = False
else:  # pragma: no cover - 非 Windows 平台仅用于导入健壮性
    _user32 = _kernel32 = _gdi32 = None


class _RECT(ctypes.Structure):
    _fields_ = [
        ("left", ctypes.c_long),
        ("top", ctypes.c_long),
        ("right", ctypes.c_long),
        ("bottom", ctypes.c_long),
    ]


class _PROCESSENTRY32W(ctypes.Structure):
    _fields_ = [
        ("dwSize", ctypes.c_ulong),
        ("cntUsage", ctypes.c_ulong),
        ("th32ProcessID", ctypes.c_ulong),
        ("th32DefaultHeapID", ctypes.c_void_p),
        ("th32ModuleID", ctypes.c_ulong),
        ("cntThreads", ctypes.c_ulong),
        ("th32ParentProcessID", ctypes.c_ulong),
        ("pcPriClassBase", ctypes.c_long),
        ("dwFlags", ctypes.c_ulong),
        ("szExeFile", ctypes.c_wchar * 260),
    ]


class _BITMAPINFOHEADER(ctypes.Structure):
    _fields_ = [
        ("biSize", ctypes.c_ulong),
        ("biWidth", ctypes.c_long),
        ("biHeight", ctypes.c_long),
        ("biPlanes", ctypes.c_ushort),
        ("biBitCount", ctypes.c_ushort),
        ("biCompression", ctypes.c_ulong),
        ("biSizeImage", ctypes.c_ulong),
        ("biXPelsPerMeter", ctypes.c_long),
        ("biYPelsPerMeter", ctypes.c_long),
        ("biClrUsed", ctypes.c_ulong),
        ("biClrImportant", ctypes.c_ulong),
    ]


class _BITMAPINFO(ctypes.Structure):
    _fields_ = [("bmiHeader", _BITMAPINFOHEADER), ("bmiColors", ctypes.c_ulong * 1)]


_WNDENUMPROC = None

if _IS_WINDOWS and _user32 is not None and _kernel32 is not None and _gdi32 is not None:
    try:
        _WNDENUMPROC = ctypes.WINFUNCTYPE(ctypes.c_bool, ctypes.c_void_p, ctypes.c_ssize_t)
        _user32.EnumWindows.argtypes = [_WNDENUMPROC, ctypes.c_ssize_t]
        _user32.EnumWindows.restype = ctypes.c_bool
        _user32.GetWindowTextLengthW.argtypes = [ctypes.c_void_p]
        _user32.GetWindowTextLengthW.restype = ctypes.c_int
        _user32.GetWindowTextW.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p, ctypes.c_int]
        _user32.GetWindowTextW.restype = ctypes.c_int
        _user32.GetClassNameW.argtypes = [ctypes.c_void_p, ctypes.c_wchar_p, ctypes.c_int]
        _user32.GetClassNameW.restype = ctypes.c_int
        _user32.GetWindowRect.argtypes = [ctypes.c_void_p, ctypes.POINTER(_RECT)]
        _user32.GetWindowRect.restype = ctypes.c_bool
        _user32.GetWindowThreadProcessId.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_ulong)]
        _user32.GetWindowThreadProcessId.restype = ctypes.c_ulong
        _user32.IsWindowVisible.argtypes = [ctypes.c_void_p]
        _user32.IsWindowVisible.restype = ctypes.c_bool
        _user32.IsIconic.argtypes = [ctypes.c_void_p]
        _user32.IsIconic.restype = ctypes.c_bool
        _user32.GetWindow.argtypes = [ctypes.c_void_p, ctypes.c_uint]
        _user32.GetWindow.restype = ctypes.c_void_p
        _user32.OpenInputDesktop.argtypes = [ctypes.c_ulong, ctypes.c_bool, ctypes.c_ulong]
        _user32.OpenInputDesktop.restype = ctypes.c_void_p
        _kernel32.GetCurrentThreadId.argtypes = []
        _kernel32.GetCurrentThreadId.restype = ctypes.c_ulong
        _user32.GetThreadDesktop.argtypes = [ctypes.c_ulong]
        _user32.GetThreadDesktop.restype = ctypes.c_void_p
        _user32.GetUserObjectInformationW.argtypes = [
            ctypes.c_void_p, ctypes.c_int, ctypes.c_void_p, ctypes.c_ulong, ctypes.POINTER(ctypes.c_ulong)
        ]
        _user32.GetUserObjectInformationW.restype = ctypes.c_int
        _user32.CloseDesktop.argtypes = [ctypes.c_void_p]
        _user32.CloseDesktop.restype = ctypes.c_bool
        _user32.GetSystemMetrics.argtypes = [ctypes.c_int]
        _user32.GetSystemMetrics.restype = ctypes.c_int
        _user32.PrintWindow.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint]
        _user32.PrintWindow.restype = ctypes.c_bool
        _user32.GetWindowDC.argtypes = [ctypes.c_void_p]
        _user32.GetWindowDC.restype = ctypes.c_void_p
        _user32.GetDC.argtypes = [ctypes.c_void_p]
        _user32.GetDC.restype = ctypes.c_void_p
        _user32.ReleaseDC.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
        _user32.ReleaseDC.restype = ctypes.c_int
        _user32.GetForegroundWindow.argtypes = []
        _user32.GetForegroundWindow.restype = ctypes.c_void_p
        if hasattr(_user32, "GetDpiForWindow"):
            _user32.GetDpiForWindow.argtypes = [ctypes.c_void_p]
            _user32.GetDpiForWindow.restype = ctypes.c_uint
        if hasattr(_user32, "SetProcessDpiAwarenessContext"):
            _user32.SetProcessDpiAwarenessContext.argtypes = [ctypes.c_void_p]
            _user32.SetProcessDpiAwarenessContext.restype = ctypes.c_bool
        if hasattr(_user32, "GetThreadDpiAwarenessContext"):
            _user32.GetThreadDpiAwarenessContext.argtypes = []
            _user32.GetThreadDpiAwarenessContext.restype = ctypes.c_void_p
            _user32.AreDpiAwarenessContextsEqual.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
            _user32.AreDpiAwarenessContextsEqual.restype = ctypes.c_bool
        if hasattr(_user32, "SetProcessDPIAware"):
            _user32.SetProcessDPIAware.argtypes = []
            _user32.SetProcessDPIAware.restype = ctypes.c_bool

        _kernel32.CreateToolhelp32Snapshot.argtypes = [ctypes.c_ulong, ctypes.c_ulong]
        _kernel32.CreateToolhelp32Snapshot.restype = ctypes.c_void_p
        _kernel32.GetLogicalDrives.argtypes = []
        _kernel32.GetLogicalDrives.restype = ctypes.c_ulong
        _kernel32.Process32FirstW.argtypes = [ctypes.c_void_p, ctypes.POINTER(_PROCESSENTRY32W)]
        _kernel32.Process32FirstW.restype = ctypes.c_bool
        _kernel32.Process32NextW.argtypes = [ctypes.c_void_p, ctypes.POINTER(_PROCESSENTRY32W)]
        _kernel32.Process32NextW.restype = ctypes.c_bool
        _kernel32.OpenProcess.argtypes = [ctypes.c_ulong, ctypes.c_bool, ctypes.c_ulong]
        _kernel32.OpenProcess.restype = ctypes.c_void_p
        _kernel32.QueryFullProcessImageNameW.argtypes = [
            ctypes.c_void_p,
            ctypes.c_ulong,
            ctypes.c_wchar_p,
            ctypes.POINTER(ctypes.c_ulong),
        ]
        _kernel32.QueryFullProcessImageNameW.restype = ctypes.c_bool
        _kernel32.CloseHandle.argtypes = [ctypes.c_void_p]
        _kernel32.CloseHandle.restype = ctypes.c_bool

        _gdi32.CreateCompatibleDC.argtypes = [ctypes.c_void_p]
        _gdi32.CreateCompatibleDC.restype = ctypes.c_void_p
        _gdi32.BitBlt.argtypes = [
            ctypes.c_void_p,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_void_p,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_uint,
        ]
        _gdi32.BitBlt.restype = ctypes.c_bool
        _gdi32.CreateCompatibleBitmap.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int]
        _gdi32.CreateCompatibleBitmap.restype = ctypes.c_void_p
        _gdi32.SelectObject.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
        _gdi32.SelectObject.restype = ctypes.c_void_p
        _gdi32.GetDIBits.argtypes = [
            ctypes.c_void_p,
            ctypes.c_void_p,
            ctypes.c_uint,
            ctypes.c_uint,
            ctypes.c_void_p,
            ctypes.POINTER(_BITMAPINFO),
            ctypes.c_uint,
        ]
        _gdi32.GetDIBits.restype = ctypes.c_int
        _gdi32.DeleteObject.argtypes = [ctypes.c_void_p]
        _gdi32.DeleteObject.restype = ctypes.c_bool
        _gdi32.DeleteDC.argtypes = [ctypes.c_void_p]
        _gdi32.DeleteDC.restype = ctypes.c_bool
    except Exception:  # pragma: no cover - 仅防御异常 ctypes 绑定
        _IS_WINDOWS = False
        _user32 = _kernel32 = _gdi32 = None


_SRCCOPY = 0x00CC0020
_DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 = -4
_TOKEN_QUERY = 0x0008
_TOKEN_ELEVATION = 20
_dpi_awareness: str | None = None
