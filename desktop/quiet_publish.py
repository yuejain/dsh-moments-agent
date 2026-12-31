"""Checks for an approved text post on the independent Moments canvas."""
from .config import ExecutorError
from .ocr import normalize_ocr_text


def _labels(result, label):
    return [line.bbox for line in result.lines if normalize_ocr_text(line.text) == label]


def _same_body(observed, expected):
    """OCR splits a single paragraph at the editor edge. Keep all characters and explicit paragraphs."""
    return observed == expected or ('\n' not in expected and observed.replace('\n', '') == expected)


def confirm_editor(result, frame, controls, expected, assets=()):
    width, height, rows = frame
    public, visibility = _labels(result, '公开'), _labels(result, '谁可以看')
    if not controls.get('publish') or not controls.get('cancel') or len(public) != 1 or len(visibility) != 1:
        raise ExecutorError('CONTENT_CHANGED', '未同时识别发表、取消及公开可见范围')
    label, value = visibility[0], public[0]
    if value.x <= label.x or abs(value.center[1] - label.center[1]) > label.height // 2:
        raise ExecutorError('CONTENT_CHANGED', '公开标签未与可见范围对齐')
    # Sample the blank horizontal strip immediately above the visibility row.
    x, y = label.x, label.y - max(2, label.height // 2)
    if not (0 < x < width and 0 < y < height):
        raise ExecutorError('WINDOW_BLOCKED', '编辑器区域无效')
    def pixel(px, py):
        return rows[py][3*px:3*px+3]
    color = pixel(x, y)
    left = right = x
    while left and pixel(left-1, y) == color:
        left -= 1
    while right+1 < width and pixel(right+1, y) == color:
        right += 1
    if left == 0 or right == width-1 or not left < label.x < value.x < right:
        raise ExecutorError('WINDOW_BLOCKED', '未能识别独立编辑面板边界')
    top = y
    while top and pixel(left+2, top-1) == color:
        top -= 1
    menu = [box.y for token in ('所在位置', '位置', '提醒谁看', '谁可以看')
            for box in _labels(result, token) if left < box.x < right and top < box.y <= label.y]
    if assets:
        from .image_grid import editor_photos
        _, grid_top = editor_photos(frame, result, assets)
        menu.append(grid_top)
    text = '\n'.join(line.text for line in sorted(result.lines, key=lambda item: (item.bbox.y, item.bbox.x))
                     if left <= line.bbox.x and line.bbox.x + line.bbox.width <= right
                     and top <= line.bbox.y < min(menu))
    if not _same_body(normalize_ocr_text(text), normalize_ocr_text(expected)):
        raise ExecutorError('CONTENT_CHANGED', '编辑面板内完整正文与审批内容不一致')


def new_feed_text(driver, result, expected):
    from .quiet_canvas import recognize
    if driver._editor_visible(result) or not driver._submitted:
        return False
    if recognize(driver)['kind'] != 'independent':
        return False
    target = normalize_ocr_text(expected)
    before = getattr(driver, '_quiet_before_editor', '')
    if not target or not before or target.replace('\n', '') in before.replace('\n', ''):
        return False
    # A complete sequence of lines must match, including start and end boundaries.
    lines = normalize_ocr_text(result.text).splitlines()
    for start, line in enumerate(lines):
        if target.startswith(line):
            block = line
            for end in range(start + 1, len(lines) + 1):
                if _same_body(block, target):
                    return True
                if end == len(lines) or len(block.replace('\n', '')) >= len(target):
                    break
                block += '\n' + lines[end]
    return False
