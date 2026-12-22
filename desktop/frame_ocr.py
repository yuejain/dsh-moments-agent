"""OCR of a captured RGB frame. Only identical pixels in the same lease may reuse a result."""
import hashlib
import os
import tempfile

from .config import ExecutorError, ensure_directory_under
from .ocr import WindowsOcrProvider
from .window_locator import encode_png_rgb


def recognize_frame(provider, directory, lease, hwnd, width, height, rows):
    cacheable = lease is not None and isinstance(provider, WindowsOcrProvider)
    if cacheable:
        digest = hashlib.sha256()
        for row in rows:
            digest.update(row)
        key = hwnd, width, height, digest.digest()
        previous = getattr(lease, "last_ocr_frame", None)
        if previous is not None and previous[0] == key:
            return previous[1]

    image = encode_png_rgb(width, height, rows, compression=1)
    if isinstance(provider, WindowsOcrProvider) and provider.in_process:
        result = provider.recognize_png(image)
    else:
        ensure_directory_under((directory,), directory)
        handle = tempfile.NamedTemporaryFile(prefix="_ocr-", suffix=".png", dir=directory, delete=False)
        path = handle.name
        try:
            with handle:
                handle.write(image)
            result = provider.recognize(path)
        finally:
            try:
                os.remove(path)
            except FileNotFoundError:
                pass
    if not result.available:
        code = result.error_code if result.error_code in ("OCR_UNAVAILABLE", "OCR_TIMEOUT") else "OCR_UNAVAILABLE"
        raise ExecutorError(code, result.message or "OCR 识别失败，无法确认界面内容")
    if cacheable:
        lease.last_ocr_frame = key, result
    return result
