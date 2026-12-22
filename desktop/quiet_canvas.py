"""Shared quiet-driver canvas binding and recognition; never uses foreground input."""
from .background_capture import is_moments_window
from .config import ExecutorError
from .moments_canvas import detect_canvas, find_popout
from .ocr import normalize_ocr_text


def recognize(driver, frame=None):
    rect, hwnd = driver._window.rect, driver._window.hwnd
    width, height, rows = frame if frame is not None else driver._capture_rgb()
    independent = is_moments_window(driver._window)
    result = None if independent else driver._ocr_for_frame(width, height, rows)
    canvas = detect_canvas(result, width, height, rows, independent=independent)
    driver._assert_window_unchanged(rect, hwnd)
    if canvas is None:
        raise ExecutorError('WINDOW_NOT_FOUND', '未确认朋友圈列表与唯一相机图标，已停止操作')
    driver._moments_canvas = canvas
    return canvas


def bind(driver, existing=None):
    if existing is not None:
        target = driver._quiet.bind(existing)
    else:
        try:
            target = driver._quiet.wait_moments(timeout=1)
        except ExecutorError as exc:
            if exc.code != 'WINDOW_NOT_FOUND':
                raise
            target = driver._quiet.bind(driver._quiet.main)
    driver._window = target
    driver._set_geometry(target)
    driver._normalization = None
    driver._sleep(.5)
    # Absence of a separate HWND alone never establishes an embedded feed.
    frame = driver._capture_rgb()
    canvas = recognize(driver, frame)
    if canvas['kind'] == 'embedded':
        point = find_popout(*frame, canvas['camera'])
        if point is not None:
            driver._assert_window_unchanged(target.rect, target.hwnd)
            driver._input.click(*driver._bitmap_to_screen(*point, *frame[:2]))
            driver._window = driver._quiet.wait_moments()
            driver._set_geometry(driver._window)
            driver._sleep(.5)
            return recognize(driver)
    return canvas


def _line_positions(result, rect):
    left, top, right, bottom = rect
    positions = {}
    for line in result.lines:
        text = normalize_ocr_text(line.text)
        x, y = line.bbox.center
        if len(text) >= 4 and left < x < right and top < y < bottom:
            positions[text] = None if text in positions else (x, y)
    return positions


def scroll_displacement(before, after, rect, delta):
    first, last = _line_positions(before, rect), _line_positions(after, rect)
    offsets = []
    for text, point in first.items():
        other = last.get(text)
        if point and other and abs(point[0] - other[0]) <= 3:
            dy = other[1] - point[1]
            if dy * delta > 0 and abs(dy) >= 6:
                offsets.append((dy, point[1]))
    if len(offsets) < 3:
        return None
    offsets.sort()
    median = offsets[len(offsets) // 2][0]
    heights = [y for dy, y in offsets if abs(dy - median) <= 2]
    if len(heights) >= 3 and len(heights) > len(offsets) // 2 and max(heights) - min(heights) >= 40:
        return {"verticalPixels": median, "matchingLines": len(heights)}
    return None


def scroll(driver, delta, pseudo_activate, *, verify=False):
    if not driver._config.geometry_quiet_mode or driver._quiet is None:
        raise ExecutorError('WINDOW_BLOCKED', '滚动需要朋友圈隐身会话')
    if driver._editor_open:
        raise ExecutorError('WINDOW_BLOCKED', '编辑器打开时禁止滚动列表')
    driver._refresh_window_geometry()
    before = driver._capture_rgb()
    canvas = recognize(driver, before)
    rect, hwnd = driver._window.rect, driver._window.hwnd
    left, top, right, bottom = canvas['contentRect']
    before_text = driver._ocr_for_frame(*before) if verify else None
    point = driver._bitmap_to_screen((left + right)//2, (top + bottom)//2, *before[:2])
    driver._assert_window_unchanged(rect, hwnd)
    driver._input.scroll(*point, delta, pseudo_activate=pseudo_activate)
    driver._sleep(.3)
    driver._assert_window_unchanged(rect, hwnd)
    after = driver._capture_rgb()
    result = {'messageSent': True, 'canvasKind': canvas['kind'],
              'frameChanged': before != after, 'scrollVerified': False}
    if verify and result['frameChanged']:
        try:
            after_text = driver._ocr_for_frame(*after)
        except ExecutorError as exc:
            result['verificationError'] = exc.code
        else:
            movement = scroll_displacement(before_text, after_text, canvas['contentRect'], delta)
            if movement:
                result.update(scrollVerified=True, **movement)
    return result
