"""Native pre-activation veto for the target's existing GUI threads.

Only target threads are hooked. A WM_NULL handshake verifies the DLL runs in
the target before input is enabled. No activation/foreground restoration calls.
"""
import ctypes
from ctypes import wintypes
from pathlib import Path
import threading
import time

from .config import ExecutorError
from . import window_locator as wl


class FocusGuard:
    def __init__(self, locator, pid, *, dll_path=None, property_name=None):
        self.locator, self.pid = locator, pid
        self.property_name = property_name
        self.api = ctypes.WinDLL('user32', use_last_error=True)
        self.kernel = ctypes.WinDLL('kernel32', use_last_error=True)
        path = Path(dll_path) if dll_path else Path(__file__).with_name('native') / 'dsh_focus_guard_x64.dll'
        if ctypes.sizeof(ctypes.c_void_p) != 8 or not path.is_file():
            raise ExecutorError('DESKTOP_UNSUPPORTED', '隐身模式需要 x64 原生焦点防护模块，请重新构建客户端')
        self.dll = ctypes.WinDLL(str(path.resolve()), use_last_error=True)
        for name, args, result in (
            ('BeginGuard', [wintypes.DWORD], wintypes.BOOL), ('EndGuard', [], None),
            ('Heartbeat', [], None), ('BlockedCount', [], wintypes.DWORD),
            ('AcknowledgedCount', [], wintypes.DWORD),
            ('SetCloak', [wintypes.HWND, wintypes.BOOL], ctypes.c_long),
            ('RecoveryAlive', [], wintypes.BOOL),
            ('RecordRecovery', [ctypes.c_void_p], wintypes.BOOL),
            ('ReadRecovery', [wintypes.HWND, ctypes.c_void_p], wintypes.BOOL),
            ('SetRecoveryMarker', [wintypes.LPCWSTR], wintypes.BOOL),
            ('PreHiddenCount', [], wintypes.DWORD), ('PreHideErrors', [], wintypes.DWORD),
        ):
            function = getattr(self.dll, name)
            function.argtypes, function.restype = args, result
        for name, args, result in (
            ('SetWindowsHookExW', [ctypes.c_int, ctypes.c_void_p, wintypes.HINSTANCE, wintypes.DWORD], wintypes.HHOOK),
            ('UnhookWindowsHookEx', [wintypes.HHOOK], wintypes.BOOL),
            ('SendMessageTimeoutW', [wintypes.HWND, wintypes.UINT, ctypes.c_size_t, ctypes.c_ssize_t,
                                    wintypes.UINT, wintypes.UINT, ctypes.POINTER(ctypes.c_size_t)], ctypes.c_ssize_t),
            ('GetWindowThreadProcessId', [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)], wintypes.DWORD),
        ):
            function = getattr(self.api, name)
            function.argtypes, function.restype = args, result
        self.kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        self.kernel.OpenProcess.restype = wintypes.HANDLE
        self.kernel.CloseHandle.argtypes = [wintypes.HANDLE]
        self.kernel.IsWow64Process2.argtypes = [wintypes.HANDLE, ctypes.POINTER(wintypes.USHORT), ctypes.POINTER(wintypes.USHORT)]
        self.kernel.IsWow64Process2.restype = wintypes.BOOL
        self.hooks = {}
        self.stop_event = threading.Event()
        self.worker = None
        self.ready = threading.Event()
        self.worker_error = None
        self.foreground_violations = 0
        self.started = False
        self.blocked = 0
        self.pre_hidden = 0
        self.lock = threading.RLock()

    def _thread(self, hwnd):
        pid = wintypes.DWORD()
        tid = self.api.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if not tid or pid.value != self.pid:
            raise ExecutorError('WINDOW_BLOCKED', '焦点防护目标身份发生变化')
        return tid

    def _handshake(self, hwnd):
        before = self.dll.AcknowledgedCount()
        result = ctypes.c_size_t()
        if not self.api.SendMessageTimeoutW(hwnd, 0, 0, 0, 0x2 | 0x20, 1000, ctypes.byref(result)):
            raise ExecutorError('WINDOW_BLOCKED', '焦点防护握手超时，未发送操作输入')
        if self.dll.AcknowledgedCount() <= before:
            raise ExecutorError('WINDOW_BLOCKED', '微信未加载焦点防护钩子，未发送操作输入')

    def ensure(self, window):
        with self.lock:
            tid = self._thread(window.hwnd)
            if tid in self.hooks:
                return
            handles = []
            self.hooks[tid] = (handles, window.hwnd)
            for kind, name in ((5, 'ActivationHook'), (4, 'AcknowledgeHook')):
                handle = self.api.SetWindowsHookExW(kind, ctypes.cast(getattr(self.dll, name), ctypes.c_void_p), self.dll._handle, tid)
                if not handle:
                    raise ExecutorError('WINDOW_BLOCKED', f'安装线程焦点防护失败（Win32 {ctypes.get_last_error()}）')
                handles.append(handle)
            self._handshake(window.hwnd)

    def start(self):
        process = self.kernel.OpenProcess(0x1000, False, self.pid)
        if not process:
            raise ExecutorError('WINDOW_BLOCKED', '无法检查微信进程架构')
        try:
            machine, native = wintypes.USHORT(), wintypes.USHORT()
            if not self.kernel.IsWow64Process2(process, ctypes.byref(machine), ctypes.byref(native)) or machine.value != 0 or native.value != 0x8664:
                raise ExecutorError('DESKTOP_UNSUPPORTED', '当前原生焦点防护仅支持 x64 Windows 和 x64 微信')
        finally:
            self.kernel.CloseHandle(process)
        if not self.dll.BeginGuard(self.pid):
            raise ExecutorError('WINDOW_BLOCKED', f'启动焦点防护失败（Win32 {ctypes.get_last_error()}）')
        self.started = True
        try:
            if self.property_name and not self.dll.SetRecoveryMarker(self.property_name):
                raise ExecutorError('WINDOW_BLOCKED', '无法配置新窗口恢复标记')
            for window in self.locator.list_windows(include_process_names=False, process_id=self.pid):
                self.ensure(window)
            if not self.hooks:
                raise ExecutorError('WINDOW_NOT_FOUND', '没有可防护的窗口线程')
            until = time.monotonic() + 1
            while not self.dll.RecoveryAlive():
                if time.monotonic() >= until:
                    raise ExecutorError('WINDOW_BLOCKED', '原生恢复线程未就绪，未修改窗口')
                time.sleep(.01)
            self.worker = threading.Thread(target=self._heartbeat, name='quiet-focus-heartbeat', daemon=True)
            self.worker.start()
            if not self.ready.wait(2) or self.worker_error:
                raise ExecutorError('WINDOW_BLOCKED', '前台事件监测启动失败')
        except BaseException:
            self.close()
            raise

    def _heartbeat(self):
        api = ctypes.WinDLL('user32', use_last_error=True)
        callback_type = ctypes.WINFUNCTYPE(None, wintypes.HANDLE, wintypes.DWORD,
            wintypes.HWND, ctypes.c_long, ctypes.c_long, wintypes.DWORD, wintypes.DWORD)
        hook = None
        try:
            @callback_type
            def changed(_hook, _event, hwnd, _obj, _child, _thread, _time):
                pid = wintypes.DWORD()
                self.api.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
                if pid.value == self.pid:
                    self.foreground_violations += 1
            api.SetWinEventHook.argtypes = [wintypes.DWORD, wintypes.DWORD, wintypes.HMODULE,
                callback_type, wintypes.DWORD, wintypes.DWORD, wintypes.DWORD]
            api.SetWinEventHook.restype = wintypes.HANDLE
            api.UnhookWinEvent.argtypes = [wintypes.HANDLE]
            api.PeekMessageW.argtypes = [ctypes.POINTER(wintypes.MSG), wintypes.HWND, wintypes.UINT, wintypes.UINT, wintypes.UINT]
            api.DispatchMessageW.argtypes = [ctypes.POINTER(wintypes.MSG)]
            api.DispatchMessageW.restype = ctypes.c_ssize_t
            hook = api.SetWinEventHook(3, 3, None, changed, 0, 0, 0)
            if not hook:
                raise ctypes.WinError(ctypes.get_last_error())
            self.ready.set()
            message = wintypes.MSG()
            while True:
                while api.PeekMessageW(ctypes.byref(message), None, 0, 0, 1):
                    api.DispatchMessageW(ctypes.byref(message))
                if self.stop_event.is_set():
                    break
                self.dll.Heartbeat()
                self.stop_event.wait(.01)
        except Exception as exc:
            self.worker_error = exc
        finally:
            if hook:
                api.UnhookWinEvent(hook)
            self.ready.set()

    def check(self):
        if not self.started or self.worker is None or not self.worker.is_alive() or self.worker_error:
            raise ExecutorError('WINDOW_BLOCKED', '焦点防护已失效，停止操作')
        if self.foreground_violations:
            raise ExecutorError('WINDOW_BLOCKED', '监测到微信进入前台，焦点防护验收失败')
        if not self.dll.RecoveryAlive():
            raise ExecutorError('WINDOW_BLOCKED', '原生恢复线程已退出，停止操作')
        if self.dll.PreHideErrors():
            raise ExecutorError('WINDOW_BLOCKED', '新窗口显示前遮蔽失败，停止操作')

    def original_snapshot(self, window):
        from .native_recovery import RecoveryRecord
        value = RecoveryRecord()
        with self.lock:
            if not self.dll.ReadRecovery(window.hwnd, ctypes.byref(value)):
                return None
        attrs = None
        if value.mode == 1:
            attrs = value.color, value.alpha, value.flags
        elif value.mode == 2:
            attrs = ('dwm', value.cloaked)
        return value.style, attrs

    def record(self, window, snapshot, marker, placement=None):
        from .native_recovery import record_for
        value = record_for(window, snapshot, marker, placement)
        with self.lock:
            if not self.dll.RecordRecovery(ctypes.byref(value)):
                raise ExecutorError('WINDOW_BLOCKED', '无法保存原生恢复日志，未修改窗口')

    def cloak(self, hwnd, value):
        with self.lock:
            result = self.dll.SetCloak(hwnd, value)
            if result != 0:
                raise ExecutorError('WINDOW_BLOCKED', f'原生窗口遮蔽失败（HRESULT {result:#x}）')

    def close(self):
        with self.lock:
            self.stop_event.set()
            if self.worker is not None:
                self.worker.join(1)
            if self.started:
                self.blocked = self.dll.BlockedCount()
                self.pre_hidden = self.dll.PreHiddenCount()
                self.dll.EndGuard()
            errors = []
            for handles, hwnd in self.hooks.values():
                # Flush target-side cached mapping while CALLWNDPROC is installed.
                value = ctypes.c_size_t()
                self.api.SendMessageTimeoutW(hwnd, 0, 0, 0, 0x2 | 0x20, 100, ctypes.byref(value))
                for handle in reversed(handles):
                    if not self.api.UnhookWindowsHookEx(handle):
                        errors.append(ctypes.get_last_error())
            self.hooks.clear()
            self.started = False
            if errors:
                raise ExecutorError('WINDOW_BLOCKED', '焦点钩子卸载失败，原生防护会在心跳到期后失效')
            if self.foreground_violations:
                raise ExecutorError('WINDOW_BLOCKED', '会话结束时发现微信进入前台，非侵入验收失败')

    def __enter__(self):
        self.start()
        return self

    def __exit__(self, *_):
        self.close()
