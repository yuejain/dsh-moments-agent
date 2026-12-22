"""Empty-editor-only text input. No clipboard, retries or publish action."""
from .adaptive_locator import locate_controls
from .config import ExecutorError
from .ocr import normalize_ocr_text


def paragraphs_visible(result, text):
    """Each explicit paragraph must start a distinct OCR line, in order.

    This rejects the live-observed CR/LF loss that whitespace-normalized text
    comparison accepted. Empty paragraphs need separate spacing verification.
    """
    paragraphs = text.replace('\r\n', '\n').replace('\r', '\n').split('\n')
    if len(paragraphs) == 1:
        return True
    if any(not part.strip() for part in paragraphs):
        return False
    lines = sorted(result.lines, key=lambda line: (line.bbox.y, line.bbox.x))
    last_y = -1
    for paragraph in paragraphs:
        prefix = normalize_ocr_text(paragraph)[:12]
        match = next((line for line in lines if line.bbox.y > last_y and
                      normalize_ocr_text(line.text).startswith(prefix)), None)
        if match is None:
            return False
        last_y = match.bbox.y
    return True


def empty_editor_point(driver):
    rect, hwnd = driver._window.rect, driver._window.hwnd
    frame = driver._capture_screen_rgb()
    result = driver._ocr_for_frame(*frame)
    targets = locate_controls(result, *frame)
    hint = targets.get('editor_text')
    assets = getattr(driver, '_quiet_assets', ())
    if assets:
        from .image_grid import editor_photos
        editor_photos(frame, result, assets)
    if hint is None or targets.get('cancel') is None or ('publish' in targets and not assets) or not driver._editor_visible(result):
        raise ExecutorError('WINDOW_NOT_FOUND', '未确认空白朋友圈编辑器，禁止追加或覆盖正文')
    driver._assert_window_unchanged(rect, hwnd)
    return driver._bitmap_to_screen(hint['x'], hint['y'], *frame[:2])


def fill(driver, text):
    if not driver._editor_open:
        raise ExecutorError('WINDOW_NOT_FOUND', '朋友圈编辑器未打开')
    if any(not part.strip() for part in text.replace('\r\n', '\n').replace('\r', '\n').split('\n')):
        raise ExecutorError('BAD_REQUEST', '后台正文空白段落尚未完成排版核验，未输入')
    point = empty_editor_point(driver)
    driver._input.type_text(*point, text)
    captured = driver._capture_ocr('quiet-editor-text', screen=True)
    if not driver._text_matches(captured.result.text, text) or not paragraphs_visible(captured.result, text):
        raise ExecutorError('CONTENT_CHANGED', '后台正文读回不一致；可能已部分写入，未重试或发表')
    driver._editor_text = text
    driver._last_visible_text = captured.result.text
