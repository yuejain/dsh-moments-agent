"""Experimental transparent-window lease and main -> SNS relay.

The window stays restored and at its original position. PrintWindow supplies
the offscreen memory canvas. No SW_HIDE/SW_MINIMIZE, desktop capture fallback,
foreground activation or global mouse input is used. A target-thread native
CBT hook vetoes activation before it occurs.
"""
from __future__ import annotations

import threading
import time
from contextlib import contextmanager
from . import window_locator as wl
from .background_capture import is_content_window, is_moments_window
from .config import ExecutorError
from .window_veil import Placement, STYLE_MASK, WindowVeil, WindowWatcher


def same_window(left, right):
    return (left.hwnd, left.process_id, left.class_name) == (right.hwnd, right.process_id, right.class_name)


class QuietSession:
    def __init__(self, locator, input_controller, main, *, veil=None,
                 watcher_factory=WindowWatcher, cancel_event=None, timeout=60, focus_guard=None):
        self.locator, self.input, self.main = locator, input_controller, main
        self.veil = veil or WindowVeil()
        if focus_guard is None:
            from .focus_guard import FocusGuard
            focus_guard = FocusGuard(locator, main.process_id, property_name=self.veil.property_name)
        self.focus_guard = focus_guard
        self.veil.cloak = self.focus_guard.cloak
        self.veil.original_snapshot = self.focus_guard.original_snapshot
        self.cancel_event = cancel_event
        self.deadline = time.monotonic() + timeout
        self.target = main
        self.leases = {}
        self.lock = threading.RLock()
        self.closed = False
        self.foreground = None
        self.original_placement = None
        self.previous_input_guard = getattr(self.input, 'isolation_guard', None)
        self.watcher = watcher_factory(main.process_id, self.scan)

    def windows(self):
        return self.locator.list_windows(include_process_names=False, process_id=self.main.process_id)

    def scan(self):
        with self.lock:
            if self.closed:
                return
            windows = self.windows()
            main = next((w for w in windows if same_window(w, self.main)), None)
            if main is None or main.minimized or not main.visible or main.rect != self.main.rect:
                raise ExecutorError('WINDOW_BLOCKED', '隐身会话主窗口已变化')
            for window in windows:
                if window.process_id != self.main.process_id or not is_content_window(window):
                    continue
                # Known SNS classes can be intercepted before the title/show event.
                if not window.visible and window.class_name not in ('SnsWnd', 'mmui::SNSWindow'):
                    continue
                if window.minimized or window.width <= 0 or window.height <= 0:
                    continue
                lease = self.leases.get(window.hwnd)
                if lease:
                    if not same_window(window, lease[0]) or not self.veil.owns(window):
                        raise ExecutorError('WINDOW_BLOCKED', '隐身窗口句柄已被复用')
                    continue
                snapshot = self.veil.snapshot(window)
                self.focus_guard.ensure(window)
                self.focus_guard.record(window, snapshot, self.veil.property_name)
                self.leases[window.hwnd] = (window, snapshot)
                self.veil.conceal(window, snapshot)

    def check(self):
        if self.cancel_event is not None and self.cancel_event.is_set():
            raise ExecutorError('CANCELLED', '后台会话已取消')
        if time.monotonic() >= self.deadline:
            raise ExecutorError('WINDOW_BLOCKED', '后台会话超时')
        self.watcher.check()
        self.focus_guard.check()

    def current(self):
        self.check()
        with self.lock:
            current = next((w for w in self.windows() if same_window(w, self.target)), None)
            if (current is None or current.rect != self.target.rect or not current.visible or current.minimized):
                raise ExecutorError('WINDOW_BLOCKED', '接力绑定窗口已关闭、移动或最小化')
            if not self.veil.owns(current):
                raise ExecutorError('WINDOW_BLOCKED', '接力窗口身份标记失效')
            return current

    def moments(self):
        self.check()
        candidates = [w for w in self.windows() if w.process_id == self.main.process_id
                      and is_moments_window(w) and w.visible and not w.minimized and w.width > 0 and w.height > 0]
        if len(candidates) > 1:
            raise ExecutorError('WINDOW_BLOCKED', '发现多个朋友圈窗口，拒绝猜测绑定目标')
        return candidates[0] if candidates else None

    def bind(self, window):
        self.scan()
        if window.process_id != self.main.process_id or window.hwnd not in self.leases:
            raise ExecutorError('WINDOW_BLOCKED', '接力目标不属于当前隐身会话')
        self.input.focus_window(window.hwnd, minimized=window.minimized)
        self.target = window
        return self.current()

    def wait_moments(self, timeout=5):
        until = min(self.deadline, time.monotonic() + timeout)
        # A newly shown SNS window can still be moving to its final bounds.
        # Keep it veiled while observing. Never rebase an already bound target.
        previous = None
        unchanged_since = 0.0
        seen = False
        while time.monotonic() < until:
            self.check()
            window = self.moments()
            now = time.monotonic()
            if window is not None:
                seen = True
                signature = (window.hwnd, window.process_id, window.rect)
                if signature != previous:
                    previous, unchanged_since = signature, now
                elif now - unchanged_since >= .20:
                    return self.bind(window)
            else:
                previous = None
            if self.cancel_event is not None:
                self.cancel_event.wait(.01)
            else:
                time.sleep(.01)
        if seen:
            raise ExecutorError('WINDOW_BLOCKED', '新建朋友圈窗口位置尚未稳定，已停止接力')
        raise ExecutorError('WINDOW_NOT_FOUND', '未捕获独立朋友圈窗口，已停止接力')

    def __enter__(self):
        try:
            self.foreground = wl.foreground_window()
            if any(w.hwnd == self.foreground and w.process_id == self.main.process_id for w in self.windows()):
                raise ExecutorError('WINDOW_BLOCKED', '微信正在前台，请切换到其他应用后再开始隐身会话')
            self.focus_guard.start()
            self.input.backend.root_hwnd = self.main.hwnd
            self.input.isolation_guard = self.focus_guard.check
            if self.main.minimized:
                # Conceal first, then restore its normal rendering surface under
                # the activation veto. Put it back minimized before revealing.
                snapshot = self.veil.snapshot(self.main)
                self.original_placement = self.veil.placement(self.main)
                self.focus_guard.record(self.main, snapshot, self.veil.property_name, self.original_placement)
                self.leases[self.main.hwnd] = (self.main, snapshot)
                self.veil.conceal(self.main, snapshot)
                self.veil.apply_placement(self.main, self.original_placement)
                until = time.monotonic() + 2
                while time.monotonic() < until:
                    current = next((w for w in self.windows() if same_window(w, self.main)), None)
                    if current is not None and not current.minimized and current.width > 0:
                        self.main = self.target = current
                        break
                    time.sleep(.01)
                else:
                    raise ExecutorError('WINDOW_BLOCKED', '恢复最小化微信超时')
            self.scan()
            self.watcher.start()  # Armed BEFORE caller sends the opening click.
            self.bind(self.main)
            return self
        except BaseException:
            self.close()
            raise

    def close(self):
        errors = []
        with self.lock:
            self.closed = True  # Prevent any conceal after restoration begins.
        try:
            self.watcher.stop()
        except Exception as exc:
            errors.append(exc)
        try:
            with self.lock:
                try:
                    windows = self.windows()
                except Exception as exc:
                    errors.append(exc)
                    # Per-session HWND properties survive enumeration failures and
                    # disappear on destruction. Restore only our marked leases.
                    windows = [original for original, _ in self.leases.values()
                               if self.veil.owns(original)]
                for original, snapshot in reversed(list(self.leases.values())):
                    current = next((w for w in windows if same_window(w, original)), None)
                    if current is None:
                        self.leases.pop(original.hwnd, None)
                        continue
                    try:
                        if original.hwnd == self.main.hwnd and self.original_placement is not None:
                            self.veil.apply_placement(current, self.original_placement, restore_minimized=True)
                        self.veil.restore(current, snapshot)
                        self.leases.pop(original.hwnd, None)
                    except Exception as exc:
                        errors.append(exc)
        except Exception as exc:
            errors.append(exc)
        try:
            self.focus_guard.close()
        except Exception as exc:
            errors.append(exc)
        self.input.isolation_guard = self.previous_input_guard
        self.input.backend.root_hwnd = None
        if errors:
            raise ExecutorError('WINDOW_BLOCKED', '隐身会话窗口恢复失败，需要人工检查；未自动重试操作') from errors[0]

    def __exit__(self, *_):
        self.close()


@contextmanager
def driver_session(driver, cancel_event=None):
    """Lazy lease: account/version checks run before any window mutation."""
    if driver._quiet_scope:
        raise ExecutorError('EXECUTOR_BUSY', '隐身会话正在使用中')
    driver._quiet_scope = True
    driver._quiet_cancel = cancel_event
    try:
        yield
    finally:
        try:
            if driver._quiet is not None:
                driver._quiet.close()
        finally:
            driver._quiet = None
            driver._quiet_scope = False
            driver._quiet_cancel = None
