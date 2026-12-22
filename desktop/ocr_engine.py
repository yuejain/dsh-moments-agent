"""Shared OCR engine for the main client and the standalone interpreter adapter."""
import asyncio
from functools import lru_cache

MAX_IMAGE_BYTES = 32 * 1024 * 1024
ENGINE = "winsdk"
RAPID_ENGINE = "rapidocr_onnxruntime"


def _rapid_import():
    """惰性导入 RapidOCR（可选依赖；随 desktop/.vendor 安装）。"""
    try:
        from rapidocr_onnxruntime import RapidOCR  # type: ignore[import-not-found]
    except Exception as exc:  # ImportError / onnxruntime DLL 缺失
        return None, f"RapidOCR 不可用：{type(exc).__name__}: {exc}"
    return RapidOCR, None


def _rapid_bbox(box) -> dict:
    xs = [float(point[0]) for point in box]
    ys = [float(point[1]) for point in box]
    left, top = min(xs), min(ys)
    return {
        "x": int(round(left)),
        "y": int(round(top)),
        "width": int(round(max(xs) - left)),
        "height": int(round(max(ys) - top)),
    }


@lru_cache(maxsize=1)
def _rapid_model(rapid_cls):
    return rapid_cls()


def _rapid_recognize(image: bytes) -> dict:
    """用 RapidOCR（PP-OCR 中文模型）识别；比 Windows OCR 中文准确率更高。"""
    rapid_cls, error = _rapid_import()
    if rapid_cls is None:
        return _unavailable(error or "RapidOCR 不可用")
    try:
        engine = _rapid_model(rapid_cls)
        result, _elapsed = engine(image)
    except Exception as exc:
        return _unavailable(f"RapidOCR 执行异常：{type(exc).__name__}: {exc}", error_code="OCR_FAILED")
    lines: list[dict] = []
    words: list[dict] = []
    for item in result or []:
        try:
            box, text, _score = item
        except (TypeError, ValueError):
            continue
        text = str(text).strip()
        if not text:
            continue
        bbox = _rapid_bbox(box)
        line = {
            "text": text,
            "bbox": bbox,
            # RapidOCR 只提供行级框；把整行作为一个“词”，便于 UI token 定位。
            "words": [{"text": text, "bbox": bbox}],
        }
        lines.append(line)
        words.extend(line["words"])
    if not lines:
        return _unavailable("RapidOCR 未识别到文字", error_code="OCR_FAILED")
    return {
        "ok": True,
        "engine": RAPID_ENGINE,
        "language": "zh-Hans",
        "text": "\n".join(line["text"] for line in lines),
        "lines": lines,
        "words": words,
    }


def _unavailable(message: str, *, error_code: str = "OCR_UNAVAILABLE") -> dict:
    return {"ok": False, "engine": ENGINE, "errorCode": error_code, "message": message}


def _import_winsdk():
    """惰性导入 winsdk；失败返回 (None, 错误摘要)。"""
    try:
        from winsdk.windows.graphics.imaging import BitmapDecoder  # type: ignore[import-not-found]
        from winsdk.windows.media.ocr import OcrEngine  # type: ignore[import-not-found]
        from winsdk.windows.storage.streams import DataWriter, InMemoryRandomAccessStream  # type: ignore[import-not-found]
    except Exception as exc:  # ImportError / WinRT 初始化失败
        return None, f"winsdk 不可用：{type(exc).__name__}: {exc}"
    return {
        "BitmapDecoder": BitmapDecoder,
        "OcrEngine": OcrEngine,
        "DataWriter": DataWriter,
        "InMemoryRandomAccessStream": InMemoryRandomAccessStream,
    }, None


def _create_engine(ocr_engine_cls):
    """优先使用用户配置语言，其次尝试系统可用语言。"""
    try:
        engine = ocr_engine_cls.try_create_from_user_profile_languages()
    except Exception:
        engine = None
    if engine is not None:
        return engine
    try:
        from winsdk.windows.globalization import Language  # type: ignore[import-not-found]
    except Exception:
        return None
    for tag in ("zh-Hans-CN", "zh-CN", "en-US"):
        try:
            engine = ocr_engine_cls.try_create_from_language(Language(tag))
        except Exception:
            engine = None
        if engine is not None:
            return engine
    return None


def _language_tag(engine) -> str | None:
    try:
        return engine.recognizer_language.language_tag
    except Exception:
        return None


def _bbox(rect) -> dict:
    return {
        "x": int(round(rect.x)),
        "y": int(round(rect.y)),
        "width": int(round(rect.width)),
        "height": int(round(rect.height)),
    }


def _word_json(word) -> dict:
    return {"text": word.text, "bbox": _bbox(word.bounding_rect)}


def _union_bbox(words: list[dict]) -> dict:
    if not words:
        return {"x": 0, "y": 0, "width": 0, "height": 0}
    left = min(word["bbox"]["x"] for word in words)
    top = min(word["bbox"]["y"] for word in words)
    right = max(word["bbox"]["x"] + word["bbox"]["width"] for word in words)
    bottom = max(word["bbox"]["y"] + word["bbox"]["height"] for word in words)
    return {"x": left, "y": top, "width": right - left, "height": bottom - top}


async def _recognize_async(modules: dict, data: bytes) -> dict:
    stream = modules["InMemoryRandomAccessStream"]()
    writer = modules["DataWriter"](stream)
    writer.write_bytes(data)
    await writer.store_async()
    await writer.flush_async()
    writer.detach_stream()
    stream.seek(0)
    decoder = await modules["BitmapDecoder"].create_async(stream)
    bitmap = await decoder.get_software_bitmap_async()
    engine = _create_engine(modules["OcrEngine"])
    if engine is None:
        return _unavailable("系统没有可用的 OCR 语言（需要中文/英文语言包）")
    result = await engine.recognize_async(bitmap)

    lines: list[dict] = []
    all_words: list[dict] = []
    for line in result.lines:
        words = [_word_json(word) for word in line.words]
        lines.append({"text": line.text, "bbox": _union_bbox(words), "words": words})
        all_words.extend(words)
    return {
        "ok": True,
        "engine": ENGINE,
        "language": _language_tag(engine),
        "text": result.text,
        "lines": lines,
        "words": all_words,
    }


def check() -> dict:
    rapid_cls, rapid_error = _rapid_import()
    if rapid_cls is not None:
        return {"ok": True, "engine": RAPID_ENGINE, "language": "zh-Hans", "languages": ["zh-Hans", "en"]}
    modules, import_error = _import_winsdk()
    if modules is None:
        return _unavailable(f"{rapid_error}; {import_error or 'winsdk 不可用'}")
    engine = _create_engine(modules["OcrEngine"])
    if engine is None:
        return _unavailable(f"{rapid_error}; 系统没有可用的 OCR 语言")
    tags: list[str] = []
    try:
        tags = [language.language_tag for language in modules["OcrEngine"].available_recognizer_languages]
    except Exception:
        tags = []
    return {"ok": True, "engine": ENGINE, "language": _language_tag(engine), "languages": tags}



def recognize(image: bytes) -> dict:
    if not image or len(image) > MAX_IMAGE_BYTES:
        return _unavailable("OCR 图片为空或超过大小限制", error_code="OCR_FAILED")
    rapid_cls, rapid_error = _rapid_import()
    # 1) 优先 RapidOCR（中文准确率更高）
    if rapid_cls is not None:
        payload = _rapid_recognize(image)
        if payload.get("ok"):
            return payload
    else:
        payload = _unavailable(rapid_error or "RapidOCR 不可用")

    # 2) 回退 Windows.Media.Ocr
    modules, import_error = _import_winsdk()
    if modules is None:
        message = payload.get("message", "")
        return _unavailable(f"{message}; {import_error or 'winsdk 不可用'}")
    try:
        fallback = asyncio.run(_recognize_async(modules, image))
    except Exception as exc:  # 未预期异常：输出已知失败结构，避免调用方猜成功
        fallback = _unavailable(f"OCR 执行异常：{type(exc).__name__}: {exc}", error_code="OCR_FAILED")
    if not fallback.get("ok"):
        fallback["message"] = f"{payload.get('message', '')}; {fallback.get('message', '')}".strip("; ")
    return fallback
