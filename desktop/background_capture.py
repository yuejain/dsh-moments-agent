"""PrintWindow scene capture. No screen fallback, focus changes or input.

Window coordinates can be negative (offscreen). EnumWindows order is preserved
so independent same-process editors/menus are painted bottom to top. Only the
part inside the main window is exposed to the existing OCR coordinate system.
"""
from __future__ import annotations

import time

from .config import ExecutorError


def is_content_window(window):
    # Input-method DLLs create same-process windows that are not WeChat content.
    return (window.class_name.startswith(('Qt', 'WeChat', 'Weixin', 'mmui::'))
            or window.class_name in ('#32768', 'SnsWnd'))


def is_moments_window(window):
    """Candidate identities; these are not a claim of version compatibility."""
    return (window.title.strip() in ('朋友圈', 'Moments')
            and (window.class_name in ('SnsWnd', 'mmui::SNSWindow')
                 or window.class_name.startswith('Qt')))


def _signature(windows):
    return [(w.hwnd, w.process_id, w.rect, w.visible, w.minimized) for w in windows]


def scene_windows(locator, expected, root_hwnd=None):
    windows = locator.list_windows(include_process_names=False)
    main = next((w for w in windows if w.hwnd == expected.hwnd), None)
    if (main is None or main.process_id != expected.process_id or main.class_name != expected.class_name
            or main.rect != expected.rect or not main.visible or main.minimized
            or main.width <= 0 or main.height <= 0):
        raise ExecutorError("WINDOW_BLOCKED", "后台截图窗口已变化、隐藏或最小化")
    x, y, r, b = main.rect
    # Ignore windows below the main window and other applications.
    overlays = [w for w in windows[:windows.index(main)]
                if w.hwnd != root_hwnd and w.process_id == main.process_id and is_content_window(w) and w.visible and not w.minimized
                and w.rect and w.width > 0 and w.height > 0
                and w.rect[0] < r and w.rect[2] > x
                and w.rect[1] < b and w.rect[3] > y]
    return [main, *reversed(overlays)]


def validate_frame(frame):
    width, height, rows = frame
    if width <= 0 or height <= 0 or len(rows) != height or any(len(row) != width * 3 for row in rows):
        raise ExecutorError("WINDOW_BLOCKED", "后台截图像素格式无效")
    # A successful PrintWindow return is not evidence of a rendered image.
    first_pixel = rows[0][:3]
    solid_row = first_pixel * width
    if all(row == solid_row for row in rows):
        raise ExecutorError("WINDOW_BLOCKED", "后台截图为空白，拒绝继续识别")
    return frame


def capture_scene(locator, window, *, timeout=10.0, root_hwnd=None):
    started = time.monotonic()
    layers = scene_windows(locator, window, root_hwnd)
    if len(layers) > 16 or window.width * window.height > 16_000_000:
        raise ExecutorError("WINDOW_BLOCKED", "后台截图窗口数量或尺寸异常")
    output = None
    for layer in layers:
        if layer.width * layer.height > 16_000_000:
            raise ExecutorError("WINDOW_BLOCKED", "后台截图子窗口尺寸异常")
        remaining = timeout - (time.monotonic() - started)
        if remaining <= 0:
            raise ExecutorError("WINDOW_BLOCKED", "后台截图超时")
        width, height, rows = validate_frame(locator.capture_window_rgb(layer.hwnd, timeout=remaining))
        if (width, height) != (layer.width, layer.height):
            raise ExecutorError("WINDOW_BLOCKED", "后台截图期间窗口尺寸发生变化")
        if output is None:
            output = [bytearray(row) for row in rows]
            continue
        dx, dy = layer.rect[0] - window.rect[0], layer.rect[1] - window.rect[1]
        left, right = max(0, dx), min(window.width, dx + width)
        for dest_y in range(max(0, dy), min(window.height, dy + height)):
            output[dest_y][left * 3:right * 3] = rows[dest_y - dy][(left - dx) * 3:(right - dx) * 3]
    if _signature(layers) != _signature(scene_windows(locator, window, root_hwnd)):
        raise ExecutorError("WINDOW_BLOCKED", "后台截图期间窗口层级或位置发生变化")
    if time.monotonic() - started > timeout:
        raise ExecutorError("WINDOW_BLOCKED", "后台截图超时")
    return window.width, window.height, [bytes(row) for row in output]
