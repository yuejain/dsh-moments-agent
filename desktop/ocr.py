"""OCR provider, result parsing and comparison for the desktop client.

The bundled client recognizes in-process. A separately configured interpreter
uses the command-line adapter with the same engine and result format.
"""
from __future__ import annotations

import abc
import json
import os
import subprocess
import sys
import threading
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Mapping, Sequence
from .ocr_matching import (
    ERROR_TOAST_PHRASES,
    contains_expected_text,
    contains_expected_text_fuzzy,
    find_error_toast,
    line_similarity,
    locate_token,
    normalize_ocr_text,
)
from .ocr_types import OcrBBox, OcrLine, OcrResult, OcrWord


DESKTOP_DIR = Path(__file__).resolve().parent
DEFAULT_HELPER_PATH = DESKTOP_DIR / "ocr" / "win_helper.py"
DEFAULT_VENDOR_DIR = DESKTOP_DIR / ".vendor"


# 任务指定的 DSH Python 路径 + 本机已知的 DSH runtime 路径；按顺序探测。
DEFAULT_OCR_PYTHON_CANDIDATES: tuple[str, ...] = (
    r"D:\dsh\resources\runtime\primary-runtime\dependencies\python\python.exe",
    os.path.expandvars(r"%USERPROFILE%\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe"),
    os.path.expandvars(r"%LOCALAPPDATA%\dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe"),
)
OCR_WORK_TIMEOUT = 20.0
MAX_OCR_IMAGE_BYTES = 32 * 1024 * 1024


def default_ocr_python() -> str | None:
    """返回第一个存在的 DSH Python 3.12 路径；都不存在时返回 None。"""
    if getattr(sys, "frozen", False):
        return sys.executable
    for candidate in DEFAULT_OCR_PYTHON_CANDIDATES:
        if candidate and os.path.isfile(candidate):
            return candidate
    return None


class OcrProvider(abc.ABC):
    """OCR 提供者接口。"""

    @property
    @abc.abstractmethod
    def available(self) -> bool:
        """OCR 当前是否可用（只读探测，可缓存）。"""

    @abc.abstractmethod
    def recognize(self, image_path: str) -> OcrResult:
        """识别图片；失败返回 ``OcrResult.unavailable``，不抛异常。"""


class NullProvider(OcrProvider):
    """OCR 不可用时的实现：永远返回 unavailable。"""

    def __init__(self, message: str = "OCR 未配置或当前平台不支持") -> None:
        self._message = message

    @property
    def available(self) -> bool:
        return False

    def recognize(self, image_path: str) -> OcrResult:
        return OcrResult.unavailable(self._message)


@dataclass
class OcrCommandResult:
    returncode: int
    stdout: str
    stderr: str = ""


RunCommand = Callable[[Sequence[str], Mapping[str, str], float], OcrCommandResult]


class WindowsOcrProvider(OcrProvider):
    """在客户端进程内或指定的 Python 解释器中识别画面。"""

    def __init__(
        self,
        *,
        ocr_python: str | None = None,
        helper_path: str | os.PathLike[str] | None = None,
        vendor_dir: str | os.PathLike[str] | None = None,
        timeout: float = OCR_WORK_TIMEOUT,
        runner: RunCommand | None = None,
        logger: Any | None = None,
    ) -> None:
        self._python = ocr_python or default_ocr_python()
        self._helper = str(helper_path or DEFAULT_HELPER_PATH)
        self._vendor = str(vendor_dir or DEFAULT_VENDOR_DIR)
        self._timeout = float(timeout)
        self.in_process = runner is None and (bool(getattr(sys, "frozen", False)) or (
            helper_path is None and bool(self._python) and
            os.path.normcase(os.path.realpath(self._python)) == os.path.normcase(os.path.realpath(sys.executable))))
        if self.in_process and not getattr(sys, "frozen", False) and sys.version_info[:2] == (3, 12):
            if self._vendor not in sys.path and os.path.isdir(self._vendor):
                sys.path.append(self._vendor)
        self._probe_lock = threading.Lock()
        self._runner = runner
        self._logger = logger
        self._checked = False
        self._available = False
        self._language: str | None = None
        self._unavailable_reason = ""

    # -- 配置与探测 -------------------------------------------------------

    @property
    def python_path(self) -> str | None:
        return self._python

    @property
    def helper_path(self) -> str:
        return self._helper

    @property
    def available(self) -> bool:
        return self.check_available()

    @property
    def language(self) -> str | None:
        return self._language

    @property
    def unavailable_reason(self) -> str:
        return self._unavailable_reason

    def _environment(self) -> dict[str, str]:
        env = dict(os.environ)
        existing = env.get("PYTHONPATH", "")
        parts = [self._vendor] + [part for part in existing.split(os.pathsep) if part]
        env["PYTHONPATH"] = os.pathsep.join(parts)
        env["PYTHONUTF8"] = "1"
        env["PYTHONIOENCODING"] = "utf-8"
        return env

    def check_available(self, *, force: bool = False) -> bool:
        """检查 DSH Python、helper 与 winsdk OCR 语言是否可用（结果缓存）。"""
        with self._probe_lock:
            return self._check_available(force)

    def _check_available(self, force: bool) -> bool:
        if self._checked and not force:
            return self._available
        self._checked = True
        self._available = False
        self._language = None
        if os.name != "nt":
            self._unavailable_reason = "非 Windows 平台，系统 OCR 不可用"
            return False
        if not self._python or not os.path.isfile(self._python):
            self._unavailable_reason = "未找到 DSH Python 3.12（--ocr-python 未指定或路径不存在）"
            return False
        if self.in_process:
            from .local_ocr import run_ocr
            payload = run_ocr(None, self._timeout)
        else:
            if not os.path.isfile(self._helper):
                self._unavailable_reason = "OCR helper 文件不存在"
                return False
            result = self._run([self._python, self._helper, "--check"], timeout=self._timeout)
            if result is None:
                self._checked = False
                self._unavailable_reason = "OCR helper 探测超时"
                return False
            if result.returncode != 0:
                self._unavailable_reason = "OCR helper --check 执行失败"
                return False
            payload = _load_json(result.stdout)
        if payload is None or not payload.get("ok"):
            if payload and payload.get("errorCode") == "OCR_TIMEOUT":
                self._checked = False
            self._unavailable_reason = str(
                (payload or {}).get("message") or "OCR 引擎或语言不可用"
            )
            return False
        self._available = True
        self._unavailable_reason = ""
        self._language = payload.get("language")
        return True

    # -- 识别 -------------------------------------------------------------

    def recognize(self, image_path: str) -> OcrResult:
        if not self.available:
            return OcrResult.unavailable(self._unavailable_reason or "OCR 不可用")
        if not image_path or not os.path.isfile(image_path):
            return OcrResult.unavailable("OCR 输入图片不存在", error_code="OCR_FAILED")
        try:
            if os.path.getsize(image_path) > MAX_OCR_IMAGE_BYTES:
                return OcrResult.unavailable("OCR 输入图片过大", error_code="OCR_FAILED")
        except OSError:
            return OcrResult.unavailable("无法读取 OCR 输入图片", error_code="OCR_FAILED")
        if self.in_process:
            try:
                with open(image_path, "rb") as handle:
                    return self.recognize_png(handle.read(MAX_OCR_IMAGE_BYTES + 1))
            except OSError:
                return OcrResult.unavailable("无法读取 OCR 图片", error_code="OCR_FAILED")
        result = self._run([self._python or "", self._helper, os.path.abspath(image_path)], timeout=self._timeout)
        if result is None:
            return OcrResult.unavailable("OCR 调用超时或无法启动 helper", error_code="OCR_TIMEOUT")
        if result.returncode != 0:
            detail = (result.stderr or result.stdout or "").strip().replace("\n", " ")[:200]
            return OcrResult.unavailable(
                f"OCR helper 执行失败（exit={result.returncode}）：{detail or '无输出'}",
                error_code="OCR_FAILED",
            )
        payload = _load_json(result.stdout)
        if payload is None:
            detail = (result.stderr or result.stdout or "").strip().replace("\n", " ")[:200]
            return OcrResult.unavailable(
                f"OCR helper 输出非法（exit={result.returncode}）：{detail or '无输出'}",
                error_code="OCR_FAILED",
            )
        return parse_ocr_payload(payload)

    def recognize_png(self, image: bytes) -> OcrResult:
        from .local_ocr import run_ocr
        if not self.available:
            return OcrResult.unavailable(self._unavailable_reason)
        return parse_ocr_payload(run_ocr(image, self._timeout))

    # -- 子进程 -----------------------------------------------------------

    def _run(self, args: Sequence[str], *, timeout: float) -> OcrCommandResult | None:
        env = self._environment()
        if self._runner is not None:
            try:
                return self._runner(args, env, timeout)
            except subprocess.TimeoutExpired:
                return None
            except Exception as exc:  # 注入的 runner 失败也不应崩溃
                return OcrCommandResult(returncode=1, stdout="", stderr=f"runner error: {type(exc).__name__}")
        try:
            completed = subprocess.run(
                list(args),
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                timeout=timeout,
                env=env,
                check=False,
            )
            return OcrCommandResult(
                returncode=int(completed.returncode),
                stdout=completed.stdout or "",
                stderr=completed.stderr or "",
            )
        except subprocess.TimeoutExpired:
            return None
        except OSError as exc:
            return OcrCommandResult(returncode=1, stdout="", stderr=f"无法启动 OCR helper：{exc}")


def _load_json(text: str) -> Mapping[str, Any] | None:
    if not text:
        return None
    stripped = text.strip()
    if not stripped:
        return None
    # helper 可能输出多行（仅 JSON 一行），取第一个 '{' 到最后一个 '}'。
    start = stripped.find("{")
    end = stripped.rfind("}")
    if start < 0 or end <= start:
        return None
    try:
        payload = json.loads(stripped[start : end + 1])
    except json.JSONDecodeError:
        return None
    return payload if isinstance(payload, Mapping) else None


def _bbox_from_payload(value: Any) -> OcrBBox:
    if not isinstance(value, Mapping):
        return OcrBBox(0, 0, 0, 0)
    return OcrBBox.from_mapping(value)


def parse_ocr_payload(payload: Mapping[str, Any]) -> OcrResult:
    """把 helper JSON 解析为 OcrResult（纯函数，便于单元测试）。"""
    if not isinstance(payload, Mapping):
        return OcrResult.unavailable("OCR 输出不是 JSON 对象", error_code="OCR_FAILED")
    if not payload.get("ok"):
        return OcrResult.unavailable(
            str(payload.get("message") or "OCR 不可用"),
            error_code=str(payload.get("errorCode") or "OCR_UNAVAILABLE"),
        )
    raw_lines = payload.get("lines") or []
    lines: list[OcrLine] = []
    all_words: list[OcrWord] = []
    if isinstance(raw_lines, list):
        for raw_line in raw_lines:
            if not isinstance(raw_line, Mapping):
                continue
            words: list[OcrWord] = []
            for raw_word in raw_line.get("words") or []:
                if not isinstance(raw_word, Mapping):
                    continue
                word = OcrWord(
                    text=normalize_ocr_text(str(raw_word.get("text") or "")),
                    bbox=_bbox_from_payload(raw_word.get("bbox")),
                )
                if word.text:
                    words.append(word)
                    all_words.append(word)
            line_text = normalize_ocr_text(str(raw_line.get("text") or ""))
            if not line_text and words:
                line_text = normalize_ocr_text(" ".join(word.text for word in words))
            if line_text:
                lines.append(
                    OcrLine(
                        text=line_text,
                        bbox=_bbox_from_payload(raw_line.get("bbox")),
                        words=tuple(words),
                    )
                )
    text = normalize_ocr_text(str(payload.get("text") or ""))
    if not text and lines:
        text = "\n".join(line.text for line in lines)
    return OcrResult(
        available=True,
        text=text,
        lines=lines,
        words=all_words,
        engine=str(payload.get("engine") or "winsdk"),
        language=payload.get("language") if isinstance(payload.get("language"), str) else None,
    )


def create_ocr_provider(
    *,
    ocr_python: str | None = None,
    timeout: float = OCR_WORK_TIMEOUT,
    logger: Any | None = None,
) -> OcrProvider:
    """按配置创建 OCR Provider；Windows 下返回 winsdk Provider（惰性探测）。"""
    if os.name != "nt":
        return NullProvider("非 Windows 平台，系统 OCR 不可用")
    return WindowsOcrProvider(ocr_python=ocr_python, timeout=timeout, logger=logger)
