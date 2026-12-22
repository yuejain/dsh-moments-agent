from __future__ import annotations

import ctypes
import threading
import uuid
from ctypes import wintypes
from . import window_locator as wl
from .config import ExecutorError


STYLE_MASK = 0x00080000 | 0x00000020 | 0x08000000  # layered, transparent, noactivate


class Placement(ctypes.Structure):
    _fields_ = [('length', wintypes.UINT), ('flags', wintypes.UINT), ('showCmd', wintypes.UINT),
                ('minPosition', wintypes.POINT), ('maxPosition', wintypes.POINT), ('normalPosition', wintypes.RECT)]


class WindowVeil:
    """Snapshot before mutation; caller owns rollback even on partial failure."""
    def __init__(self):
        self.cloak = None
        self.original_snapshot = None
        self.api = wl._user32
        if self.api is None:
            raise ExecutorError('DESKTOP_UNSUPPORTED', '隐身会话仅支持 Windows')
        self.get_style = getattr(self.api, 'GetWindowLongPtrW', self.api.GetWindowLongW)
        self.set_style = getattr(self.api, 'SetWindowLongPtrW', self.api.SetWindowLongW)
        self.get_style.argtypes = [wintypes.HWND, ctypes.c_int]
        self.get_style.restype = ctypes.c_ssize_t
        self.set_style.argtypes = [wintypes.HWND, ctypes.c_int, ctypes.c_ssize_t]
        self.set_style.restype = ctypes.c_ssize_t
        self.api.GetLayeredWindowAttributes.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD),
                                                       ctypes.POINTER(wintypes.BYTE), ctypes.POINTER(wintypes.DWORD)]
        self.api.GetLayeredWindowAttributes.restype = wintypes.BOOL
        self.api.SetLayeredWindowAttributes.argtypes = [wintypes.HWND, wintypes.DWORD, wintypes.BYTE, wintypes.DWORD]
        self.api.SetLayeredWindowAttributes.restype = wintypes.BOOL
        self.property_name = 'DSHMomentsQuiet-' + uuid.uuid4().hex
        self.placement_api = ctypes.WinDLL('user32', use_last_error=True)
        for name in ('GetWindowPlacement', 'SetWindowPlacement'):
            fn = getattr(self.placement_api, name)
            fn.argtypes, fn.restype = [wintypes.HWND, ctypes.POINTER(Placement)], wintypes.BOOL
        for name, args, result in (
            ('SetPropW', [wintypes.HWND, wintypes.LPCWSTR, wintypes.HANDLE], wintypes.BOOL),
            ('GetPropW', [wintypes.HWND, wintypes.LPCWSTR], wintypes.HANDLE),
            ('RemovePropW', [wintypes.HWND, wintypes.LPCWSTR], wintypes.HANDLE),
        ):
            function = getattr(self.api, name)
            function.argtypes, function.restype = args, result

    def snapshot(self, window):
        if self.original_snapshot is not None and self.owns(window):
            saved = self.original_snapshot(window)
            if saved is None:
                raise ExecutorError('WINDOW_BLOCKED', '原生隐身窗口缺少恢复日志')
            return saved
        style = self._read_style(window.hwnd)
        attrs = None
        if style & 0x80000:
            color, alpha, flags = wintypes.DWORD(), wintypes.BYTE(), wintypes.DWORD()
            if not self.api.GetLayeredWindowAttributes(window.hwnd, ctypes.byref(color), ctypes.byref(alpha), ctypes.byref(flags)):
                if self.cloak is None:
                    raise ExecutorError('WINDOW_BLOCKED', '逐像素分层窗口需要原生遮蔽支持')
                # UpdateLayeredWindow surfaces have no retrievable global alpha.
                # Preserve that rendering mode; cloak in the owning process.
                return style, ('dwm', self.cloaked(window))
            attrs = color.value, alpha.value, flags.value
        return style, attrs

    def cloaked(self, window):
        api = ctypes.WinDLL('dwmapi')
        fn = api.DwmGetWindowAttribute
        fn.argtypes = [wintypes.HWND, wintypes.DWORD, ctypes.c_void_p, wintypes.DWORD]
        fn.restype = ctypes.c_long
        value = wintypes.DWORD()
        if fn(window.hwnd, 14, ctypes.byref(value), 4) != 0:
            raise ExecutorError('WINDOW_BLOCKED', '无法读取窗口遮蔽状态')
        return value.value

    def _read_style(self, hwnd):
        ctypes.set_last_error(0)
        value = self.get_style(hwnd, -20)
        if not value and ctypes.get_last_error():
            raise ExecutorError('WINDOW_BLOCKED', '无法读取窗口原始样式')
        return value

    def _style(self, hwnd, value):
        ctypes.set_last_error(0)
        if not self.set_style(hwnd, -20, value) and ctypes.get_last_error():
            raise ExecutorError('WINDOW_BLOCKED', 'Windows 拒绝修改窗口样式')

    def conceal(self, window, snapshot):
        # Window properties die with HWND destruction, unlike a PID/class check.
        if not self.api.SetPropW(window.hwnd, self.property_name, 1):
            raise ExecutorError('WINDOW_BLOCKED', '无法标记隐身窗口身份，未修改样式')
        if snapshot[1] is not None and snapshot[1][0] == 'dwm':
            self._style(window.hwnd, snapshot[0] | 0x08000020)
            self.cloak(window.hwnd, True)
            if not self.cloaked(window) & 1:
                raise ExecutorError('WINDOW_BLOCKED', '窗口遮蔽校验失败')
            return
        self._style(window.hwnd, snapshot[0] | STYLE_MASK)
        if not self.api.SetLayeredWindowAttributes(window.hwnd, 0, 0, 2):
            raise ExecutorError('WINDOW_BLOCKED', '窗口透明化失败')

    def restore(self, window, snapshot):
        if not self.api.GetPropW(window.hwnd, self.property_name):
            return  # destroyed/reused HWND, or conceal never started
        style, attrs = snapshot
        current = self._read_style(window.hwnd)
        # Preserve unrelated style changes made by the application meanwhile.
        self._style(window.hwnd, (current & ~STYLE_MASK) | (style & STYLE_MASK))
        if attrs is not None and attrs[0] == 'dwm':
            self.cloak(window.hwnd, bool(attrs[1] & 1))
            if (self.cloaked(window) & 1) != (attrs[1] & 1):
                raise ExecutorError('WINDOW_BLOCKED', '窗口遮蔽恢复校验失败')
        elif attrs is not None and not self.api.SetLayeredWindowAttributes(window.hwnd, *attrs):
            raise ExecutorError('WINDOW_BLOCKED', '窗口透明度恢复失败，需要人工恢复')
        if (self._read_style(window.hwnd) & STYLE_MASK) != (style & STYLE_MASK):
            raise ExecutorError('WINDOW_BLOCKED', '窗口样式恢复校验失败')
        self.api.RemovePropW(window.hwnd, self.property_name)

    def owns(self, window):
        return bool(self.api.GetPropW(window.hwnd, self.property_name))

    def placement(self, window):
        value = Placement(length=ctypes.sizeof(Placement))
        if not self.placement_api.GetWindowPlacement(window.hwnd, ctypes.byref(value)):
            raise ExecutorError('WINDOW_BLOCKED', '无法保存最小化前的窗口位置')
        return bytes(value)

    def apply_placement(self, window, saved, *, restore_minimized=False):
        value = Placement.from_buffer_copy(saved)
        value.showCmd = 7 if restore_minimized else 4  # SHOWMINNOACTIVE / SHOWNOACTIVATE
        if not self.placement_api.SetWindowPlacement(window.hwnd, ctypes.byref(value)):
            raise ExecutorError('WINDOW_BLOCKED', '非激活窗口恢复失败')


class WindowWatcher:
    """Process-scoped WinEvent CREATE/SHOW + 10 ms polling fallback.

    OUTOFCONTEXT callbacks are asynchronous, so zero flicker is not promised.
    The hook thread owns its message pump and unhooks before returning.
    """
    def __init__(self, pid, callback):
        self.pid, self.callback = pid, callback
        self.stop_event, self.ready = threading.Event(), threading.Event()
        self.thread = None
        self.error = None
        self.hooked = False

    def start(self):
        self.thread = threading.Thread(target=self._run, name='moments-window-watch', daemon=True)
        self.thread.start()
        if not self.ready.wait(2):
            self.stop()
            raise ExecutorError('WINDOW_BLOCKED', '新窗口监听启动超时')
        self.check()

    def check(self):
        if self.error is not None:
            raise ExecutorError('WINDOW_BLOCKED', '新窗口监听失败，已停止后台操作') from self.error

    def stop(self):
        self.stop_event.set()
        if self.thread is not None:
            self.thread.join(3)
            if self.thread.is_alive():
                raise ExecutorError('WINDOW_BLOCKED', '新窗口监听未退出')

    def _run(self):
        hook = None
        try:
            api = ctypes.WinDLL('user32', use_last_error=True)
            callback_type = ctypes.WINFUNCTYPE(None, wintypes.HANDLE, wintypes.DWORD,
                wintypes.HWND, ctypes.c_long, ctypes.c_long, wintypes.DWORD, wintypes.DWORD)
            def event(_hook, event_id, hwnd, obj, child, _thread, _time):
                if hwnd and obj == 0 and child == 0 and event_id in (0x8000, 0x8002):
                    try:
                        self.callback()
                    except Exception as exc:
                        self.error = exc
                        self.stop_event.set()
            proc = callback_type(event)
            api.SetWinEventHook.argtypes = [wintypes.DWORD, wintypes.DWORD, wintypes.HMODULE,
                callback_type, wintypes.DWORD, wintypes.DWORD, wintypes.DWORD]
            api.SetWinEventHook.restype = wintypes.HANDLE
            api.UnhookWinEvent.argtypes = [wintypes.HANDLE]
            api.UnhookWinEvent.restype = wintypes.BOOL
            api.PeekMessageW.argtypes = [ctypes.POINTER(wintypes.MSG), wintypes.HWND,
                                        wintypes.UINT, wintypes.UINT, wintypes.UINT]
            api.PeekMessageW.restype = wintypes.BOOL
            api.TranslateMessage.argtypes = [ctypes.POINTER(wintypes.MSG)]
            api.DispatchMessageW.argtypes = [ctypes.POINTER(wintypes.MSG)]
            api.DispatchMessageW.restype = ctypes.c_ssize_t
            hook = api.SetWinEventHook(0x8000, 0x8002, None, proc, self.pid, 0, 0)
            self.hooked = bool(hook)
            self.callback()
            self.ready.set()
            msg = wintypes.MSG()
            while not self.stop_event.is_set():
                while api.PeekMessageW(ctypes.byref(msg), None, 0, 0, 1):
                    api.TranslateMessage(ctypes.byref(msg))
                    api.DispatchMessageW(ctypes.byref(msg))
                self.callback()
                self.stop_event.wait(.01)
        except Exception as exc:
            self.error = exc
        finally:
            if hook:
                api.UnhookWinEvent(hook)
            self.ready.set()
