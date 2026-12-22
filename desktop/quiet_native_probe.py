"""Verify quiet relay using owned Win32 fixtures only; never touches WeChat.

Run: python -X utf8 -m desktop.quiet_native_probe
Fixture windows are transparent before being shown and never request activation.
"""
import ctypes
from ctypes import wintypes
import json
import os
import queue
import threading
import time

from .background_input import BackgroundInputController, Win32MessageBackend
from .quiet_session import QuietSession, WindowVeil, STYLE_MASK
from .window_locator import WindowLocator, ensure_dpi_aware


def main():
    if os.name != 'nt':
        raise RuntimeError('This native fixture requires Windows')
    ensure_dpi_aware()
    api = ctypes.WinDLL('user32', use_last_error=True)
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    callback_type = ctypes.WINFUNCTYPE(ctypes.c_ssize_t, wintypes.HWND, wintypes.UINT,
                                      ctypes.c_size_t, ctypes.c_ssize_t)

    class WindowClass(ctypes.Structure):
        _fields_ = [('style', wintypes.UINT), ('proc', callback_type), ('classExtra', ctypes.c_int),
                    ('windowExtra', ctypes.c_int), ('instance', wintypes.HINSTANCE),
                    ('icon', wintypes.HICON), ('cursor', wintypes.HANDLE), ('brush', wintypes.HBRUSH),
                    ('menu', wintypes.LPCWSTR), ('name', wintypes.LPCWSTR)]

    signatures = (
        (kernel.GetModuleHandleW, [wintypes.LPCWSTR], wintypes.HMODULE),
        (api.RegisterClassW, [ctypes.POINTER(WindowClass)], wintypes.ATOM),
        (api.UnregisterClassW, [wintypes.LPCWSTR, wintypes.HINSTANCE], wintypes.BOOL),
        (api.CreateWindowExW, [wintypes.DWORD, wintypes.LPCWSTR, wintypes.LPCWSTR, wintypes.DWORD,
            ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_int, wintypes.HWND,
            wintypes.HMENU, wintypes.HINSTANCE, ctypes.c_void_p], wintypes.HWND),
        (api.DefWindowProcW, [wintypes.HWND, wintypes.UINT, ctypes.c_size_t, ctypes.c_ssize_t], ctypes.c_ssize_t),
        (api.DestroyWindow, [wintypes.HWND], wintypes.BOOL),
        (api.ShowWindow, [wintypes.HWND, ctypes.c_int], wintypes.BOOL),
        (api.SetActiveWindow, [wintypes.HWND], wintypes.HWND),
        (api.PeekMessageW, [ctypes.POINTER(wintypes.MSG), wintypes.HWND, wintypes.UINT, wintypes.UINT, wintypes.UINT], wintypes.BOOL),
        (api.DispatchMessageW, [ctypes.POINTER(wintypes.MSG)], ctypes.c_ssize_t),
    )
    for function, arguments, result in signatures:
        function.argtypes, function.restype = arguments, result
    received = []
    ui_requests = queue.Queue()
    ui_stop = threading.Event()

    def ui_loop():
        message = wintypes.MSG()
        while not ui_stop.is_set():
            while api.PeekMessageW(ctypes.byref(message), None, 0, 0, 1):
                api.DispatchMessageW(ctypes.byref(message))
            try:
                function, done, box = ui_requests.get(timeout=.005)
            except queue.Empty:
                continue
            try:
                box.append((True, function()))
            except BaseException as exc:
                box.append((False, exc))
            finally:
                done.set()

    def ui_call(function):
        done, box = threading.Event(), []
        ui_requests.put((function, done, box))
        if not done.wait(5):
            raise RuntimeError('Fixture UI thread did not respond')
        ok, result = box[0]
        if not ok:
            raise result
        return result

    ui_thread = threading.Thread(target=ui_loop, name='quiet-fixture-ui', daemon=True)
    ui_thread.start()

    @callback_type
    def procedure(hwnd, message, wp, lp):
        if message in (0x200, 0x201, 0x202, 0x20A):
            received.append((int(hwnd), message, int(wp), int(lp)))
            return 0
        if message == 0x21:  # WM_MOUSEACTIVATE: fixture never activates.
            return 3
        return api.DefWindowProcW(hwnd, message, wp, lp)

    instance = kernel.GetModuleHandleW(None)
    classes, windows = [], []
    locator = WindowLocator()
    controller = BackgroundInputController(backend=Win32MessageBackend(locator))
    veil = WindowVeil()
    report = {'fixtureOnly': True, 'published': False}

    def create(cls, title, x, y, width, height, parent=None):
        def on_ui():
            hwnd = api.CreateWindowExW(0x08000000 if parent else 0x08080020, cls, title,
                0x50000000 if parent else 0x80000000, x, y, width, height, parent, None, instance, None)
            if hwnd and not parent:
                if not veil.api.SetLayeredWindowAttributes(hwnd, 0, 0, 2):
                    api.DestroyWindow(hwnd)
                    raise ctypes.WinError(ctypes.get_last_error())
                api.ShowWindow(hwnd, 4)
            return hwnd
        hwnd = ui_call(on_ui)
        if not hwnd:
            raise ctypes.WinError(ctypes.get_last_error())
        windows.append(hwnd)
        return hwnd

    def describe(hwnd):
        return next(w for w in locator.list_windows(include_process_names=False) if w.hwnd == hwnd)

    def pump():
        until = time.monotonic() + .5
        while time.monotonic() < until:
            if any(entry[1] == 0x20A for entry in received):
                return
            time.sleep(.01)
        raise RuntimeError('Fixture did not receive wheel message')

    try:
        for name in ('WeChatMainWndForPC', 'SnsWnd'):
            wc = WindowClass(proc=procedure, instance=instance, name=name)
            if not api.RegisterClassW(ctypes.byref(wc)):
                raise ctypes.WinError(ctypes.get_last_error())
            classes.append(name)
        # Use the virtual desktop, including negative monitor coordinates.
        # Fixtures are already Alpha=0 before ShowWindow; no visible flash.
        x, y = api.GetSystemMetrics(76) + 50, api.GetSystemMetrics(77) + 50
        if x < -32000 or not -32000 <= y <= 32000:
            raise RuntimeError('Virtual desktop exceeds fixture coordinate range')
        main_hwnd = create(classes[0], 'DSH native fixture', x, y, 200, 180)
        main_window = describe(main_hwnd)
        original = veil.snapshot(main_window)
        stamp = controller.backend.stamp()
        with QuietSession(locator, controller, main_window, veil=veil) as session:
            if veil.get_style(main_hwnd, -20) & STYLE_MASK != STYLE_MASK:
                raise AssertionError('Main fixture was not veiled')
            sns_hwnd = create(classes[1], '朋友圈', x + 250, y, 200, 180)
            child = create(classes[1], 'fixture child', 20, 30, 120, 100, sns_hwnd)
            sns = session.wait_moments()
            if sns.hwnd != sns_hwnd:
                raise AssertionError('Relay bound the wrong fixture')
            ui_call(lambda: api.SetActiveWindow(sns_hwnd))
            if session.focus_guard.dll.BlockedCount() < 1:
                raise AssertionError('Native activation request was not vetoed')
            point = controller.backend.client_to_screen(child, 40, 40)
            controller.click(*point)
            controller.scroll(*point, -240)
            pump()
            clicks = [event for event in received if event[1] in (0x201, 0x202)]
            wheels = [event for event in received if event[1] == 0x20A]
            if [event[1] for event in clicks] != [0x201, 0x202] or any(event[0] != child for event in clicks):
                raise AssertionError(f'Click delivery or child target incorrect: child={child}, clicks={clicks}')
            if len(wheels) != 1 or wheels[0][0] != child:
                raise AssertionError('Wheel delivery or child target incorrect')
            _, _, wp, lp = wheels[0]
            actual = ctypes.c_short(lp & 0xffff).value, ctypes.c_short((lp >> 16) & 0xffff).value
            if actual != point or ctypes.c_short((wp >> 16) & 0xffff).value != -240:
                raise AssertionError('Signed wheel delta/screen coordinates incorrect')
            report.update(hookInstalled=session.watcher.hooked, relay=True, childClick=True,
                          wheelScreenCoordinates=True, negativeWheelDelta=True,
                          activationVetoed=session.focus_guard.dll.BlockedCount())
        if veil.snapshot(describe(main_hwnd)) != original or veil.owns(describe(sns_hwnd)):
            raise AssertionError('Fixture styles/identity marker not restored')
        if controller.backend.stamp() != stamp:
            raise AssertionError('Foreground or cursor changed')
        report.update(restored=True, foregroundAndCursorUnchanged=True, status='PASS')
    finally:
        for hwnd in reversed(windows):
            ui_call(lambda hwnd=hwnd: api.DestroyWindow(hwnd))
        ui_stop.set()
        ui_thread.join(2)
        for name in reversed(classes):
            api.UnregisterClassW(name, instance)
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
