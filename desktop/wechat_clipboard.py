from __future__ import annotations

import ctypes
import os
import threading
import time
from typing import Any
from .config import ExecutorError
from .uia_controls import _LOGGER


_clipboard_write_state = threading.local()


def _configure_clipboard_api(user32: Any, kernel32: Any) -> None:
    """Declare pointer-sized handles explicitly: ctypes otherwise defaults to int32."""
    pointer = ctypes.c_void_p
    signatures = (
        (user32.CreateWindowExW, [ctypes.c_uint, ctypes.c_wchar_p, ctypes.c_wchar_p,
          ctypes.c_uint, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int,
          pointer, pointer, pointer, pointer], pointer),
        (user32.DestroyWindow, [pointer], ctypes.c_int),
        (user32.OpenClipboard, [pointer], ctypes.c_int),
        (user32.CloseClipboard, [], ctypes.c_int),
        (user32.EmptyClipboard, [], ctypes.c_int),
        (user32.SetClipboardData, [ctypes.c_uint, pointer], pointer),
        (user32.GetClipboardSequenceNumber, [], ctypes.c_uint),
        (kernel32.GlobalAlloc, [ctypes.c_uint, ctypes.c_size_t], pointer),
        (kernel32.GlobalLock, [pointer], pointer),
        (kernel32.GlobalUnlock, [pointer], ctypes.c_int),
        (kernel32.GlobalFree, [pointer], pointer),
    )
    for function, arguments, result in signatures:
        function.argtypes = arguments
        function.restype = result


def _open_clipboard_with_retry(user32: Any, owner: Any) -> bool:
    for attempt in range(20):
        if user32.OpenClipboard(owner):
            return True
        if attempt < 19:
            time.sleep(0.025)
    return False


def _set_clipboard_text(text: str) -> bool:
    """把文本写入剪贴板；失败返回 False（调用方必须停止，不得继续输入）。"""
    if os.name != "nt":
        return False
    user32 = _load_user32()
    kernel32 = _load_kernel32()
    if user32 is None or kernel32 is None:
        return False
    opened = False
    owner = None
    handle = None
    transferred = False
    stage = "initialize"
    _clipboard_write_state.sequence = None
    try:
        _configure_clipboard_api(user32, kernel32)
        # A window owned by this thread is required. OpenClipboard(NULL) followed
        # by EmptyClipboard leaves no owner and can make SetClipboardData fail.
        stage = "create-owner"
        owner = user32.CreateWindowExW(0, "STATIC", "DSH Moments Clipboard", 0,
                                      0, 0, 0, 0, ctypes.c_void_p(-3), None, None, None)
        if not owner:
            raise OSError("CreateWindowExW failed")
        data = text.encode("utf-16-le") + b"\x00\x00"
        stage = "allocate"
        handle = kernel32.GlobalAlloc(0x0002, len(data))
        if not handle:
            raise OSError("GlobalAlloc failed")
        pointer = kernel32.GlobalLock(handle)
        if not pointer:
            raise OSError("GlobalLock failed")
        try:
            ctypes.memmove(pointer, data, len(data))
        finally:
            kernel32.GlobalUnlock(handle)
        stage = "open"
        if not _open_clipboard_with_retry(user32, owner):
            raise OSError("OpenClipboard busy")
        opened = True
        stage = "empty"
        if not user32.EmptyClipboard():
            raise OSError("EmptyClipboard failed")
        stage = "set-data"
        if not user32.SetClipboardData(13, handle):
            raise OSError("SetClipboardData failed")
        transferred = True  # Windows owns the HGLOBAL from this point onwards.
        _clipboard_write_state.sequence = user32.GetClipboardSequenceNumber()
        return True
    except (OSError, ValueError, OverflowError):
        _LOGGER.warning("剪贴板写入失败 stage=%s winerror=%s", stage,
                        getattr(ctypes, "get_last_error", lambda: 0)())
        return False
    finally:
        if opened:
            try:
                user32.CloseClipboard()
            except OSError:  # pragma: no cover
                pass
        if handle and not transferred:
            kernel32.GlobalFree(handle)
        if owner:
            user32.DestroyWindow(owner)


def _clear_clipboard() -> None:
    if os.name != "nt":
        return
    user32 = _load_user32()
    sequence = getattr(_clipboard_write_state, "sequence", None)
    if user32 is None or sequence is None:
        return
    try:
        if _open_clipboard_with_retry(user32, None):
            try:
                # Never erase something the user copied while automation ran.
                if user32.GetClipboardSequenceNumber() == sequence:
                    user32.EmptyClipboard()
            finally:
                user32.CloseClipboard()
    except OSError:
        pass
    finally:
        _clipboard_write_state.sequence = None


def _send_ctrl_v() -> None:
    if os.name != "nt":
        raise ExecutorError("DESKTOP_UNSUPPORTED", "非 Windows 平台不支持键盘模拟")
    user32 = _load_user32()
    if user32 is None:
        raise ExecutorError("DESKTOP_UNSUPPORTED", "无法加载 user32，键盘模拟不可用")
    VK_CONTROL = 0x11
    VK_V = 0x56
    KEYEVENTF_KEYUP = 0x0002
    try:
        user32.keybd_event(VK_CONTROL, 0, 0, 0)
        user32.keybd_event(VK_V, 0, 0, 0)
        user32.keybd_event(VK_V, 0, KEYEVENTF_KEYUP, 0)
        user32.keybd_event(VK_CONTROL, 0, KEYEVENTF_KEYUP, 0)
    except OSError as exc:
        raise ExecutorError("DESKTOP_UNSUPPORTED", "模拟 Ctrl+V 失败") from exc


_user32_module: Any | None = None
_kernel32_module: Any | None = None


def _load_user32() -> Any | None:
    global _user32_module
    if _user32_module is None and os.name == "nt":
        try:
            _user32_module = ctypes.WinDLL("user32", use_last_error=True)
        except OSError:
            _user32_module = False
    return _user32_module or None


def _load_kernel32() -> Any | None:
    global _kernel32_module
    if _kernel32_module is None and os.name == "nt":
        try:
            _kernel32_module = ctypes.WinDLL("kernel32", use_last_error=True)
        except OSError:
            _kernel32_module = False
    return _kernel32_module or None
