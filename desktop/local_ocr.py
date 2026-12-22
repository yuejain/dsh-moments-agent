"""Bounded OCR in the client process. A timed-out inference retains the model lock."""
import threading
import time

from . import ocr_engine

_model_lock = threading.Lock()


def run_ocr(image: bytes | None, timeout: float) -> dict:
    deadline = time.monotonic() + timeout
    expired = {"ok": False, "errorCode": "OCR_TIMEOUT", "message": "OCR 超时"}
    if not _model_lock.acquire(timeout=max(0, timeout)):
        return expired
    results = []

    def work():
        try:
            results.append(ocr_engine.check() if image is None else ocr_engine.recognize(image))
        except Exception as exc:
            results.append({"ok": False, "errorCode": "OCR_FAILED", "message": str(exc)})
        finally:
            _model_lock.release()

    worker = threading.Thread(target=work, daemon=True, name="client-ocr")
    try:
        worker.start()
    except BaseException:
        _model_lock.release()
        raise
    worker.join(max(0, deadline - time.monotonic()))
    return results[0] if results else expired
