"""Reversible offscreen capture lease, deliberately not an input driver.

No activation, topmost flags, minimized restoration, keyboard or clipboard.
Only one main window without visible same-process popups can be parked.
"""
from contextlib import contextmanager
import ctypes

from .config import ExecutorError
from . import window_locator as wl
from .background_capture import is_content_window


class WindowPlacement:
    def move(self, window, x, y):
        user32 = wl._user32
        if user32 is None:
            raise ExecutorError("DESKTOP_UNSUPPORTED", "离屏窗口仅支持 Windows")
        user32.SetWindowPos.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_int,
                                       ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_uint]
        user32.SetWindowPos.restype = ctypes.c_bool
        # NOSIZE | NOZORDER | NOACTIVATE | NOOWNERZORDER
        if not user32.SetWindowPos(window.hwnd, None, x, y, 0, 0, 0x0001 | 0x0004 | 0x0010 | 0x0200):
            raise ExecutorError("WINDOW_BLOCKED", "离屏窗口移动失败")

    def destination(self, window):
        if wl._user32 is None:
            raise ExecutorError("DESKTOP_UNSUPPORTED", "离屏窗口仅支持 Windows")
        # Left edge of the entire virtual desktop, not a guessed -1000 constant.
        return wl._user32.GetSystemMetrics(76) - window.width - 64, wl._user32.GetSystemMetrics(77)


@contextmanager
def parked_window(locator, window, *, placement=None):
    placement = placement or WindowPlacement()
    windows = locator.list_windows()
    current = next((w for w in windows if w.hwnd == window.hwnd), None)
    if (current is None or current.process_id != window.process_id or current.rect != window.rect
            or not current.visible or current.minimized or current.width <= 0):
        raise ExecutorError("WINDOW_BLOCKED", "离屏前窗口状态已变化")
    if any(w.hwnd != current.hwnd and w.process_id == current.process_id
           and is_content_window(w) and w.width > 0 and w.height > 0
           and w.visible and not w.minimized for w in windows):
        raise ExecutorError("WINDOW_BLOCKED", "存在独立微信窗口，请先关闭编辑器或菜单再进行离屏测试")
    x, y = placement.destination(current)
    try:
        placement.move(current, x, y)
        moved = next((w for w in locator.list_windows() if w.hwnd == current.hwnd), None)
        if (moved is None or moved.process_id != current.process_id or moved.minimized
                or moved.rect != (x, y, x + current.width, y + current.height)):
            raise ExecutorError("WINDOW_BLOCKED", "微信拒绝离屏位置或改变了窗口大小")
        yield moved
    finally:
        # Do not move a reused HWND belonging to another process.
        restored = next((w for w in locator.list_windows() if w.hwnd == current.hwnd), None)
        if restored is not None and restored.process_id == current.process_id:
            placement.move(restored, current.rect[0], current.rect[1])
            after = next((w for w in locator.list_windows() if w.hwnd == current.hwnd), None)
            if after is None or after.rect != current.rect:
                raise ExecutorError("WINDOW_BLOCKED", "离屏测试后窗口位置恢复失败，需要人工恢复")
