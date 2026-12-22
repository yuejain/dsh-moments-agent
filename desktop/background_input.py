"""Opt-in window-message input. Never moves the cursor or calls SetForegroundWindow.

PostMessage acceptance is NOT application acknowledgement: the caller must OCR
each resulting state and must never retry an uncertain publication blindly.
"""
import ctypes
from ctypes import wintypes
import time

from .config import ExecutorError
from .window_locator import WindowLocator, _user32, window_process_id, foreground_window
from .background_capture import scene_windows


class Win32MessageBackend:
    def __init__(self, locator=None):
        self.locator = locator or WindowLocator()
        self.main = None
        self.root_hwnd = None
        # ctypes function signatures are mutable. Keep our RECT/POINT declarations
        # separate from WindowLocator's private structure types.
        self.user32 = ctypes.WinDLL('user32', use_last_error=True) if _user32 is not None else None
        if self.user32:
            self.user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, ctypes.c_size_t, ctypes.c_ssize_t]
            self.user32.PostMessageW.restype = wintypes.BOOL
            self.user32.ScreenToClient.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.POINT)]
            self.user32.ScreenToClient.restype = wintypes.BOOL
            self.user32.ClientToScreen.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.POINT)]
            self.user32.ClientToScreen.restype = wintypes.BOOL
            self.user32.GetClientRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
            self.user32.GetClientRect.restype = wintypes.BOOL
            self.user32.IsChild.argtypes = [wintypes.HWND, wintypes.HWND]
            self.user32.IsChild.restype = wintypes.BOOL
            self.user32.GetWindow.argtypes = [wintypes.HWND, wintypes.UINT]
            self.user32.GetWindow.restype = wintypes.HWND
            self.user32.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
            self.user32.GetWindowRect.restype = wintypes.BOOL
            self.user32.IsWindowVisible.argtypes = [wintypes.HWND]
            self.user32.IsWindowVisible.restype = wintypes.BOOL
            self.user32.IsWindowEnabled.argtypes = [wintypes.HWND]
            self.user32.IsWindowEnabled.restype = wintypes.BOOL
            self.get_style = getattr(self.user32, 'GetWindowLongPtrW', self.user32.GetWindowLongW)
            self.get_style.argtypes = [wintypes.HWND, ctypes.c_int]
            self.get_style.restype = ctypes.c_ssize_t
            self.user32.GetCursorPos.argtypes = [ctypes.POINTER(wintypes.POINT)]
            self.user32.GetCursorPos.restype = wintypes.BOOL

    @property
    def available(self):
        return self.user32 is not None

    def bind(self, hwnd):
        self.main = next((w for w in self.locator.list_windows(include_process_names=False) if w.hwnd == hwnd), None)
        self.validate()

    def client_to_screen(self, hwnd, x, y):
        self.validate()
        if window_process_id(hwnd) != self.main.process_id:
            raise ExecutorError('WINDOW_BLOCKED', '后台滚轮目标进程不匹配')
        point = wintypes.POINT(x, y)
        if not self.user32.ClientToScreen(hwnd, ctypes.byref(point)):
            raise ExecutorError('WINDOW_BLOCKED', '后台滚轮屏幕坐标转换失败')
        return point.x, point.y

    def validate(self):
        if self.main is None:
            raise ExecutorError('WINDOW_NOT_FOUND', '后台输入尚未绑定微信窗口')
        current = next((w for w in self.locator.list_windows(include_process_names=False) if w.hwnd == self.main.hwnd), None)
        if (current is None or current.process_id != self.main.process_id or current.class_name != self.main.class_name or current.rect != self.main.rect
                or not current.visible or current.minimized):
            raise ExecutorError('WINDOW_BLOCKED', '后台输入窗口已移动、隐藏、最小化或失效')
        return current

    def stamp(self):
        point = wintypes.POINT()
        if not self.user32.GetCursorPos(ctypes.byref(point)):
            raise ExecutorError('WINDOW_BLOCKED', '无法读取鼠标状态')
        return foreground_window(), point.x, point.y

    def resolve(self, x, y):
        main = self.validate()
        if not (main.rect[0] <= x < main.rect[2] and main.rect[1] <= y < main.rect[3]):
            raise ExecutorError('WINDOW_BLOCKED', '后台输入坐标超出当前绑定画布')
        layers = scene_windows(self.locator, main, self.root_hwnd)
        target = next((w for w in reversed(layers)
                       if w.rect[0] <= x < w.rect[2] and w.rect[1] <= y < w.rect[3]), None)
        if target is None:
            raise ExecutorError('WINDOW_NOT_FOUND', '后台输入坐标不属于微信窗口')
        hwnd = target.hwnd
        for _ in range(16):
            point = wintypes.POINT(x, y)
            if not self.user32.ScreenToClient(hwnd, ctypes.byref(point)):
                raise ExecutorError('WINDOW_BLOCKED', '后台输入坐标转换失败')
            client = wintypes.RECT()
            if (not self.user32.GetClientRect(hwnd, ctypes.byref(client))
                    or not (client.left <= point.x < client.right and client.top <= point.y < client.bottom)):
                raise ExecutorError('WINDOW_BLOCKED', '后台输入坐标不在目标客户区')
            child = self._child_at(hwnd, x, y)
            if child is None:
                if not (-32768 <= point.x <= 32767 and -32768 <= point.y <= 32767):
                    raise ExecutorError('WINDOW_BLOCKED', '后台输入客户区坐标超出范围')
                return hwnd, point.x, point.y, target.hwnd, target.rect
            if window_process_id(child) != main.process_id:
                raise ExecutorError('WINDOW_BLOCKED', '后台输入子窗口进程不匹配')
            hwnd = child
        raise ExecutorError('WINDOW_BLOCKED', '后台输入窗口层级异常')

    def _child_at(self, parent, x, y):
        """Walk direct children in Z order using rectangles, not hit testing.

        Alpha-zero click-through windows can be excluded by hit-test APIs.
        Those semantics are inappropriate for explicit HWND-message routing.
        Keep traversal bounded and fail on cycles/destroyed/foreign children.
        """
        child = self.user32.GetWindow(parent, 5)  # GW_CHILD
        seen = set()
        while child:
            if child in seen or len(seen) >= 256:
                raise ExecutorError('WINDOW_BLOCKED', '后台输入子窗口枚举异常')
            seen.add(child)
            if not self.user32.IsChild(parent, child) or window_process_id(child) != self.main.process_id:
                raise ExecutorError('WINDOW_BLOCKED', '后台输入子窗口身份已变化')
            if (self.user32.IsWindowVisible(child) and self.user32.IsWindowEnabled(child)
                    and not self.get_style(child, -20) & 0x20):
                rect = wintypes.RECT()
                if not self.user32.GetWindowRect(child, ctypes.byref(rect)):
                    raise ExecutorError('WINDOW_BLOCKED', '无法读取后台输入子窗口矩形')
                if rect.left <= x < rect.right and rect.top <= y < rect.bottom:
                    return child
            child = self.user32.GetWindow(child, 2)  # GW_HWNDNEXT
        return None

    def post(self, target, message, flags, *, screen_point=None):
        self.validate()
        hwnd, x, y, top, rect = target
        current = next((w for w in self.locator.list_windows(include_process_names=False) if w.hwnd == top), None)
        if (current is None or current.rect != rect or not current.visible or current.minimized
                or current.process_id != self.main.process_id or window_process_id(hwnd) != self.main.process_id):
            raise ExecutorError('WINDOW_BLOCKED', '后台输入目标已变化')
        if hwnd != top and not self.user32.IsChild(top, hwnd):
            raise ExecutorError('WINDOW_BLOCKED', '后台输入子窗口已不属于绑定目标')
        if message == 0x020A:
            if screen_point is None:
                raise ExecutorError('BAD_REQUEST', '滚轮消息必须使用屏幕坐标')
            x, y = screen_point
        if not (-32768 <= x <= 32767 and -32768 <= y <= 32767):
            raise ExecutorError('WINDOW_BLOCKED', '后台输入坐标超出消息的有符号 16 位范围')
        packed = 0 if message == 0x0006 else ((y & 0xffff) << 16) | (x & 0xffff)
        if message == 0x0102:  # WM_CHAR: repeat count, not mouse coordinates.
            packed = 1
        if not self.user32.PostMessageW(hwnd, message, flags, packed):
            raise ExecutorError('WINDOW_BLOCKED', 'Windows 拒绝后台输入消息；未切换前台重试')


class BackgroundInputController:
    background = True

    def __init__(self, *, backend=None, sleep_fn=time.sleep):
        self.backend = backend or Win32MessageBackend()
        self.sleep = sleep_fn
        self.isolation_guard = None

    @property
    def available(self):
        return self.backend.available

    def focus_window(self, hwnd, *, minimized=False):
        if minimized:
            raise ExecutorError('WINDOW_BLOCKED', '后台输入不支持最小化窗口，请先恢复微信')
        self.backend.bind(hwnd)  # Bind only; deliberately no focus operation.

    def assert_ready(self):
        self.backend.validate()

    def _assert_stamp(self, before, message):
        if self.isolation_guard is not None:
            # The native guard checks target activation. User mouse movement or
            # switching between other applications must not cancel quiet work.
            self.isolation_guard()
            return
        after = self.backend.stamp()
        if after != before:
            raise ExecutorError('WINDOW_BLOCKED', message, details={
                'foregroundChanged': after[0] != before[0],
                'cursorChanged': after[1:] != before[1:],
            })

    def scroll(self, x, y, delta=-120, *, pseudo_activate=False):
        """x/y use the same screen space as clicks; WM_MOUSEWHEEL does not.

        Resolve the child client point, then ClientToScreen on that exact HWND.
        A WM_ACTIVATE hint is opt-in: DefWindowProc may change keyboard focus.
        Acceptance is not evidence that the feed scrolled; caller verifies it.
        """
        if isinstance(delta, bool) or not isinstance(delta, int) or not -32768 <= delta <= 32767 or delta == 0:
            raise ExecutorError('BAD_REQUEST', '滚轮增量必须是非零有符号 16 位整数')
        if self.isolation_guard is not None:
            self.isolation_guard()
        before = self.backend.stamp()
        target = self.backend.resolve(x, y)
        screen = self.backend.client_to_screen(*target[:3])
        if screen != (x, y):
            raise ExecutorError('WINDOW_BLOCKED', '滚轮坐标转换期间目标窗口发生变化')
        if pseudo_activate:
            top_target = (target[3], 0, 0, target[3], target[4])
            self.backend.post(top_target, 0x0006, 1)
            self.sleep(.05)
            self._assert_stamp(before, '伪激活改变了焦点或鼠标，未发送滚轮')
        self.backend.post(target, 0x020A, (delta & 0xffff) << 16, screen_point=screen)
        self.sleep(.05)
        self._assert_stamp(before, '后台滚轮期间焦点或鼠标变化，停止后续操作')

    def normalize_window(self, hwnd, width, height):
        current = self.backend.validate()
        if abs(current.width-width)>1 or abs(current.height-height)>1:
            raise ExecutorError('WINDOW_BLOCKED', '后台输入需要预先将微信调整为 1200×900；不会自动移动窗口')
        return {'physicalSize': [width, height], 'mode': 'background-preserve', 'workArea': current.rect}

    def _send(self, x, y, down=None, up=None, duration=0):
        if self.isolation_guard is not None:
            self.isolation_guard()
        before = self.backend.stamp()
        target = self.backend.resolve(x, y)
        self.backend.post(target, 0x0200, 0)
        if down is not None:
            self.backend.post(target, down, 2 if down == 0x0204 else 1)
            try:
                self.sleep(duration)
            finally:
                self.backend.post(target, up, 0)
        self.sleep(.05)
        self._assert_stamp(before, '后台输入期间焦点或鼠标发生变化，停止后续操作；不自动重试发表')

    def move(self, x, y): self._send(x, y)

    def type_text(self, x, y, text):
        """Send UTF-16 characters to one revalidated target; never global keys."""
        if self.isolation_guard is None:
            raise ExecutorError('WINDOW_BLOCKED', '后台文字输入必须启用原生焦点防护')
        if not isinstance(text, str) or not text or any(ord(ch) < 32 and ch not in '\r\n' for ch in text):
            raise ExecutorError('BAD_REQUEST', '后台正文为空或包含不支持的控制字符')
        raw = text.replace('\r\n', '\n').replace('\r', '\n').replace('\n', '\u2028').encode('utf-16-le')
        if len(raw) > 8000:
            raise ExecutorError('BAD_REQUEST', '后台正文超过 4000 个 UTF-16 单元')
        self.isolation_guard()
        target = self.backend.resolve(x, y)
        self.click(x, y)
        if self.backend.resolve(x, y) != target:
            raise ExecutorError('WINDOW_BLOCKED', '文字输入前目标发生变化')
        for i in range(0, len(raw), 2):
            self.isolation_guard()
            self.backend.post(target, 0x0102, int.from_bytes(raw[i:i+2], 'little'))
        self.sleep(.3)
        self.isolation_guard()
    def click(self, x, y): self._send(x, y, 0x0201, 0x0202, .05)
    def right_click(self, x, y): self._send(x, y, 0x0204, 0x0205, .05)
    def long_press(self, x, y, duration_ms):
        if not 900 <= duration_ms <= 5000:
            raise ExecutorError('BAD_REQUEST', '后台长按必须为 900–5000 ms')
        self._send(x, y, 0x0201, 0x0202, duration_ms/1000)
