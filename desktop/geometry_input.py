from __future__ import annotations

import abc
import ctypes
import os
import time
from ctypes import wintypes
from typing import Any, Callable
from .config import ExecutorError
from .geometry_profile import normalization_plan
from .window_locator import foreground_window


class InputController(abc.ABC):
    """鼠标输入抽象（不提供任何键盘注入接口）。"""

    @property
    @abc.abstractmethod
    def available(self) -> bool: ...

    @abc.abstractmethod
    def focus_window(self, hwnd: int, *, minimized: bool = False) -> None: ...

    @abc.abstractmethod
    def move(self, x: int, y: int) -> None: ...

    @abc.abstractmethod
    def click(self, x: int, y: int) -> None: ...

    @abc.abstractmethod
    def right_click(self, x: int, y: int) -> None: ...

    @abc.abstractmethod
    def long_press(self, x: int, y: int, duration_ms: int) -> None: ...

    def normalize_window(self, hwnd: int, logical_width: int, logical_height: int) -> dict:
        raise ExecutorError("DESKTOP_UNSUPPORTED", "当前输入控制器不支持统一微信窗口尺寸")


class _MonitorInfo(ctypes.Structure):
    _fields_ = [("cbSize", wintypes.DWORD), ("rcMonitor", wintypes.RECT),
                ("rcWork", wintypes.RECT), ("dwFlags", wintypes.DWORD)]


class Win32InputController(InputController):
    """ctypes 实现的鼠标输入（SetForegroundWindow/ShowWindow/SetWindowPos/鼠标事件）。"""

    _SW_RESTORE = 9
    _SW_SHOW = 5
    _HWND_TOP = 0
    _SWP_NOSIZE = 0x0001
    _SWP_NOMOVE = 0x0002
    _SWP_SHOWWINDOW = 0x0040
    _MOUSEEVENTF_LEFTDOWN = 0x0002
    _MOUSEEVENTF_LEFTUP = 0x0004
    _MOUSEEVENTF_RIGHTDOWN = 0x0008
    _MOUSEEVENTF_RIGHTUP = 0x0010

    def __init__(self, *, sleep_fn: Callable[[float], None] = time.sleep) -> None:
        self._sleep = sleep_fn
        self._user32 = None
        if os.name == "nt":
            try:
                self._user32 = ctypes.WinDLL("user32", use_last_error=True)
                self._user32.SetCursorPos.argtypes = [ctypes.c_int, ctypes.c_int]
                self._user32.SetCursorPos.restype = ctypes.c_bool
                self._user32.mouse_event.argtypes = [
                    ctypes.c_ulong,
                    ctypes.c_long,
                    ctypes.c_long,
                    ctypes.c_ulong,
                    ctypes.c_void_p,
                ]
                self._user32.SetForegroundWindow.argtypes = [ctypes.c_void_p]
                self._user32.SetForegroundWindow.restype = ctypes.c_bool
                self._user32.ShowWindow.argtypes = [ctypes.c_void_p, ctypes.c_int]
                self._user32.ShowWindow.restype = ctypes.c_bool
                self._user32.SetWindowPos.argtypes = [
                    ctypes.c_void_p,
                    ctypes.c_void_p,
                    ctypes.c_int,
                    ctypes.c_int,
                    ctypes.c_int,
                    ctypes.c_int,
                    ctypes.c_uint,
                ]
                self._user32.SetWindowPos.restype = ctypes.c_bool
                self._user32.MonitorFromWindow.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
                self._user32.MonitorFromWindow.restype = ctypes.c_void_p
                self._user32.GetMonitorInfoW.argtypes = [ctypes.c_void_p, ctypes.POINTER(_MonitorInfo)]
                self._user32.GetMonitorInfoW.restype = ctypes.c_bool
                self._user32.GetDpiForWindow.argtypes = [ctypes.c_void_p]
                self._user32.GetDpiForWindow.restype = ctypes.c_uint
            except OSError:  # pragma: no cover - 极端环境
                self._user32 = None

    @property
    def available(self) -> bool:
        return self._user32 is not None

    def _require(self) -> Any:
        if self._user32 is None:
            raise ExecutorError("DESKTOP_UNSUPPORTED", "非 Windows 平台或 user32 不可用，无法执行鼠标输入")
        return self._user32

    def normalize_window(self, hwnd: int, logical_width: int, logical_height: int) -> dict:
        """把主窗口调整为已知 profile 的物理像素尺寸（DPI 只记录，不缩放）。"""
        user32 = self._require()
        user32.ShowWindow(hwnd, self._SW_RESTORE)
        monitor = user32.MonitorFromWindow(hwnd, 2)
        info = _MonitorInfo(); info.cbSize = ctypes.sizeof(info)
        if not monitor or not user32.GetMonitorInfoW(monitor, ctypes.byref(info)):
            raise ExecutorError("WINDOW_BLOCKED", "无法读取微信所在显示器的可用区域，未调整窗口")
        dpi = int(user32.GetDpiForWindow(hwnd)) if hasattr(user32, "GetDpiForWindow") else 0
        plan = normalization_plan(
            (info.rcWork.left, info.rcWork.top, info.rcWork.right, info.rcWork.bottom),
            logical_width,
            logical_height,
        )
        plan["dpi"] = dpi
        plan["dpiScale"] = round(dpi / 96.0, 3) if dpi else 1.0
        if not user32.SetWindowPos(hwnd, None, *plan["rect"], 0x0004 | 0x0010 | self._SWP_SHOWWINDOW):
            raise ExecutorError("WINDOW_BLOCKED", "微信拒绝调整窗口尺寸，已停止后续操作")
        return plan

    def focus_window(self, hwnd: int, *, minimized: bool = False) -> None:
        user32 = self._require()
        try:
            if minimized:
                user32.ShowWindow(hwnd, self._SW_RESTORE)
            else:
                user32.ShowWindow(hwnd, self._SW_SHOW)
            user32.SetForegroundWindow(hwnd)
            user32.SetWindowPos(
                hwnd,
                self._HWND_TOP,
                0,
                0,
                0,
                0,
                self._SWP_NOMOVE | self._SWP_NOSIZE | self._SWP_SHOWWINDOW,
            )
        except OSError as exc:
            raise ExecutorError("WINDOW_BLOCKED", "无法把微信窗口置前，已停止操作") from exc
        # SetForegroundWindow 可能被前台锁拒绝：用 AttachThreadInput 再试一次并验证。
        if not self._is_foreground(hwnd):
            self._attach_thread_input_foreground(hwnd)
        if not self._is_foreground(hwnd):
            raise ExecutorError(
                "WINDOW_BLOCKED",
                "微信窗口未能切到前台（可能被系统前台锁或其他窗口占用），已停止操作；未点击发表",
            )

    @staticmethod
    def _is_foreground(hwnd: int) -> bool:
        handle = foreground_window()
        return bool(handle) and int(handle) == int(hwnd)

    def _attach_thread_input_foreground(self, hwnd: int) -> None:
        user32 = self._require()
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        foreground = foreground_window()
        if not foreground:
            return
        try:
            foreground_thread = user32.GetWindowThreadProcessId(ctypes.c_void_p(int(foreground)), None)
            current_thread = kernel32.GetCurrentThreadId()
            user32.AttachThreadInput(current_thread, foreground_thread, True)
            try:
                user32.BringWindowToTop(ctypes.c_void_p(int(hwnd)))
                user32.SetForegroundWindow(ctypes.c_void_p(int(hwnd)))
                user32.SetActiveWindow(ctypes.c_void_p(int(hwnd)))
            finally:
                user32.AttachThreadInput(current_thread, foreground_thread, False)
        except OSError:  # pragma: no cover - 尽力而为，由调用方验证结果
            return

    def move(self, x: int, y: int) -> None:
        user32 = self._require()
        if not user32.SetCursorPos(int(x), int(y)):
            raise ExecutorError("WINDOW_BLOCKED", "鼠标移动失败（可能被 UAC/安全桌面拦截）")

    def _button(self, down_flag: int, up_flag: int) -> None:
        user32 = self._require()
        user32.mouse_event(down_flag, 0, 0, 0, None)
        user32.mouse_event(up_flag, 0, 0, 0, None)

    def click(self, x: int, y: int) -> None:
        self.move(x, y)
        self._button(self._MOUSEEVENTF_LEFTDOWN, self._MOUSEEVENTF_LEFTUP)

    def right_click(self, x: int, y: int) -> None:
        self.move(x, y)
        self._button(self._MOUSEEVENTF_RIGHTDOWN, self._MOUSEEVENTF_RIGHTUP)

    def long_press(self, x: int, y: int, duration_ms: int) -> None:
        if duration_ms < 900:
            raise ExecutorError("BAD_REQUEST", "长按时间不得少于 900ms（单击会打开图片模式）")
        self.move(x, y)
        user32 = self._require()
        user32.mouse_event(self._MOUSEEVENTF_LEFTDOWN, 0, 0, 0, None)
        try:
            self._sleep(duration_ms / 1000.0)
        finally:
            user32.mouse_event(self._MOUSEEVENTF_LEFTUP, 0, 0, 0, None)


class ClipboardController(abc.ABC):
    """剪贴板抽象（只用于纯文字粘贴）。"""

    @abc.abstractmethod
    def set_text(self, text: str) -> bool: ...

    @abc.abstractmethod
    def clear(self) -> None: ...


class Win32Clipboard(ClipboardController):
    """ctypes 剪贴板实现；复用 wechat_driver 中的 CF_UNICODETEXT 逻辑。"""

    def set_text(self, text: str) -> bool:
        from .wechat_driver import _set_clipboard_text

        return bool(_set_clipboard_text(text))

    def clear(self) -> None:
        from .wechat_driver import _clear_clipboard

        _clear_clipboard()


def is_admin() -> bool:
    """当前进程是否具备管理员权限（Windows）。"""
    if os.name != "nt":
        return False
    try:
        return bool(ctypes.windll.shell32.IsUserAnAdmin())
    except Exception:
        return False
