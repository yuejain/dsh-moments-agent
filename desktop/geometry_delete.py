from __future__ import annotations

from .config import ExecutorError
from .geometry_evidence import DeleteOutcome, _CapturedOcr
from .geometry_profile import (
    _AFTER_DELETE_WAIT,
    _DELETE_TOP_REGION_RATIO,
    _DIALOG_WAIT,
    _HOVER_WAIT,
    _MOMENTS_WAIT,
    _NAV_WAIT,
)
from .ocr import OcrBBox, OcrResult, line_similarity, normalize_ocr_text


class GeometryDelete:
    # -- 删除 / 回滚 ------------------------------------------------------
    def delete_published(
        self,
        expected_text: str,
        *,
        evidence_path: str | None = None,
        timeout: float | None = None,
    ) -> DeleteOutcome:
        """删除 OCR 匹配到的自己首条动态；无法确认/不匹配时拒绝删除。"""
        self._check_cancel()
        if not self._geometry_publish_allowed():
            return DeleteOutcome(
                deleted=False,
                uncertain=False,
                error_code="PUBLISH_MODE_DISABLED",
                message="几何驱动未开启删除权限（需要 --geometry-allow-publish + --allow-publish + 第二/第三档）",
            )
        expected_norm = normalize_ocr_text(expected_text)
        if len(expected_norm) < 8:
            return DeleteOutcome(
                deleted=False,
                uncertain=True,
                error_code="UNCERTAIN",
                message="预期正文过短（<8 字符），无法安全匹配动态，拒绝删除",
            )
        try:
            self._require_geometry_ready()
            self._focus_window()
            assert self._geometry is not None
            # 刷新朋友圈信息流
            self._click_named("discover")
            self._sleep(_NAV_WAIT)
            self._click_named("moments_entry")
            self._sleep(_MOMENTS_WAIT)
            captured = self._capture_ocr("delete-find", screen=True)
        except ExecutorError as exc:
            return DeleteOutcome(
                deleted=False,
                uncertain=True,
                error_code=exc.code,
                message=exc.message,
            )
        matches = self._match_delete_candidates(captured, expected_norm)
        if not matches:
            return DeleteOutcome(
                deleted=False,
                uncertain=True,
                error_code="UNCERTAIN",
                message="朋友圈 OCR 未找到匹配正文（可能已删除或未加载完整），无法确认",
            )
        if len(matches) > 1:
            return DeleteOutcome(
                deleted=False,
                uncertain=True,
                error_code="UNCERTAIN",
                message=f"匹配到多条动态（{len(matches)} 条），拒绝删除以避免误删",
            )
        match = matches[0]
        if match.center[1] > int(captured.height * _DELETE_TOP_REGION_RATIO):
            return DeleteOutcome(
                deleted=False,
                uncertain=True,
                error_code="UNCERTAIN",
                message="匹配动态不在已测绘的首条动态区域，拒绝盲点删除",
            )
        if self._geometry is None:
            return DeleteOutcome(False, True, "WINDOW_NOT_FOUND", "微信窗口未定位，无法删除")
        try:
            # hover 匹配动态后点击首条动态删除垃圾桶
            hover = self._line_screen_point(match, captured)
            self._input.move(hover[0], hover[1])
            self._sleep(_HOVER_WAIT)
            self._click_named("first_post_trash")
            self._sleep(_DIALOG_WAIT)
            dialog = self._capture_ocr("delete-dialog", screen=True)
        except ExecutorError as exc:
            return DeleteOutcome(False, True, exc.code, exc.message)
        confirm_boxes = self._locate_token_words(dialog.result, "删除")
        if not confirm_boxes:
            return DeleteOutcome(
                deleted=False,
                uncertain=True,
                error_code="UNCERTAIN",
                message="未在确认对话框中找到“删除”按钮，已停止，未执行删除",
            )
        try:
            confirm = self._line_screen_point(confirm_boxes[0], dialog)
            self._input.click(confirm[0], confirm[1])
            self._sleep(_AFTER_DELETE_WAIT)
            after = self._capture_ocr("delete-after", screen=True)
        except ExecutorError as exc:
            return DeleteOutcome(False, True, exc.code, f"删除确认后无法核验：{exc.message}")
        evidence = self._save_evidence(evidence_path)
        if self._match_delete_candidates(after, expected_norm):
            return DeleteOutcome(
                deleted=False,
                uncertain=True,
                error_code="UNCERTAIN",
                message="删除后仍能在朋友圈 OCR 到匹配正文，无法确认删除成功",
                evidence_path=evidence,
            )
        return DeleteOutcome(
            deleted=True,
            uncertain=False,
            error_code=None,
            message="已删除匹配的朋友圈动态，并通过 OCR 确认正文消失",
            evidence_path=evidence,
        )

    @staticmethod
    def _match_delete_candidates(captured: _CapturedOcr, expected_norm: str) -> list[OcrBBox]:
        fragments = [line for line in expected_norm.split("\n") if len(line) >= 8] or [expected_norm]
        boxes: list[OcrBBox] = []
        for line in captured.result.lines:
            line_norm = normalize_ocr_text(line.text)
            if any(
                fragment and line_similarity(fragment, line_norm) >= 0.72
                for fragment in fragments
            ):
                boxes.append(line.bbox)
        return boxes

    @staticmethod
    def _locate_token_words(result: OcrResult, token: str) -> list[OcrBBox]:
        """只接受“词级完全匹配”，避免把对话框正文里的「删除」误当成按钮点击。"""
        target = normalize_ocr_text(token)
        if not target or not result.available:
            return []
        return [
            word.bbox
            for word in result.words
            if normalize_ocr_text(word.text) == target
        ]
