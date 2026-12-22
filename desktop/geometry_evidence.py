from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Any
from .config import (
    ExecutorError,
    ensure_directory_under,
    normalize_path,
    resolve_under,
    safe_filename_component,
)
from .geometry_profile import _EDITOR_HINT_TOKENS
from .ocr import OcrBBox, OcrResult, normalize_ocr_text
from .window_locator import encode_png_rgb


@dataclass
class DeleteOutcome:
    """删除已发布朋友圈的结果。"""

    deleted: bool = False
    uncertain: bool = False
    error_code: str | None = None
    message: str = ""
    evidence_path: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return {
            "ok": self.deleted and not self.uncertain,
            "deleted": self.deleted,
            "uncertain": self.uncertain,
            "screenshotPath": self.evidence_path,
            "errorCode": self.error_code,
            "message": self.message,
        }


class _CapturedOcr:
    """一次窗口截图 + OCR 结果，附带截图尺寸用于坐标换算。"""

    __slots__ = ("result", "width", "height")

    def __init__(self, result: OcrResult, width: int, height: int) -> None:
        self.result = result
        self.width = width
        self.height = height


class GeometryEvidence:
    # -- 截图 / OCR -------------------------------------------------------
    def _capture_background(self):
        from .background_capture import capture_scene
        return capture_scene(self._locator, self._window, timeout=self._config.screenshot_timeout,
                             root_hwnd=self._quiet.main.hwnd if self._quiet is not None else None)

    def _capture_rgb(self) -> tuple[int, int, list[bytes]]:
        """PrintWindow 截取主窗口自身绘制的内容（导航页/朋友圈信息流）。"""
        if self._quiet is not None:
            self._quiet.current()
        if self._capture_rgb_fn is not None:
            width, height, rows = self._capture_rgb_fn()
        else:
            if self._window is None:
                raise ExecutorError("WINDOW_NOT_FOUND", "微信窗口未定位，无法截图")
            if self._config.geometry_background_capture:
                width, height, rows = self._capture_background()
            else:
                width, height, rows = self._locator.capture_window_rgb(
                    self._window.hwnd, timeout=self._config.screenshot_timeout
                )
        if width <= 0 or height <= 0:
            raise ExecutorError("WINDOW_BLOCKED", "截图尺寸为 0，无法继续")
        return width, height, rows

    def _capture_screen_rgb(self) -> tuple[int, int, list[bytes]]:
        """屏幕捕获窗口矩形（含朋友圈编辑器、右键菜单等独立顶层窗口）。

        必须先确认前台窗口属于微信进程；否则弹窗/编辑器可能不在捕获结果里，
        继续点击会变成“盲点”，因此直接失败。
        """
        if self._capture_rgb_fn is not None:
            width, height, rows = self._capture_rgb_fn()
        else:
            if self._window is None:
                raise ExecutorError("WINDOW_NOT_FOUND", "微信窗口未定位，无法屏幕捕获")
            if self._config.geometry_background_capture:
                width, height, rows = self._capture_background()
            else:
                self._assert_foreground()
                width, height, rows = self._locator.capture_screen_rgb(
                    self._window, timeout=self._config.screenshot_timeout
                )
        if width <= 0 or height <= 0:
            raise ExecutorError("WINDOW_BLOCKED", "屏幕捕获尺寸为 0，无法继续")
        return width, height, rows

    def _capture_png(self, dest_path: str, *, screen: bool = False) -> str:
        """保存截图；``screen=True`` 时保存屏幕捕获（包含编辑器/菜单）。"""
        # 相对文件名按截图目录解析，仍走路径边界校验；绝对路径必须位于截图目录内。
        if not os.path.isabs(dest_path):
            dest_path = os.path.join(self._screenshot_dir, safe_filename_component(os.path.basename(dest_path)))
        target = resolve_under((self._screenshot_dir,), dest_path)
        if self._capture_png_fn is not None:
            saved = self._capture_png_fn(target)
            return normalize_path(saved or target)
        if self._window is None:
            raise ExecutorError("WINDOW_NOT_FOUND", "微信窗口未定位，无法截图")
        if screen and self._config.geometry_background_capture:
            width, height, rows = self._capture_screen_rgb()
            ensure_directory_under((self._screenshot_dir,), self._screenshot_dir)
            with open(target, "wb") as handle:
                handle.write(encode_png_rgb(width, height, rows))
            return target
        if screen:
            self._assert_foreground()
            return self._locator.capture_screen_png(
                self._window, target, timeout=self._config.screenshot_timeout
            )
        return self._locator.capture_window_png(
            self._window.hwnd, target, timeout=self._config.screenshot_timeout
        )

    def _capture_ocr(self, tag: str, *, screen: bool = True) -> _CapturedOcr:
        """OCR 当前界面；默认使用屏幕捕获，以包含独立弹出的编辑器/菜单。"""
        self._check_cancel()
        if not self.ocr_available:
            reason = getattr(self._ocr, "unavailable_reason", "")
            raise ExecutorError("OCR_UNAVAILABLE", f"OCR 不可用，无法确认界面内容：{reason or '未找到 DSH Python/winsdk'}")
        width, height, rows = self._capture_screen_rgb() if screen else self._capture_rgb()
        return _CapturedOcr(self._ocr_for_frame(width,height,rows),width,height)

    def _ocr_for_frame(self, width, height, rows):
        if not self.ocr_available:
            raise ExecutorError("OCR_UNAVAILABLE", "OCR 不可用，不能识别当前窗口按钮")
        from .frame_ocr import recognize_frame
        return recognize_frame(self._ocr, self._screenshot_dir, self._quiet,
                               self._window.hwnd if self._window else None, width, height, rows)

    # -- 坐标换算 ---------------------------------------------------------
    def _bitmap_to_screen(self, x: int, y: int, bitmap_width: int, bitmap_height: int) -> tuple[int, int]:
        if self._window is None or self._window.rect is None:
            raise ExecutorError("WINDOW_NOT_FOUND", "微信窗口未定位，无法换算坐标")
        left, top, right, bottom = self._window.rect
        width = max(1, right - left)
        height = max(1, bottom - top)
        return (
            int(left + x * width / max(1, bitmap_width)),
            int(top + y * height / max(1, bitmap_height)),
        )

    def _line_screen_point(self, bbox: OcrBBox, captured: _CapturedOcr) -> tuple[int, int]:
        x, y = bbox.center
        return self._bitmap_to_screen(x, y, captured.width, captured.height)

    # -- 打开编辑器 -------------------------------------------------------
    def _geometry_publish_allowed(self) -> bool:
        """几何发布/删除权限：必须同时满足通用发布权限与几何显式授权。

        显式读取 ``effective_allow_publish``，确保几何驱动不会以任何方式绕过
        ``--allow-publish + APPROVAL_REQUIRED`` 的全局门禁。
        """
        general = bool(getattr(self._config, "effective_allow_publish", False))
        geometry = bool(getattr(self._config, "geometry_allow_publish", False))
        return general and geometry

    @staticmethod
    def _editor_visible(result: OcrResult) -> bool:
        text = normalize_ocr_text(result.text or "")
        return any(normalize_ocr_token in text for normalize_ocr_token in (
            normalize_ocr_text(token) for token in _EDITOR_HINT_TOKENS
        ))
