"""Select approved image paths through the standard Windows file picker."""
import ctypes
from ctypes import wintypes as wt
import time

from .config import ExecutorError
from .window_locator import window_process_id


def choose_files(driver, point, paths):
    session = driver._quiet
    before = {w.hwnd for w in session.windows() if w.visible}
    driver._input.click(*point)
    dialog = None
    until = time.monotonic() + 5
    while time.monotonic() < until:
        session.check()
        matches = [w for w in session.windows() if w.hwnd not in before and w.process_id == session.main.process_id
                   and w.visible and w.class_name == '#32770' and w.title in ('选择文件', '打开', 'Open')]
        if len(matches) == 1:
            dialog = matches[0]
            break
        if len(matches) > 1:
            break
        time.sleep(.05)
    if dialog is None:
        raise ExecutorError('UPLOAD_FAILED', '无法确认微信刚打开的文件选择框')
    api = ctypes.WinDLL('user32', use_last_error=True)
    api.GetDlgItem.argtypes, api.GetDlgItem.restype = [wt.HWND, ctypes.c_int], wt.HWND
    api.FindWindowExW.argtypes, api.FindWindowExW.restype = [wt.HWND, wt.HWND, wt.LPCWSTR, wt.LPCWSTR], wt.HWND
    api.SendMessageTimeoutW.argtypes = [wt.HWND, wt.UINT, wt.WPARAM, wt.LPARAM, wt.UINT, wt.UINT,
                                       ctypes.POINTER(ctypes.c_size_t)]
    api.SendMessageTimeoutW.restype = wt.LPARAM

    def send(target, message, wp=0, lp=0):
        result = ctypes.c_size_t()
        session.check()
        if not target or window_process_id(target) != dialog.process_id or not api.SendMessageTimeoutW(
                target, message, wp, lp, 2, 1500, ctypes.byref(result)):
            raise ExecutorError('UPLOAD_FAILED', '微信文件选择框已改变或未响应')
        return result.value

    try:
        combo = api.GetDlgItem(dialog.hwnd, 1148)
        edit = api.FindWindowExW(combo, None, 'Edit', None) if combo else None
        if combo and not edit:
            inner = api.FindWindowExW(combo, None, 'ComboBox', None)
            edit = api.FindWindowExW(inner, None, 'Edit', None) if inner else None
        button = api.GetDlgItem(dialog.hwnd, 1)
        if not edit or not button:
            raise ExecutorError('UPLOAD_FAILED', '无法定位文件名和打开按钮')
        names = paths[0] if len(paths) == 1 else ' '.join('"' + path + '"' for path in paths)
        value = ctypes.create_unicode_buffer(names)
        send(edit, 0x000c, 0, ctypes.addressof(value))
        readback = ctypes.create_unicode_buffer(len(value) + 1)
        send(edit, 0x000d, len(readback), ctypes.addressof(readback))
        if readback.value != names:
            raise ExecutorError('UPLOAD_FAILED', '选择框内的路径与批准素材不一致')
        send(button, 0x00f5)
        until = time.monotonic() + 4
        while time.monotonic() < until:
            session.check()
            if not any(w.hwnd == dialog.hwnd and w.visible for w in session.windows()):
                return
            time.sleep(.08)
        raise ExecutorError('UPLOAD_FAILED', '微信未接受选中的素材')
    finally:
        if any(w.hwnd == dialog.hwnd and w.class_name == dialog.class_name and w.process_id == dialog.process_id
               and w.title == dialog.title and w.visible for w in session.windows()):
            api.PostMessageW(wt.HWND(dialog.hwnd), 0x10, 0, 0)
